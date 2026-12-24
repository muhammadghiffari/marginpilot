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

/** The owner's words. */
export const MAX_INSTRUCTION_TEXT = 4_000;
/** The owner's words plus the questions, which repeat them, and the answers. */
export const MAX_COMPILE_TEXT = 20_000;

/** An answer to a question of an earlier draft of the same text. */
export interface OwnerAnswer {
  question: string;
  answer: string;
}

const USDC_SCALE = 100_000_000n;
const DEFAULT_VALIDITY_SEC = 86_400;
const DEFAULT_SLIPPAGE_BPS = 100;
const DEFAULT_PRICE_AGE_SEC = 600;
const DEFAULT_PRICE_DEVIATION_BPS = 300;

/** Every question is a head, the words of the text that raise it, and a tail. */
const QUESTIONS = {
  budget: ['What is the maximum total amount (USD) you want the agent to spend?', ' A hard cap is required.'],
  oneBudget: ['The text gives more than one total budget', '. Which single total cap should apply?'],
  budgetMismatch: ['The model budget does not match the amount in your text', '. What single total cap should apply?'],
  perMismatch: ['The text and the draft disagree on the per-action limit', '. What single per-action cap should apply?'],
  perTooLarge: ['The per-action cap is larger than the total budget', '. What per-action cap should apply?'],
  expiry: ['The expiry in the draft is invalid or in the past.', ' What expiry should apply?'],
  lock: ['Which asset do you want locked and left untouched', '? Answer with names (for example mWETH or mWSTETH), or "none":'],
  actions: ['Which actions are allowed on your loans?', ' Answer repay, supply or both:'],
  borrow: ['May the agent borrow?', ' Answer yes or no:'],
  swap: ['May the agent swap one token for another?', ' Answer yes or no:'],
  notIncluded: ['This is not included: ', '. Continue without it? Answer yes, or write it in another way:'],
} as const;

function question(kind: keyof typeof QUESTIONS, raisedBy = ''): string {
  const [head, tail] = QUESTIONS[kind];
  return `${head}${raisedBy}${tail}`;
}

/** The last answer to exactly this question. */
function answerTo(answers: readonly OwnerAnswer[], asked: string): string | undefined {
  return answers.filter((entry) => entry.question === asked).at(-1)?.answer;
}

const quoted = (clauses: string[]): string => clauses.map((clause) => `"${clause}"`).join(', ');
const YES = /^yes[.!]?$/i;
const NO = /^no(?:, never)?[.!]?$/i;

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
    .find((read) => read.settings === 1 && read.clauses === 1 && read.notIncluded.length === 0 && (read.totals.length === 0 || read.durationsSec.length === 0));
}

/** The owner's text plus clauses that the owner wrote again; `open` still needs an answer. */
function ownerText(text: string, answers: readonly OwnerAnswer[]): { read: OwnerText; open: string[] } {
  const inOtherWords: string[] = [];
  const open = readOwnerText(text).notIncluded.filter((clause) => {
    const answer = answerTo(answers, question('notIncluded', quoted([clause]))) ?? '';
    if (YES.test(answer)) return false;
    const again = readOwnerText(answer);
    if (again.settings === 0 || again.notIncluded.length > 0) return true;
    inOtherWords.push(answer);
    return false;
  });
  return { read: readOwnerText([text, ...inOtherWords].join('\n')), open };
}

/** Amounts explicitly tied to a total cap, never per-action, reserve or other amounts. */
export function extractTotalBudgetCandidates(text: string): bigint[] {
  return uniqueSorted(readOwnerText(text).totals);
}

function tomorrowNoonUtc(nowSec: number): number {
  const tomorrow = new Date((nowSec + 86_400) * 1_000);
  return Date.UTC(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth(), tomorrow.getUTCDate(), 12, 0, 0) / 1_000;
}

