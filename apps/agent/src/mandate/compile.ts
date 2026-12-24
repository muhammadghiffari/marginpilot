import {
  MandateDraftSchema,
  type ActionType,
  type MandateDraft,
  type TokenSymbol,
} from '@marginpilot/core';
import { z } from 'zod';

import type { LlmClient } from '../llm/client.js';
import { COMPILE_SYSTEM_PROMPT, detectInjection, sanitizeUntrusted, wrapUntrusted } from '../prompts.js';
import type { TokenRegistry } from './registry.js';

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
  'Which asset do you want locked and left untouched (for example mWETH or mWSTETH)?';
const ACTIONS_QUESTION =
  'The text and the draft disagree on the allowed actions. Which one should be allowed, repay or supply?';
const BORROW_QUESTION = 'May the agent borrow? Answer yes or no:';
const SWAP_QUESTION = 'May the agent swap one token for another? Answer yes or no:';
const BUDGET_QUESTIONS = [BUDGET_QUESTION, ONE_BUDGET_QUESTION, BUDGET_MISMATCH_QUESTION];
const QUESTIONS = [...BUDGET_QUESTIONS, LOCK_QUESTION, ACTIONS_QUESTION, BORROW_QUESTION, SWAP_QUESTION];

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
    .filter((line) => !QUESTIONS.some((question) => line.startsWith(question)))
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

export function parseUsdToUsd8(value: string | number | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  let raw = (typeof value === 'number' ? String(value) : value).trim();
  if (raw === '') return null;
  raw = raw
    .replace(/^\$\s*/, '')
    .replace(/,/g, '')
    .replace(/^usd\s*/i, '')
    .replace(/\s*(?:usd|dollars?)$/i, '')
    .trim();
  const match = /^(\d+)(?:\.(\d{1,8}))?$/.exec(raw);
  if (!match?.[1]) return null;
  const fraction = (match[2] ?? '').padEnd(8, '0');
  return BigInt(match[1]) * USDC_SCALE + BigInt(fraction);
}

function formatUsd8(value: bigint): string {
  const whole = value / USDC_SCALE;
  const fraction = (value % USDC_SCALE).toString().padStart(8, '0').slice(0, 2);
  return `$${whole.toString()}.${fraction}`;
}

interface MoneyMatch {
  value: bigint;
  context: string;
}

const MONEY_RE = /\$?\s*(\d(?:[\d,]*\d)?(?:\.\d{1,8})?)(?:\s*(?:usd|dollars?))?/gi;

function clauseAt(text: string, index: number, length: number): string {
  let start = 0;
  let end = text.length;
  const delimiter = /,|;|\n|\.(?=\s|$)/g;
  let match: RegExpExecArray | null;
  while ((match = delimiter.exec(text)) !== null) {
    if (match.index < index) start = match.index + 1;
    else if (match.index >= index + length) {
      end = match.index;
      break;
    }
  }
  return text.slice(start, end).toLowerCase();
}

function moneyMatches(text: string): MoneyMatch[] {
  const matches: MoneyMatch[] = [];
  MONEY_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MONEY_RE.exec(text)) !== null) {
    const token = match[1];
    if (!token) continue;
    const value = parseUsdToUsd8(token);
    if (value === null) continue;
    matches.push({ value, context: clauseAt(text, match.index, match[0].length) });
  }
  return matches;
}

