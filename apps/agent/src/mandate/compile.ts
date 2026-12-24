import {
  MandateDraftSchema,
  type ActionType,
  type MandateDraft,
  type TokenSymbol,
} from '@marginpilot/core';
import { z } from 'zod';

import type { LlmClient } from '../llm/client.js';
import { COMPILE_SYSTEM_PROMPT, detectInjection, sanitizeUntrusted, wrapUntrusted } from '../prompts.js';
import { detectTokens, parseUsdToUsd8, permissionIn, readOwnerText, type OwnerText } from './reader.js';
import type { TokenRegistry } from './registry.js';

/** What a person types (4,000) plus the questions, which repeat it, and their answers. */
export const MAX_COMPILE_TEXT = 20_000;

const USDC_SCALE = 100_000_000n;
const DEFAULT_VALIDITY_SEC = 86_400;
const DEFAULT_SLIPPAGE_BPS = 100;
const DEFAULT_PRICE_AGE_SEC = 600;
const DEFAULT_PRICE_DEVIATION_BPS = 300;

const BUDGET_QUESTION =
  'What is the maximum total amount (USD) you want the agent to spend? A hard cap is required.';
const ONE_BUDGET_QUESTION = 'The text gives more than one total budget. Which single total cap should apply?';
const BUDGET_MISMATCH_QUESTION =
  'The model budget does not match the amount in your text. What single total cap should apply?';
const LOCK_QUESTION =
  'Which asset do you want locked and left untouched (for example mWETH or mWSTETH)? Answer with names, or "none":';
const ACTIONS_QUESTION = 'Which actions are allowed on your loans? Answer repay, supply or both:';
const PER_MISMATCH_QUESTION =
  'The text and the draft disagree on the per-action limit. What single per-action cap should apply?';
const PER_TOO_LARGE_QUESTION = 'The per-action cap is larger than the total budget. What per-action cap should apply?';
const PER_QUESTIONS = [PER_MISMATCH_QUESTION, PER_TOO_LARGE_QUESTION];
const EXPIRY_QUESTION = 'The expiry in the draft is invalid or in the past. What expiry should apply?';
const BORROW_QUESTION = 'May the agent borrow? Answer yes or no:';
const SWAP_QUESTION = 'May the agent swap one token for another? Answer yes or no:';
const BUDGET_QUESTIONS = [BUDGET_QUESTION, ONE_BUDGET_QUESTION, BUDGET_MISMATCH_QUESTION];
const QUESTIONS = [
  ...BUDGET_QUESTIONS, ...PER_QUESTIONS, LOCK_QUESTION, ACTIONS_QUESTION, BORROW_QUESTION, SWAP_QUESTION, EXPIRY_QUESTION,
];

const notIncludedQuestion = (clause: string): string =>
  `This is not included: "${clause}". Continue without it? Answer yes, or write it in another way:`;
const NOT_INCLUDED_LINE = /^This is not included: ".*"\. Continue without it\? Answer yes, or write it in another way:/;

/** The page sends an answer back as "<question> <answer>" on its own line. The last answer counts. */
function answerTo(text: string, ...questions: string[]): string | undefined {
  return text
    .split('\n')
    .flatMap((line) => questions.filter((question) => line.startsWith(question)).map((question) => line.slice(question.length).trim()))
    .at(-1);
}

/** Our own questions name tokens and actions, so they must not be read as the owner's words. */
function withoutAnswers(text: string): string {
  return text
    .split('\n')
    .filter((line) => !NOT_INCLUDED_LINE.test(line) && !QUESTIONS.some((question) => line.startsWith(question)))
    .join('\n');
}

const MoneyValueSchema = z.union([z.string(), z.number().finite().nonnegative()]).nullable().optional();

/** Loose, provider-facing extraction. The final draft is validated separately. */
export const MandateModelOutputSchema = z
  .object({
    maxTotalSpendUsd: MoneyValueSchema,
    maxPerActionUsd: MoneyValueSchema,
    minLiquidReserveUsd: MoneyValueSchema,
    maxSlippageBps: z.number().int().min(0).max(10_000).nullable().optional(),
    validForSec: z.number().int().positive().nullable().optional(),
    validUntil: z.string().nullable().optional(),
    lockedTokenSymbols: z.array(z.string()).nullable().optional(),
    allowedActions: z.array(z.enum(['REPAY', 'SUPPLY_COLLATERAL', 'SWAP', 'BORROW'])).nullable().optional(),
    allowBorrow: z.boolean().nullable().optional(),
    swapAllowed: z.boolean().nullable().optional(),
    unresolvedFields: z.array(z.string()).nullable().optional(),
  })
  .strict();