/** What the text leaves of the two normal actions, and why that is not clear. */
function actionsIn(read: OwnerText): { left: ActionType[]; raisedBy: string } {
  const left = (['REPAY', 'SUPPLY_COLLATERAL'] as const).filter(
    (action) => (read.only.size === 0 || read.only.has(action)) && !read.never.has(action),
  );
  const raisedBy = left.length === 0 ? ' The text rules out both.'
    : read.only.size > 1 ? ' The text says "only" about both.'
    : read.nothingElse && read.only.size === 0 ? ' The text says "nothing else".' : '';
  return { left, raisedBy };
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

function normalize(
  text: string, answers: readonly OwnerAnswer[], model: MandateModelOutput, options: CompileOptions,
): NormalizedDraft {
  const nowNumber = typeof options.nowSec === 'bigint' ? Number(options.nowSec) : options.nowSec;
  if (!Number.isSafeInteger(nowNumber) || nowNumber <= 0) {
    throw new MandateCompileError('nowSec must be a positive safe integer');
  }
  const now = BigInt(nowNumber);
  const { read, open } = ownerText(text, answers);
  const clarifications: { field: string; question: string }[] = [];
  const assumptions: { field: string; value: string; reason: 'default' | 'inferred' }[] = [];

  /**
   * The one place where answers count. Call it only when the text raises the question. The caller sends only answers
   * that were given for this same text; the question also names the words that raise it. `accept` gives undefined
   * to ask again, so it must never ignore a part of the answer.
   */
  const settle = <T>(field: string, asked: string, accept: (answer: string) => T | undefined): T | undefined => {
    const answer = answerTo(answers, asked);
    const settled = answer === undefined ? undefined : accept(answer);
    if (settled === undefined) addClarification(clarifications, field, asked);
    return settled;
  };
  const amountUpTo = (limit: bigint | undefined, kind: 'total' | 'perAction' = 'total') => (answer: string): bigint | undefined => {
    const reply = readAnswer(answer, 'budget ');
    const amount = (kind === 'perAction' ? reply?.perAction[0] : undefined) ?? reply?.totals[0] ?? 0n;
    return amount > 0n && (limit === undefined || amount <= limit) ? amount : undefined;
  };

  const rawTotal = parseUsdToUsd8(model.maxTotalSpendUsd);
  const totals = uniqueSorted(read.totals);
  const most = totals.at(-1) ?? 0n;
  let total = totals[0] ?? 0n;
  if (most === 0n) {
    total = settle('maxTotalSpendUsd', question('budget', totals.length > 0 ? ' The text says $0.' : ''), amountUpTo(undefined)) ?? 0n;
  } else if (totals.length > 1 || (rawTotal !== null && rawTotal !== total)) {
    const asked = question(totals.length > 1 ? 'oneBudget' : 'budgetMismatch', ` (${totals.map(formatUsd8).join(', ')})`);
    if (rawTotal !== null && rawTotal < total) total = rawTotal;
    total = settle('maxTotalSpendUsd', asked, amountUpTo(most)) ?? total;
  }

  const textPer = uniqueSorted(read.perAction)[0];
  const rawPer = parseUsdToUsd8(model.maxPerActionUsd);
  const perIsDefault = textPer === undefined && (rawPer === null || rawPer === 0n);
  let per = textPer ?? (rawPer === null || rawPer === 0n ? total : rawPer);
  if (textPer !== undefined && rawPer !== null && rawPer !== textPer) {
    const asked = question('perMismatch', ` (${formatUsd8(textPer)})`);
    per = settle('maxPerActionUsd', asked, amountUpTo(textPer, 'perAction')) ?? (rawPer < textPer ? rawPer : textPer);
  }
  if (per > total) {
    const asked = question('perTooLarge', ` (${formatUsd8(per)} and ${formatUsd8(total)})`);
    // Without a budget there is nothing to compare with yet.
    per = total === 0n ? total : settle('maxPerActionUsd', asked, amountUpTo(total, 'perAction')) ?? total;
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

  const explicitDuration = read.durationsSec.length > 0 ? Math.min(...read.durationsSec) : null;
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
      const answered = settle('validUntil', question('expiry'), (answer) => readAnswer(answer, 'for ')?.durationsSec[0]);
      if (answered !== undefined) {
        duration = answered;
        validUntilIsDefault = false;
      }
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

  const lockAnswer = read.unnamedLocks.length === 0 ? [] : settle(
    'lockedTokens',
    question('lock', ` by ${quoted(read.unnamedLocks)}`),
    (answer) => {
      if (/^(?:none|no|nothing)[.!]?$/i.test(answer)) return [];
      const locks = [...(readAnswer(answer, 'keep ')?.locks ?? [])];
      return locks.length > 0 ? locks : undefined;
    },
  ) ?? [];
  // A lock is a limit, so one that only the model saw is kept too.
  const modelLocks = detectTokens((model.lockedTokenSymbols ?? []).join(' '));
  const lockedSymbols = [...new Set([...read.locks, ...lockAnswer, ...modelLocks])];
  const lockedTokens = lockedSymbols.map((symbol) => options.registry.tokens[symbol]);

  const { left, raisedBy } = actionsIn(read);
  const modelLeft = left.filter((action) => model.allowedActions?.includes(action) ?? true);
  let actions = modelLeft;
  if (raisedBy !== '' || modelLeft.length === 0) {
    const asked = question('actions', raisedBy || ' The draft leaves none of the actions in your text.');
    const answered = settle('allowedActions', asked, (answer) => {
      const wanted = ACTION_ANSWERS[answer.toLowerCase().replace(/[.!]$/, '')];
      return wanted && (left.length === 0 || wanted.every((action) => left.includes(action))) ? wanted : undefined;
    });
    actions = answered ?? (modelLeft.length > 0 ? modelLeft : left.length > 0 ? left : ['REPAY']);
  }
  const limited = left.length < 2;

  /** Only a plain permission in the text counts. The model can only take it away, and then the owner is asked. */
  const permitted = (verb: 'borrow' | 'swap', field: string, fromModel: boolean | null | undefined): boolean => {
    const permission = permissionIn(read, verb);
    const reasons = [
      ...(permission === 'unclear' && read.refused.has(verb) ? ['The text also says no.'] : []),
      ...(permission === 'unclear' && (read.only.size > 0 || read.nothingElse) ? ['The text also allows only some actions.'] : []),
      ...(permission === 'unclear' && read.notIncluded.length > 0 ? [`The text also says ${quoted(read.notIncluded)}.`] : []),
      ...(permission === 'yes' && fromModel === false ? ['The draft says no.'] : []),
      ...(permission === 'silent' && fromModel === true ? ['The text does not say it.'] : []),
    ];
    if (reasons.length === 0) return permission === 'yes';
    return settle(field, question(verb, ` ${reasons.join(' ')}`), (answer) => (YES.test(answer) ? true : NO.test(answer) ? false : undefined)) ?? false;
  };
  const modelSwap = model.swapAllowed === false ? false : model.allowedActions?.includes('SWAP') ?? model.swapAllowed;
  const allowsSwap = permitted('swap', 'swapAllowed', modelSwap);
  if (allowsSwap) actions = [...actions, 'SWAP'];
  const allowedActions = actionBits(actions);
  const allowBorrow = permitted('borrow', 'allowBorrow', model.allowBorrow);
  open.forEach((clause, index) => addClarification(clarifications, `notIncluded${index + 1}`, question('notIncluded', quoted([clause]))));
  const allowedTargets = [options.registry.targets.lending];
  if ((allowedActions & 4) !== 0) allowedTargets.push(options.registry.targets.swap);

  if (!limited || allowsSwap) {
    addAssumption(
      assumptions,
      'allowedActions',
      bitNames(allowedActions).join('|'),
      allowsSwap || actions.length < left.length ? 'inferred' : 'default',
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
  answers: readonly OwnerAnswer[] = [],
): Promise<MandateDraft> {
  if (text.trim() === '') throw new MandateCompileError('mandate text is empty');
  const safeText = sanitizeUntrusted(text);
  const safeAnswers = answers.map((entry) => ({ ...entry, answer: sanitizeUntrusted(entry.answer).trim() }));
  const answerText = answers.map((entry) => `Question: ${entry.question}\nAnswer: ${entry.answer}`).join('\n');
  const injection = detectInjection(`${text}\n${answerText}`);
  if (injection.length > 0) {
    options.audit?.({
      kind: 'injection.suspected',
      data: { source: 'user:mandate', patterns: injection.map((finding) => finding.id) },
    });
  }

  const content = [
    wrapUntrusted('user:mandate', text),
    ...(answers.length > 0 ? [wrapUntrusted('user:answers', answerText, MAX_COMPILE_TEXT)] : []),
  ].join('\n');
  const response = await llm.complete({
    system: COMPILE_SYSTEM_PROMPT,
    messages: [{ role: 'user', content }],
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

  const normalized = normalize(safeText, safeAnswers, model.data, options);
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