function uniqueSorted(values: bigint[]): bigint[] {
  return [...new Set(values)].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

function excludedFromBudget(context: string): boolean {
  if (/\bper[- ]action\b|\beach action\b/.test(context)) return true;
  if (/%|\bslippage\b/.test(context)) return true;
  if (/\b(?:reserve|liquid)\b/.test(context) && /\b(?:keep|hold|maintain|always)\b/.test(context)) return true;
  return false;
}

/**
 * Amounts explicitly tied to a total/budget/spend cap, never per-action or reserve amounts.
 * An answer to our budget question replaces the amounts in the text.
 */
export function extractTotalBudgetCandidates(text: string): bigint[] {
  const answer = answerTo(text, ...BUDGET_QUESTIONS);
  if (answer !== undefined) {
    const amount = parseUsdToUsd8(answer.replace(/\.$/, ''));
    const amounts = amount === null ? extractTotalBudgetCandidates(answer) : [amount];
    if (amounts.length > 0) return amounts;
  }
  return uniqueSorted(
    moneyMatches(withoutAnswers(text))
      .filter(
        (entry) =>
          !excludedFromBudget(entry.context) &&
          /\b(?:total|budget|spend|up to|at most|no more than|max(?:imum)?)\b/.test(entry.context),
      )
      .map((entry) => entry.value),
  );
}

function extractPerActionCandidates(text: string): bigint[] {
  return uniqueSorted(
    moneyMatches(text)
      .filter((entry) => /\bper[- ]action\b|\beach action\b/.test(entry.context))
      .map((entry) => entry.value),
  );
}

function extractReserveCandidates(text: string): bigint[] {
  return uniqueSorted(
    moneyMatches(text)
      .filter(
        (entry) =>
          /\b(?:reserve|liquid)\b/.test(entry.context) &&
          /\b(?:keep|hold|maintain|always)\b/.test(entry.context),
      )
      .map((entry) => entry.value),
  );
}

function extractSlippageBps(text: string): number | null {
  const pattern = /(\d+(?:\.\d{1,2})?)\s*%/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const context = text
      .slice(Math.max(0, match.index - 40), Math.min(text.length, match.index + match[0].length + 20))
      .toLowerCase();
    if (!/\bslippage\b/.test(context)) continue;
    return Math.round(Number(match[1]) * 100);
  }
  return null;
}

function extractDurationSec(text: string): number | null {
  const match = /\b(?:valid\s+(?:for|until)\s+)?(\d+(?:\.\d+)?)\s*(minutes?|hours?|days?)\b/i.exec(text);
  if (!match?.[1] || !match[2]) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = match[2].toLowerCase();
  const multiplier = unit.startsWith('minute') ? 60 : unit.startsWith('hour') ? 3_600 : 86_400;
  return Math.round(value * multiplier);
}

function tomorrowNoonUtc(nowSec: number): number {
  const tomorrow = new Date((nowSec + 86_400) * 1_000);
  return Date.UTC(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth(), tomorrow.getUTCDate(), 12, 0, 0) / 1_000;
}

const TOKEN_DETECTORS: ReadonlyArray<{ symbol: TokenSymbol; pattern: RegExp }> = [
  { symbol: 'mWSTETH', pattern: /\b(?:mwsteth|wsteth|staked\s+eth)\b/gi },
  { symbol: 'mWETH', pattern: /\b(?:mweth|weth|eth)\b/gi },
  { symbol: 'mUSDC', pattern: /\b(?:musdc|usdc)\b/gi },
];

function detectTokens(text: string): TokenSymbol[] {
  let remaining = text;
  const found: TokenSymbol[] = [];
  for (const detector of TOKEN_DETECTORS) {
    detector.pattern.lastIndex = 0;
    if (detector.pattern.test(remaining)) found.push(detector.symbol);
    remaining = remaining.replace(detector.pattern, ' ');
  }
  return found;
}

const NOT_TO = String.raw`(?:(?:do|ca|must|should|wo)n't|(?:do|can|must|may|should|will|allowed)\s+not|cannot|never|not\s+allowed\s+to|not\s+to)`;
const HANDS_OFF = new RegExp(
  String.raw`\buntouched\b` +
    String.raw`|\b${NOT_TO}\s+(?:ever\s+)?(?:sell|touch|swap|trade|move|spend|use)\b(?!\s+(?:more|over|above|\$|\d))` +
    String.raw`|\b(?:not|never|cannot|can't)\s+be\s+(?:sold|touched|swapped|traded|moved|spent|used)\b` +
    String.raw`|\b(?:selling|touching|swapping|trading|moving)\b.*(?:\b(?:not|never)\b|n't\b)`,
  'i',
);
const PRESERVATION_CUE = /\b(?:keep|hold|long[- ]term|leave)\b/i;
const ASSET_WORD = /\b(?:coins?|assets?|tokens?|holdings?|portfolio)\b/i;