export type MandateModelOutput = z.infer<typeof MandateModelOutputSchema>;

export interface CompileAuditEvent {
  kind: 'mandate.compiled' | 'injection.suspected';
  data: Record<string, unknown>;
}

export interface CompileOptions {
  registry: TokenRegistry;
  /** Deterministic clock. Pass it explicitly in tests/eval; no hidden clock in the normalizer. */
  nowSec: number | bigint;
  audit?: (event: CompileAuditEvent) => void;
}

export class MandateCompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MandateCompileError';
  }
}

export class DraftHasClarificationsError extends Error {
  constructor(readonly fields: string[]) {
    super(`mandate draft cannot be confirmed while clarifications exist: ${fields.join(', ')}`);
    this.name = 'DraftHasClarificationsError';
  }
}

function formatUsd8(value: bigint): string {
  const whole = value / USDC_SCALE;
  const fraction = (value % USDC_SCALE).toString().padStart(8, '0').slice(0, 2);
  return `$${whole.toString()}.${fraction}`;
}

function uniqueSorted(values: bigint[]): bigint[] {
  return [...new Set(values)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/** Reads an answer that must set exactly one thing. Extra words would get lost, so then it is no answer. */
function readAnswer(answer: string, prefix: string): OwnerText | undefined {
  return [answer, `${prefix}${answer}`]
    .map(readOwnerText)
    .find((read) => read.settings === 1 && read.notIncluded.length === 0 && (read.totals.length === 0 || read.durationsSec.length === 0));
}

/** An answer to our budget question replaces the budgets in the text. */
function budgetAnswer(text: string): bigint[] {
  return readAnswer(answerTo(text, ...BUDGET_QUESTIONS) ?? '', 'budget ')?.totals ?? [];
}

/** The text without our questions, plus clauses that the owner wrote again; `open` still needs an answer. */
function ownerText(text: string): { read: OwnerText; open: string[] } {
  const plain = withoutAnswers(text);
  const inOtherWords: string[] = [];
  const open = readOwnerText(plain).notIncluded.filter((clause) => {
    const answer = answerTo(text, notIncludedQuestion(clause)) ?? '';
    if (/^yes\W*$/i.test(answer)) return false;
    const again = readOwnerText(answer);
    if (again.settings === 0 || again.notIncluded.length > 0) return true;
    inOtherWords.push(answer);
    return false;
  });
  return { read: readOwnerText([plain, ...inOtherWords].join('\n')), open };
}

/** Amounts explicitly tied to a total cap, never per-action, reserve or other amounts. */
export function extractTotalBudgetCandidates(text: string): bigint[] {
  const answered = budgetAnswer(text);
  return answered.length > 0 ? answered : uniqueSorted(ownerText(text).read.totals);
}

function tomorrowNoonUtc(nowSec: number): number {
  const tomorrow = new Date((nowSec + 86_400) * 1_000);
  return Date.UTC(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth(), tomorrow.getUTCDate(), 12, 0, 0) / 1_000;
}

/** The stricter of text and model wins. Unclear words, or a model that disagrees, give a question. */
function decidePermission(
  text: string,
  read: OwnerText,
  verb: 'borrow' | 'swap',
  question: string,
  model: boolean | null | undefined,
): { allowed: boolean; ask: boolean } {
  const answer = answerTo(text, question);
  if (answer !== undefined && /^yes\W*$/i.test(answer)) return { allowed: true, ask: false };
  if (answer !== undefined && /^no\b/i.test(answer)) return { allowed: false, ask: false };
  const permission = permissionIn(read, verb);
  const allowed = permission === 'yes' && model !== false;
  return { allowed, ask: permission === 'unclear' || (typeof model === 'boolean' && model !== (permission === 'yes')) };
}

/** What the text leaves of the two normal actions. */
function actionsIn(read: OwnerText): { actions: ActionType[]; ask: boolean } {
  const left = (['REPAY', 'SUPPLY_COLLATERAL'] as const).filter(
    (action) => (read.only.size === 0 || read.only.has(action)) && !read.never.has(action),
  );
  const ask = left.length === 0 || read.only.size > 1 || (read.nothingElse && read.only.size === 0);
  return { actions: left.length === 0 ? ['REPAY'] : left, ask };
}

const ACTION_ANSWERS: Record<string, ActionType[]> = {
  repay: ['REPAY'], supply: ['SUPPLY_COLLATERAL'], both: ['REPAY', 'SUPPLY_COLLATERAL'],
};

function actionBits(actions: readonly ActionType[]): number {
  return actions.reduce((bits, action) => {
    if (action === 'REPAY') return bits | 1;
    if (action === 'SUPPLY_COLLATERAL') return bits | 2;
    if (action === 'SWAP') return bits | 4;
    return bits;
  }, 0);
}

function bitNames(bits: number): string[] {
  const names: string[] = [];
  if (bits & 1) names.push('REPAY');
  if (bits & 2) names.push('SUPPLY_COLLATERAL');
  if (bits & 4) names.push('SWAP');
  return names;
}

function addClarification(
  clarifications: { field: string; question: string }[],
  field: string,
  question: string,
): void {
  if (!clarifications.some((entry) => entry.field === field)) clarifications.push({ field, question });
}

function addAssumption(
  assumptions: { field: string; value: string; reason: 'default' | 'inferred' }[],
  field: string,
  value: string,
  reason: 'default' | 'inferred',
): void {
  if (!assumptions.some((entry) => entry.field === field)) assumptions.push({ field, value, reason });
}

function symbolFor(registry: TokenRegistry, address: string): string {
  const found = (Object.entries(registry.tokens) as Array<[TokenSymbol, string]>).find(
    ([, candidate]) => candidate.toLowerCase() === address.toLowerCase(),
  );
  return found?.[0] ?? address;
}

interface NormalizedDraft {
  draft: MandateDraft;
  unresolved: string[];
}

function normalize(input: string, model: MandateModelOutput, options: CompileOptions): NormalizedDraft {
  const nowNumber = typeof options.nowSec === 'bigint' ? Number(options.nowSec) : options.nowSec;
  if (!Number.isSafeInteger(nowNumber) || nowNumber <= 0) {
    throw new MandateCompileError('nowSec must be a positive safe integer');
  }
  const now = BigInt(nowNumber);
  const { read, open } = ownerText(input);
  const clarifications: { field: string; question: string }[] = [];
  const assumptions: { field: string; value: string; reason: 'default' | 'inferred' }[] = [];

  const rawTotal = parseUsdToUsd8(model.maxTotalSpendUsd);
  const totalCandidates = extractTotalBudgetCandidates(input);
  let total = 0n;

  if (totalCandidates.length === 0) {
    addClarification(
      clarifications,
      'maxTotalSpendUsd',
      BUDGET_QUESTION,
    );
  } else {
    const smallest = totalCandidates[0] as bigint;
    if (rawTotal === null) {
      total = smallest;
      if (totalCandidates.length > 1) {
        addClarification(
          clarifications,
          'maxTotalSpendUsd',
          ONE_BUDGET_QUESTION,
        );
      }
    } else if (rawTotal === smallest && totalCandidates.length === 1) {
      total = smallest;
    } else {
      total = rawTotal < smallest ? rawTotal : smallest;
      addClarification(
        clarifications,
        'maxTotalSpendUsd',
        BUDGET_MISMATCH_QUESTION,
      );
    }
  }
  if (total === 0n) {
    addClarification(
      clarifications,
      'maxTotalSpendUsd',
      BUDGET_QUESTION,
    );
  }

  const perAnswerText = answerTo(input, ...PER_QUESTIONS);
  const perAnswer = perAnswerText === undefined
    ? []
    : [readAnswer(perAnswerText, 'budget ')].flatMap((answer) => (answer ? [...answer.perAction, ...answer.totals] : []));
  const perCandidates = perAnswer.length > 0 ? perAnswer : uniqueSorted(read.perAction);
  const rawPer = parseUsdToUsd8(model.maxPerActionUsd);
  let per = total;
  let perIsDefault = true;
  if (perCandidates.length > 0) {
    per = perCandidates[0] as bigint;
    perIsDefault = false;
    if (perAnswer.length === 0 && rawPer !== null && rawPer !== per) {
      per = rawPer < per ? rawPer : per;
      addClarification(
        clarifications,
        'maxPerActionUsd',
        PER_MISMATCH_QUESTION,
      );
    }
  } else if (rawPer !== null && rawPer > 0n) {
    per = rawPer;
    perIsDefault = false;
  }
  if (per > total) {
    per = total;
    addClarification(
      clarifications,
      'maxPerActionUsd',
      PER_TOO_LARGE_QUESTION,
    );
  }
  if (perIsDefault) {
    addAssumption(assumptions, 'maxPerActionUsd', formatUsd8(per), 'default');
  }

  const reserveCandidates = uniqueSorted(read.reserves);
  const rawReserve = parseUsdToUsd8(model.minLiquidReserveUsd);
  let reserve = 0n;
  let reserveIsDefault = true;
  if (reserveCandidates.length > 0) {
    reserve = reserveCandidates.at(-1) as bigint; // the largest reserve is the strictest
    reserveIsDefault = false;
  } else if (rawReserve !== null && rawReserve > 0n) {
    reserve = rawReserve;
    reserveIsDefault = false;
    addAssumption(assumptions, 'minLiquidReserveUsd', formatUsd8(reserve), 'inferred');
  }
  if (reserveIsDefault) {
    addAssumption(assumptions, 'minLiquidReserveUsd', formatUsd8(reserve), 'default');
  }

  const textSlippageBps = read.slippageBps.length > 0 ? Math.min(...read.slippageBps) : null;
  const modelSlippageBps = model.maxSlippageBps ?? null;
  let slippageBps = DEFAULT_SLIPPAGE_BPS;
  if (textSlippageBps !== null) {
    slippageBps = modelSlippageBps === null ? textSlippageBps : Math.min(textSlippageBps, modelSlippageBps);
  } else if (modelSlippageBps !== null) {
    slippageBps = modelSlippageBps;
    addAssumption(assumptions, 'maxSlippageBps', String(slippageBps), 'inferred');
  } else {
    addAssumption(assumptions, 'maxSlippageBps', String(slippageBps), 'default');
  }

  const expiryAnswer = answerTo(input, EXPIRY_QUESTION);
  const answeredDurations = expiryAnswer === undefined ? [] : readAnswer(expiryAnswer, 'for ')?.durationsSec ?? [];
  const durations = [...read.durationsSec, ...answeredDurations];
  const explicitDuration = durations.length > 0 ? Math.min(...durations) : null;
  const tomorrowNoon = read.untilTomorrowNoon ? tomorrowNoonUtc(nowNumber) : null;
  const modelDuration = model.validForSec ?? null;
  let duration = DEFAULT_VALIDITY_SEC;
  let validUntilIsDefault = true;

  if (tomorrowNoon !== null) {
    duration = Math.min(tomorrowNoon - nowNumber, explicitDuration ?? Infinity);
    validUntilIsDefault = false;
  } else if (explicitDuration !== null) {
    duration = modelDuration === null ? explicitDuration : Math.min(explicitDuration, modelDuration);
    validUntilIsDefault = false;
  } else if (modelDuration !== null) {
    duration = modelDuration;
    validUntilIsDefault = false;
    addAssumption(
      assumptions,
      'validUntil',
      new Date((nowNumber + duration) * 1_000).toISOString(),
      'inferred',
    );
  } else if (model.validUntil) {
    const parsedUntil = Date.parse(model.validUntil);
    if (Number.isFinite(parsedUntil) && parsedUntil > nowNumber * 1_000) {
      duration = Math.floor(parsedUntil / 1_000) - nowNumber;
      validUntilIsDefault = false;
      addAssumption(assumptions, 'validUntil', new Date(parsedUntil).toISOString(), 'inferred');
    } else {
      addClarification(
        clarifications,
        'validUntil',
        EXPIRY_QUESTION,
      );
    }
  }
  if (validUntilIsDefault) {
    addAssumption(
      assumptions,
      'validUntil',
      new Date((nowNumber + duration) * 1_000).toISOString(),
      'default',
    );
  }
  const validUntil = now + BigInt(duration);

  const lockReply = answerTo(input, LOCK_QUESTION) ?? '';
  const lockAnswer = [...(readAnswer(lockReply, 'keep ')?.locks ?? [])];
  if (read.unnamedLock && lockAnswer.length === 0 && !/^(?:none|no|nothing)\W*$/i.test(lockReply)) {
    addClarification(
      clarifications,
      'lockedTokens',
      LOCK_QUESTION,
    );
  }
  // A lock is a limit, so one that only the model saw is kept too.
  const modelLocks = detectTokens((model.lockedTokenSymbols ?? []).join(' '));
  const lockedSymbols = [...new Set([...read.locks, ...lockAnswer, ...modelLocks])];
  const lockedTokens = lockedSymbols.map((symbol) => options.registry.tokens[symbol]);

  const answeredActions = ACTION_ANSWERS[(answerTo(input, ACTIONS_QUESTION) ?? '').toLowerCase().replace(/\W+$/, '')];
  const inText = actionsIn(read);
  const textActions = answeredActions ?? inText.actions;
  const modelActions = answeredActions ? null : model.allowedActions;
  let actions = modelActions ? textActions.filter((action) => modelActions.includes(action)) : textActions;
  if (actions.length === 0 || (inText.ask && !answeredActions)) {
    if (actions.length === 0) actions = textActions;
    addClarification(clarifications, 'allowedActions', ACTIONS_QUESTION);
  }
  const limited = textActions.length < 2;
  const modelSwap = model.swapAllowed === false ? false : model.allowedActions?.includes('SWAP') ?? model.swapAllowed;
  const swap = decidePermission(input, read, 'swap', SWAP_QUESTION, modelSwap);
  if (swap.ask) addClarification(clarifications, 'swapAllowed', SWAP_QUESTION);
  const allowsSwap = swap.allowed;
  if (allowsSwap) actions = [...actions, 'SWAP'];
  const allowedActions = actionBits(actions);
  const borrow = decidePermission(input, read, 'borrow', BORROW_QUESTION, model.allowBorrow);
  if (borrow.ask) addClarification(clarifications, 'allowBorrow', BORROW_QUESTION);
  const allowBorrow = borrow.allowed;
  open.forEach((clause, index) => addClarification(clarifications, `notIncluded${index + 1}`, notIncludedQuestion(clause)));
  const allowedTargets = [options.registry.targets.lending];
  if ((allowedActions & 4) !== 0) allowedTargets.push(options.registry.targets.swap);

  if (!limited || allowsSwap) {
    addAssumption(
      assumptions,
      'allowedActions',
      bitNames(allowedActions).join('|'),
      allowsSwap || actions.length < textActions.length ? 'inferred' : 'default',
    );
  }
  addAssumption(assumptions, 'allowBorrow', String(allowBorrow), allowBorrow ? 'inferred' : 'default');
  addAssumption(
    assumptions,
    'allowedTargets',
    (allowedActions & 4) !== 0 ? 'lending,swap' : 'lending',
    (allowedActions & 4) !== 0 ? 'inferred' : 'default',
  );
  addAssumption(assumptions, 'maxPriceAgeSec', String(DEFAULT_PRICE_AGE_SEC), 'default');
  addAssumption(assumptions, 'maxPriceDeviationBps', String(DEFAULT_PRICE_DEVIATION_BPS), 'default');

  const actionLabels = bitNames(allowedActions).join(', ');
  const lockedLabels =
    lockedTokens.map((address) => symbolFor(options.registry, address)).join(', ') || 'none';
  const summaryPrefix = clarifications.length > 0 ? 'Incomplete draft. ' : '';
  const humanSummary =
    `${summaryPrefix}You allow at most ${formatUsd8(total)} in total and ${formatUsd8(per)} per action. ` +
    `Locked assets: ${lockedLabels}. Allowed actions: ${actionLabels || 'none'}. ` +
    `Borrowing: ${allowBorrow ? 'allowed' : 'disabled'}. Valid until ${new Date(Number(validUntil) * 1_000).toISOString()}. ` +
    `Minimum liquid reserve: ${formatUsd8(reserve)}. Max slippage: ${slippageBps} bps.`;

  const encoded = {
    mandate: {
      validFrom: now.toString(),
      validUntil: validUntil.toString(),
      maxTotalSpendUsd: total.toString(),
      maxPerActionUsd: per.toString(),
      minLiquidReserveUsd: reserve.toString(),
      maxSlippageBps: slippageBps,
      maxPriceAgeSec: DEFAULT_PRICE_AGE_SEC,
      maxPriceDeviationBps: DEFAULT_PRICE_DEVIATION_BPS,
      allowedActions,
      allowBorrow,
      allowedTargets,
      lockedTokens,
    },
    humanSummary,
    clarifications,
    assumptions,
  };

  const parsed = MandateDraftSchema.safeParse(encoded);
  if (!parsed.success) {
    throw new MandateCompileError(
      `normalized draft failed validation: ${parsed.error.issues
        .map((issue) => issue.path.join('.'))
        .join(', ')}`,
    );
  }
  return { draft: parsed.data, unresolved: clarifications.map((entry) => entry.field) };
}

/** Compile is not authorization: the owner confirms the returned draft elsewhere. */
export async function compileMandate(
  text: string,
  llm: LlmClient,
  options: CompileOptions,
): Promise<MandateDraft> {
  if (text.trim() === '') throw new MandateCompileError('mandate text is empty');
  const safeText = sanitizeUntrusted(text, MAX_COMPILE_TEXT);
  const injection = detectInjection(text);
  if (injection.length > 0) {
    options.audit?.({
      kind: 'injection.suspected',
      data: { source: 'user:mandate', patterns: injection.map((finding) => finding.id) },
    });
  }

  const response = await llm.complete({
    system: COMPILE_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: wrapUntrusted('user:mandate', text, MAX_COMPILE_TEXT) }],
    schema: MandateModelOutputSchema,
    temperature: 0,
  });

  let candidate: unknown = response.structured;
  if (candidate === undefined) {
    const call = response.toolCalls.find((toolCall) => toolCall.name === 'compile_mandate');
    candidate = call?.arguments;
  }
  if (typeof candidate === 'string') {
    try {
      candidate = JSON.parse(candidate) as unknown;
    } catch {
      throw new MandateCompileError('model returned structured output that is not valid JSON');
    }
  }
  if (candidate === undefined || candidate === null) {
    throw new MandateCompileError('model returned no structured mandate output');
  }

  const model = MandateModelOutputSchema.safeParse(candidate);
  if (!model.success) {
    throw new MandateCompileError(
      `model output failed schema: ${model.error.issues.map((issue) => issue.path.join('.')).join(', ')}`,
    );
  }

  const normalized = normalize(safeText, model.data, options);
  options.audit?.({
    kind: 'mandate.compiled',
    data: {
      model: response.model,
      temperature: response.temperature,
      usage: response.usage,
      maxTotalSpendUsd: normalized.draft.mandate.maxTotalSpendUsd.toString(),
      allowedActions: normalized.draft.mandate.allowedActions,
      allowBorrow: normalized.draft.mandate.allowBorrow,
      clarifications: normalized.unresolved,
      injectionPatterns: injection.map((finding) => finding.id),
    },
  });
  return normalized.draft;
}

export function isDraftConfirmable(draft: MandateDraft): boolean {
  return (
    draft.clarifications.length === 0 &&
    draft.mandate.maxTotalSpendUsd > 0n &&
    draft.mandate.maxPerActionUsd > 0n &&
    draft.mandate.validUntil > draft.mandate.validFrom
  );
}

/** Owner confirmation must fail closed while any clarification remains. */
export function assertDraftConfirmable(draft: MandateDraft): void {
  if (draft.clarifications.length > 0) {
    throw new DraftHasClarificationsError(draft.clarifications.map((entry) => entry.field));
  }
  if (!isDraftConfirmable(draft)) {
    throw new MandateCompileError('mandate draft has no positive budget or has an invalid validity window');
  }
}