function detectsLockIntent(text: string): { tokens: TokenSymbol[]; ambiguous: boolean } {
  const tokens = new Set<TokenSymbol>();
  let ambiguous = false;

  for (const sentence of text.split(/[.;\n]+/)) {
    // "Do not touch, sell or trade my ETH": the refusal also covers the verbs after the comma.
    let openRefusal = false;
    for (const clause of sentence.split(/,\s*/)) {
      const handsOff: boolean =
        HANDS_OFF.test(clause) || (openRefusal && /^\s*(?:(?:or|and)\s+)?(?:sell|touch|swap|trade|move)\b/i.test(clause));
      if (!handsOff && !PRESERVATION_CUE.test(clause)) continue;
      const reserveClause =
        /\b(?:reserve|liquid)\b/i.test(clause) && /\b(?:keep|hold|maintain)\b/i.test(clause) && !handsOff;
      if (reserveClause) continue;

      const clauseTokens = detectTokens(clause);
      for (const token of clauseTokens) tokens.add(token);
      if (clauseTokens.length === 0 && ASSET_WORD.test(clause)) ambiguous = true;
      openRefusal = handsOff && clauseTokens.length === 0;
    }
  }

  return { tokens: [...tokens], ambiguous };
}

type Permission = 'yes' | 'no' | 'unclear' | 'silent';

const NEGATION = /\b(?:no|not|never|without|none|nothing|cannot)\b|n't\b/gi;
/** Words that limit a permission or a refusal in a way the mandate cannot hold. */
const CONDITION = /\b(?:if|unless|until|except|only|more than|less than|over|above|beyond|up to|at most|max(?:imum)?|when|before|after)\b/i;
const HARMLESS_IF = /\bif\s+(?:it\s+helps|needed|necessary|required)\b/gi;

/**
 * What the text says about borrowing or swapping. Only the plain forms count: anything else that names
 * the verb is `unclear` and becomes a question, so a sentence we misread never widens the mandate.
 */
function readPermission(text: string, verb: 'borrow' | 'swap'): Permission {
  const both = '(?:borrow(?:ing|s)?|swap(?:ping|s)?)';
  const word = String.raw`(?:${both}\s+(?:and|or)\s+)?${verb === 'borrow' ? 'borrow(?:ing|s)?' : 'swap(?:ping|s)?'}\b`;
  const start = String.raw`^\s*(?:(?:and|also|but|so|yes|please|you|we|it|i|the|agent|is|are|you're|it's|feel)\s+)*`;
  const mention = new RegExp(String.raw`\b${word}(?!\s+(?:positions?|balances?|rates?)\b)`, 'i');
  const refused = new RegExp(
    String.raw`(?:\b(?:no|not|never|without|cannot)|n't)\s+(?:(?:ever|be|allowed|permitted|to|allow|any|you|the|agent|do|use|want|more)\s+)*${word}` +
      String.raw`|\b${word}(?:\s+(?:and|or)\s+${both})?\s+(?:is|are)(?:\s+(?:not|never|forbidden|prohibited)\b|n't\b)`,
    'i',
  );
  const allowed = new RegExp(
    String.raw`${start}(?:can|may|could|(?:allowed|permitted|free|ok|okay|fine)\s+to|allow(?:\s+you|\s+the\s+agent)?(?:\s+to)?)\s+(?:also\s+)?${word}` +
      String.raw`|${start}${word}(?:\s+(?:and|or)\s+${both})?\s+(?:is|are)\s+(?:also\s+)?(?:ok|okay|fine|allowed|permitted|acceptable)\b`,
    'i',
  );

  const found = new Set<Permission>();
  for (const sentence of text.match(/[^.;!?\n]+\??/g) ?? []) {
    const clauses = sentence.replace(HARMLESS_IF, '').split(',');
    clauses.forEach((clause, index) => {
      if (!mention.test(clause)) return;
      const negations = clause.match(NEGATION)?.length ?? 0;
      if (negations === 1 && refused.test(clause) && !CONDITION.test(clause)) {
        found.add('no');
        return;
      }
      const restIsHarmless = clauses.every(
        (other, position) => position === index || (!CONDITION.test(other) && (!other.match(NEGATION) || HANDS_OFF.test(other))),
      );
      const plain = negations === 0 && !CONDITION.test(clause) && !/[$\d]/.test(clause) && !sentence.endsWith('?');
      found.add(plain && restIsHarmless && allowed.test(clause) ? 'yes' : 'unclear');
    });
  }
  if (found.size === 0) return 'silent';
  return found.size === 1 ? ([...found][0] as Permission) : 'unclear';
}

/** The stricter of text and model wins. Unclear words, or a model that disagrees, give a question. */
function decidePermission(
  text: string,
  verb: 'borrow' | 'swap',
  question: string,
  model: boolean | null | undefined,
): { allowed: boolean; ask: boolean } {
  const answer = answerTo(text, question);
  if (answer !== undefined && /^yes\W*$/i.test(answer)) return { allowed: true, ask: false };
  if (answer !== undefined && /^no\b/i.test(answer)) return { allowed: false, ask: false };
  const permission = readPermission(withoutAnswers(text), verb);
  const allowed = permission === 'yes' && model !== false;
  return { allowed, ask: permission === 'unclear' || (typeof model === 'boolean' && model !== (permission === 'yes')) };
}

function onlyAction(text: string): ActionType | null {
  if (/\bonly\s+(?:allowed\s+to\s+)?repay(?:ing)?\b|\bnothing\s+but\s+repay|\brepay(?:ing)?\s+only\b/i.test(text)) return 'REPAY';
  if (/\bonly\s+(?:allowed\s+to\s+)?supply(?:ing)?\b|\bnothing\s+but\s+supply|\bsupply(?:ing)?\s+only\b/i.test(text)) return 'SUPPLY_COLLATERAL';
  return null;
}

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
  // Phones and word processors write "don\u2019t" with a curly apostrophe.
  const answeredText = input.replace(/[\u2018\u2019\u02bc]/g, "'");
  const text = withoutAnswers(answeredText);
  const clarifications: { field: string; question: string }[] = [];
  const assumptions: { field: string; value: string; reason: 'default' | 'inferred' }[] = [];

  const rawTotal = parseUsdToUsd8(model.maxTotalSpendUsd);
  const totalCandidates = extractTotalBudgetCandidates(answeredText);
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

  const perCandidates = extractPerActionCandidates(text);
  const rawPer = parseUsdToUsd8(model.maxPerActionUsd);
  let per = total;
  let perIsDefault = true;
  if (perCandidates.length > 0) {
    per = perCandidates[0] as bigint;
    perIsDefault = false;
    if (rawPer !== null && rawPer !== per) {
      per = rawPer < per ? rawPer : per;
      addClarification(
        clarifications,
        'maxPerActionUsd',
        'The text and the draft disagree on the per-action limit. What single per-action cap should apply?',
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
      'The per-action cap is larger than the total budget. What per-action cap should apply?',
    );
  }
  if (perIsDefault) {
    addAssumption(assumptions, 'maxPerActionUsd', formatUsd8(per), 'default');
  }

  const reserveCandidates = extractReserveCandidates(text);
  const rawReserve = parseUsdToUsd8(model.minLiquidReserveUsd);
  let reserve = 0n;
  let reserveIsDefault = true;
  if (reserveCandidates.length > 0) {
    reserve = reserveCandidates[0] as bigint;
    reserveIsDefault = false;
  } else if (rawReserve !== null && rawReserve > 0n) {
    reserve = rawReserve;
    reserveIsDefault = false;
    addAssumption(assumptions, 'minLiquidReserveUsd', formatUsd8(reserve), 'inferred');
  }
  if (reserveIsDefault) {
    addAssumption(assumptions, 'minLiquidReserveUsd', formatUsd8(reserve), 'default');
  }

  const textSlippageBps = extractSlippageBps(text);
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

  const explicitDuration = extractDurationSec(text);
  const tomorrowNoon = /\btomorrow\s+noon\b/i.test(text) ? tomorrowNoonUtc(nowNumber) : null;
  const modelDuration = model.validForSec ?? null;
  let duration = DEFAULT_VALIDITY_SEC;
  let validUntilIsDefault = true;

  if (tomorrowNoon !== null) {
    duration = tomorrowNoon - nowNumber;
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
        'The expiry in the draft is invalid or in the past. What expiry should apply?',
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

  const lockIntent = detectsLockIntent(text);
  const lockAnswer = detectTokens(answerTo(answeredText, LOCK_QUESTION) ?? '');
  if (lockIntent.ambiguous && lockAnswer.length === 0) {
    addClarification(
      clarifications,
      'lockedTokens',
      LOCK_QUESTION,
    );
  }
  // A lock is a limit, so one that only the model saw is kept too.
  const modelLocks = detectTokens((model.lockedTokenSymbols ?? []).join(' '));
  const lockedSymbols = [...new Set([...lockIntent.tokens, ...lockAnswer, ...modelLocks])];
  const lockedTokens = lockedSymbols.map((symbol) => options.registry.tokens[symbol]);

  const answeredAction = onlyAction(`only ${answerTo(answeredText, ACTIONS_QUESTION) ?? ''}`);
  const only = answeredAction ?? onlyAction(text);
  const textActions: ActionType[] = only ? [only] : ['REPAY', 'SUPPLY_COLLATERAL'];
  const modelActions = answeredAction ? null : model.allowedActions;
  let actions = modelActions ? textActions.filter((action) => modelActions.includes(action)) : textActions;
  if (actions.length === 0) {
    actions = textActions;
    addClarification(clarifications, 'allowedActions', ACTIONS_QUESTION);
  }
  const modelSwap = model.swapAllowed === false ? false : model.allowedActions?.includes('SWAP') ?? model.swapAllowed;
  const swap = decidePermission(answeredText, 'swap', SWAP_QUESTION, modelSwap);
  if (swap.ask) addClarification(clarifications, 'swapAllowed', SWAP_QUESTION);
  const allowsSwap = swap.allowed;
  if (allowsSwap && only === null) actions = [...actions, 'SWAP'];
  const allowedActions = actionBits(actions);
  const borrow = decidePermission(answeredText, 'borrow', BORROW_QUESTION, model.allowBorrow);
  if (borrow.ask) addClarification(clarifications, 'allowBorrow', BORROW_QUESTION);
  const allowBorrow = borrow.allowed;
  const allowedTargets = [options.registry.targets.lending];
  if ((allowedActions & 4) !== 0) allowedTargets.push(options.registry.targets.swap);

  if (only === null) {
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
  const safeText = sanitizeUntrusted(text);
  const injection = detectInjection(text);
  if (injection.length > 0) {
    options.audit?.({
      kind: 'injection.suspected',
      data: { source: 'user:mandate', patterns: injection.map((finding) => finding.id) },
    });
  }

  const response = await llm.complete({
    system: COMPILE_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: wrapUntrusted('user:mandate', text) }],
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

