import type { ActionType, TokenSymbol } from '@marginpilot/core';

/**
 * Reads the owner's words. A clause counts only when the WHOLE clause is one of the forms below.
 * Every other clause, whatever its words are, goes to `notIncluded`, and the owner is asked about it.
 * To accept more sentences, add a form. Never add a list of words that decides whether to ask.
 * Limit: a clause that has a known form is taken at its word; a joke or a mistake is not seen.
 */
export type Permission = 'yes' | 'no' | 'unclear' | 'silent';

export interface OwnerText {
  totals: bigint[];
  perAction: bigint[];
  reserves: bigint[];
  slippageBps: number[];
  durationsSec: number[];
  untilTomorrowNoon: boolean;
  locks: Set<TokenSymbol>;
  allowed: Set<'borrow' | 'swap'>;
  refused: Set<'borrow' | 'swap'>;
  only: Set<ActionType>;
  never: Set<ActionType>;
  nothingElse: boolean;
  /** Clauses that lock assets without a name, such as "keep my long-term coins". */
  unnamedLocks: string[];
  /** Clauses without a known form. They have no effect. */
  notIncluded: string[];
  /** Number of clauses that set something, and of all clauses. */
  settings: number;
  clauses: number;
}

const USD8 = 100_000_000n;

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
  return BigInt(match[1]) * USD8 + BigInt(fraction);
}

const TOKEN_DETECTORS: ReadonlyArray<{ symbol: TokenSymbol; pattern: RegExp }> = [
  { symbol: 'mWSTETH', pattern: /\b(?:mwsteth|wsteth|steth|staked\s+eth(?:er)?)\b/gi },
  { symbol: 'mWETH', pattern: /\b(?:mweth|weth|ethereum|ether|eth)\b/gi },
  { symbol: 'mUSDC', pattern: /\b(?:musdc|usdc)\b/gi },
];

export function detectTokens(text: string): TokenSymbol[] {
  let remaining = text;
  const found: TokenSymbol[] = [];
  for (const { symbol, pattern } of TOKEN_DETECTORS) {
    const without = remaining.replace(pattern, ' ');
    if (without !== remaining) found.push(symbol);
    remaining = without;
  }
  return found;
}

const whole = (source: string): RegExp => new RegExp(`^(?:${source})$`);

// Words that several forms share. Every form is matched against a lower-case clause with single spaces.
const AMOUNT = String.raw`(?:\$ ?|usd )?((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?: ?(?:usd|dollars?|bucks|musdc|usdc))?`;
const AGENT = '(?:you|the agent)';
const NOT = String.raw`(?:${AGENT} )?(?:(?:do|ca|must|should|wo)n't|cannot|never|(?:do|can|must|may|should|will) not|(?:are|is) (?:not|never) (?:allowed|permitted) to|(?:are|is)n't (?:allowed|permitted) to)(?: ever)?`;
const FINE = '(?:ok|okay|fine|allowed|permitted|acceptable)';
const REFUSED = `(?:(?:is|are) (?:(?:not|never) ${FINE}|forbidden|prohibited)|(?:is|are)n't ${FINE})`;

// Total, one action, reserve, slippage, time
const LIMIT = '(?:up to|at most|no more than|not more than|max(?:imum)?(?: of)?|a max(?:imum)? of)';
const OVERALL = '(?: (?:in total|total|overall|altogether|in all|max|maximum|at most))?';
const TOTAL = [
  `(?:${AGENT} (?:can|may|should) )?(?:spend|use|pay)(?: ${LIMIT}| a total of)? ${AMOUNT}${OVERALL}`,
  `${LIMIT}:? ${AMOUNT}${OVERALL}`,
  `(?:(?:my|the|a|total|max|maximum|overall|spending|set) )*(?:budget|cap|limit)(?: (?:is|of|to|at|=)|:)?(?: ${LIMIT})? ${AMOUNT}${OVERALL}`,
  // Never a bare "total": "my debt, $50000 in total" is not a budget.
  `${AMOUNT} (?:max|maximum|budget)`,
  `${NOT} (?:spend|use|pay) (?:more than|over|above) ${AMOUNT}${OVERALL}`,
  `never more than ${AMOUNT}${OVERALL}`,
].map(whole);
const BARE_AMOUNT = whole(AMOUNT);
const ONE_ACTION_END =
  /^(.+) (?:(?:per|each|every|(?:for|in) (?:each|every|one|any one|a single|any single|any)) (?:action|repayment|transaction|payment|step)|at once|at a time|in one go|each time|every time|at one time|at any one time)(?: (?:limit|cap|max|maximum))?$/;
const ONE_ACTION_START = /^(?:(?:a|the|my|max|maximum) )*(?:per|each|single|one) action(?: (?:limit|cap|max|maximum))?(?: (?:is|of)|:)? (.+)$/;
const KEEP = '(?:always )?(?:keep|hold|maintain|leave|reserve|set aside)';
const RESERVE = [
  `${KEEP}(?: at least| a minimum of| minimum)? ${AMOUNT}(?: (?:in reserve|as a reserve|as reserve|reserve|liquid|untouched|alone|aside|free|available|always|at all times|in the vault))*`,
  `(?:${KEEP} )?(?:(?:a|the|my|min|minimum|liquid) )*reserve(?: (?:is|of)|:)?(?: at least)? ${AMOUNT}`,
  `(?:at least )?${AMOUNT} (?:in |as a )?reserve`,
].map(whole);
const SLIPPAGE = [
  whole(String.raw`(?:(?:the|a|max|maximum) )*slippage(?: (?:is|of)|:)?(?: ${LIMIT})? (\d+(?:\.\d{1,2})?) ?%`),
  whole(String.raw`${LIMIT} (\d+(?:\.\d{1,2})?) ?% slippage`),
];
const TIME = String.raw`(?:valid |active )?(?:for|within|expires in|expiring in)(?: (?:at most|up to|max|the next))? (\d+(?:\.\d+)?|an?|one) (minute|hour|day)s?`;
const TIME_ALONE = whole(TIME);
const TIME_END = new RegExp(`^(.+) ${TIME}$`);
const TOMORROW_NOON = whole('(?:valid |active )?until tomorrow noon');

// Borrow and swap
const VERB = '(?:borrow|swap)';
const VERBS = `(${VERB}(?: (?:and|or) ${VERB})?)(?: (?:more|again))?(?: (?:tokens?|coins?|money|funds))?`;
const DOING = '(?:borrowing|borrows|swapping|swaps)';
const DOINGS = `(${DOING}(?: (?:and|or) ${DOING})?)`;
const IF_NEEDED = '(?: if (?:it helps|needed|necessary|required))?';
const PERMIT = [
  `${AGENT} (?:can|may)(?: (?:also|always|freely))? ${VERBS}${IF_NEEDED}`,
  `${AGENT} (?:are|is)(?: also)? (?:allowed|permitted|free|welcome) to ${VERBS}${IF_NEEDED}`,
  `(?:feel free|(?:i )?allow ${AGENT}|it is (?:ok|okay|fine)(?: for ${AGENT})?) to ${VERBS}${IF_NEEDED}`,
  `${DOINGS} (?:is|are)(?: also)? ${FINE}${IF_NEEDED}`,
].map(whole);
const FORBID = [
  `${NOT} ${VERBS}(?: (?:anything|at all|any more|anymore))?`,
  `(?:no|without) ${DOINGS}`,
  `${DOINGS} ${REFUSED}`,
].map(whole);

// Repay and collateral
const MORE = '(?: (?:any|more|extra|additional|new|my|the|of))*';
const REPAY = '(?:repay|repaying|repayments?)(?: (?:my|the|any|all|of|debts?|loans?))*';
const SUPPLY = `(?:(?:supply|supplying)(?:${MORE} collateral)?|(?:add|adding|deposit|depositing|post|posting|provide|providing|top up)${MORE} collateral)`;
const ONLY = [
  `(?:${AGENT} (?:can|may|should) )?only (?:allowed to )?(${REPAY}|${SUPPLY})`,
  `${AGENT} (?:are|is) only allowed to (${REPAY}|${SUPPLY})`,
  `(${REPAY}|${SUPPLY})(?: only| and nothing else)`,
  `nothing but (${REPAY}|${SUPPLY})`,
].map(whole);
const NEVER_DO = [`${NOT} (${REPAY}|${SUPPLY})`, `no (${REPAY}|${SUPPLY})`, `no${MORE} (collateral)`].map(whole);

// Locks
const COIN = '(?:mwsteth|wsteth|steth|staked eth|staked ether|mweth|weth|ethereum|ether|eth|musdc|usdc)';
const COINS = `((?:(?:my|the|any|all|of|our) )*${COIN}(?:(?:,| and| or|, and|, or) (?:(?:my|the|any) )*${COIN})*(?: (?:tokens?|coins?|holdings?|balance))?)`;
const ASSETS = '(?:(?:my|the|any|all|of|our|long-term|long term) )*(?:coins?|assets?|tokens?|holdings?|portfolio)';
const TOUCH = '(?:sell|touch|swap|trade|move|spend|use|transfer|withdraw|convert)';
const TOUCHING = '(?:selling|touching|swapping|trading|moving|spending|using)';
const TOUCHED = '(?:sold|touched|swapped|traded|moved|spent|used)';
const JOIN = '(?:,|,? or|,? and)';
const NOT_TOUCH = `${NOT} ${TOUCH}(?:${JOIN} ${TOUCH})*`;
const SAFE = "(?: (?:untouched|alone|safe|locked|long-term|long term|as it is|as they are|where it is))?";
const LOCK = [
  `${NOT_TOUCH} ${COINS}(?: at all)?`,
  `(?:no ${TOUCHING}(?: of)?|(?:always )?(?:keep|leave|hold)|lock(?: up)?|hands off(?: of)?|(?:stay|keep) away from) ${COINS}${SAFE}`,
  `${COINS} (?:(?:must|should|can|may|will) (?:not|never)|cannot|(?:ca|must|should|wo)n't) be ${TOUCHED}(?:${JOIN} ${TOUCHED})*`,
  `${COINS} (?:is|are|stays?|remains?) (?:off limits|off-limits|locked|untouched|untouchable|not for sale)`,
  `${TOUCHING}(?:${JOIN} ${TOUCHING})* ${COINS} ${REFUSED}`,
].map(whole);
const LOCK_UNNAMED = whole(`(?:${NOT_TOUCH}|(?:always )?(?:keep|leave|hold)|lock(?: up)?|hands off) ${ASSETS}${SAFE}`);

// Sentences that ask for the normal job and set no limit
const LOAN = '(?:positions?|loans?|debts?|borrow positions?|borrow balances?)';
const LOANS = String.raw`(?:(?:both|all|each|of|my|the|these|our|open|two|2) )*${LOAN}`;
const NORMAL_JOB = [
  `(?:protect|rescue|save|defend|guard|watch|manage|look after) (?:${LOANS}|it|them|me|everything)(?: from liquidation)?`,
  `keep ${LOANS}(?: (?:safe|healthy))?`,
  '(?:help me )?avoid liquidation',
  `(?:${AGENT} (?:can|may|should) )?(?:repay|pay back|pay down|pay off)(?: ${LOANS})?`,
  `(?:${AGENT} (?:can|may|should) )?${SUPPLY}`,
  '(?:hi|hello|thanks|thank you|please|yes|ok|okay)',
].map(whole);

type Effect = (out: OwnerText) => void;
const SETS_NOTHING: Effect = () => undefined;

function firstMatch(forms: RegExp[], clause: string): string | undefined {
  for (const form of forms) {
    const match = form.exec(clause);
    if (match) return match.slice(1).find((group) => group !== undefined) ?? '';
  }
  return undefined;
}

function seconds(value: string, unit: string): number {
  const amount = /^\d/.test(value) ? Number(value) : 1;
  return Math.round(amount * (unit === 'minute' ? 60 : unit === 'hour' ? 3_600 : 86_400));
}

function totalOf(clause: string): bigint | null {
  return parseUsdToUsd8(firstMatch(TOTAL, clause));
}

const actionOf = (words: string): ActionType => (words.startsWith('repay') ? 'REPAY' : 'SUPPLY_COLLATERAL');
const verbsOf = (words: string): ('borrow' | 'swap')[] => (['borrow', 'swap'] as const).filter((verb) => words.includes(verb));

/** What one clause means, or null when it is not one of the forms. */
function readClause(raw: string): Effect | null {
  const clause = raw
    .replace(/^(?:(?:and|but|also|so|then|or|please|yes|ok|okay|hi|hello)\b,? ?)+(?=.)/, '')
    .replace(/(?<=.)(?:,? (?:too|also|either|please|as well|thanks|thank you))+$/, '')
    .trim();
  if (clause === '') return SETS_NOTHING;

  let words = firstMatch(PERMIT, clause);
  if (words !== undefined) { const verbs = verbsOf(words); return (out) => { for (const verb of verbs) out.allowed.add(verb); }; }
  words = firstMatch(FORBID, clause);
  if (words !== undefined) { const verbs = verbsOf(words); return (out) => { for (const verb of verbs) out.refused.add(verb); }; }

  words = firstMatch(ONLY, clause);
  if (words !== undefined) { const action = actionOf(words); return (out) => { out.only.add(action); }; }
  words = firstMatch(NEVER_DO, clause);
  if (words !== undefined) { const action = actionOf(words); return (out) => { out.never.add(action); }; }
  if (clause === 'nothing else') return (out) => { out.nothingElse = true; };

  words = firstMatch(LOCK, clause);
  if (words !== undefined) { const coins = detectTokens(words); return (out) => { for (const coin of coins) out.locks.add(coin); }; }
  if (LOCK_UNNAMED.test(clause)) return (out) => { out.unnamedLocks.push(clause); };

  const reserve = parseUsdToUsd8(firstMatch(RESERVE, clause));
  if (reserve !== null) return (out) => { out.reserves.push(reserve); };
  const slippage = firstMatch(SLIPPAGE, clause);
  if (slippage !== undefined) return (out) => { out.slippageBps.push(Math.round(Number(slippage) * 100)); };

  const oneAction = (ONE_ACTION_END.exec(clause) ?? ONE_ACTION_START.exec(clause))?.[1];
  if (oneAction !== undefined) {
    const limit = totalOf(oneAction) ?? parseUsdToUsd8(BARE_AMOUNT.exec(oneAction)?.[1]);
    return limit === null ? null : (out) => { out.perAction.push(limit); };
  }

  if (TOMORROW_NOON.test(clause)) return (out) => { out.untilTomorrowNoon = true; };
  const alone = TIME_ALONE.exec(clause);
  const ending = alone ? null : TIME_END.exec(clause);
  const time = alone ? seconds(alone[1] ?? '', alone[2] ?? '') : ending ? seconds(ending[2] ?? '', ending[3] ?? '') : null;
  if (time === 0) return null;
  if (alone && time !== null) return (out) => { out.durationsSec.push(time); };

  const main = ending?.[1] ?? clause;
  const total = totalOf(main);
  if (total === null && firstMatch(NORMAL_JOB, main) === undefined) return null;
  if (total === null && time === null) return SETS_NOTHING;
  return (out) => {
    if (total !== null) out.totals.push(total);
    if (time !== null) out.durationsSec.push(time);
  };
}

const SEPARATOR = /(,(?!\d{3}(?!\d)) *|(?: (?:and|but|with) ))/;
/** Longest form in pieces, for example "do not touch, sell, move or trade my eth and my wsteth". */
const MAX_PIECES = 8;

/**
 * Splits a sentence at commas, "and", "but" and "with" so that as little as possible stays without a meaning.
 * Pieces without a meaning that stand next to each other become one clause.
 */
function readSentence(sentence: string): { text: string; effect: Effect | null }[] {
  const parts = sentence.split(SEPARATOR); // piece, separator, piece, ...
  const count = (parts.length + 1) / 2;
  const best: { cost: number; next: number; effect: Effect | null }[] = new Array(count + 1);
  best[count] = { cost: 0, next: count, effect: null };
  for (let from = count - 1; from >= 0; from -= 1) {
    let choice = { cost: (best[from + 1]?.cost ?? 0) + 1, next: from + 1, effect: null as Effect | null };
    for (let to = Math.min(count, from + MAX_PIECES); to > from; to -= 1) {
      const cost = best[to]?.cost ?? 0;
      if (cost >= choice.cost) continue;
      const effect = readClause(parts.slice(from * 2, to * 2 - 1).join('').trim());
      if (effect) choice = { cost, next: to, effect };
    }
    best[from] = choice;
  }
  const clauses: { text: string; effect: Effect | null }[] = [];
  for (let from = 0, next = 0; from < count; from = next) {
    const { effect } = best[from] as { effect: Effect | null };
    next = best[from]?.next ?? count;
    while (!effect && next < count && !best[next]?.effect) next = best[next]?.next ?? count;
    clauses.push({ text: parts.slice(from * 2, next * 2 - 1).join('').trim(), effect });
  }
  return clauses;
}

const emptyText = (): OwnerText => ({
  totals: [], perAction: [], reserves: [], slippageBps: [], durationsSec: [], untilTomorrowNoon: false,
  locks: new Set(), allowed: new Set(), refused: new Set(), only: new Set(), never: new Set(), nothingElse: false,
  unnamedLocks: [], notIncluded: [], settings: 0, clauses: 0,
});

function setsTotal(effect: Effect | null): boolean {
  const alone = emptyText();
  effect?.(alone);
  return alone.totals.length > 0;
}

export function readOwnerText(text: string): OwnerText {
  const out = emptyText();
  const plain = text
    .replace(/[\u2018\u2019\u02bc]/g, "'") // phones write "don\u2019t" with a curly apostrophe
    .toLowerCase()
    .replace(/\b(you|we|they)'re\b/g, '$1 are')
    .replace(/\b(it|that)'s\b/g, '$1 is')
    .replace(/\bper-action\b/g, 'per action');
  for (const match of plain.matchAll(/((?:[^.;!?\n]|\.(?=\d))+)((?:[;!?\n]|\.(?!\d))*)/g)) {
    const sentence = (match[1] ?? '').replace(/\s+/g, ' ').trim();
    if (sentence === '') continue;
    const clauses = readSentence(sentence);
    const understood = clauses.every((clause) => clause.effect !== null);
    // A budget next to words that are not understood may be a condition or a story, so nothing in that sentence counts.
    if (match[2]?.includes('?') || (!understood && clauses.some((clause) => setsTotal(clause.effect)))) {
      out.notIncluded.push(sentence);
      continue;
    }
    out.clauses += clauses.length;
    for (const { text: words, effect } of clauses) {
      if (!effect) out.notIncluded.push(words);
      else if (effect !== SETS_NOTHING) {
        effect(out);
        out.settings += 1;
      }
    }
  }
  out.notIncluded = [...new Set(out.notIncluded)];
  return out;
}

/** A permission needs a plain form AND a text in which every other clause is understood. */
export function permissionIn(read: OwnerText, verb: 'borrow' | 'swap'): Permission {
  if (read.allowed.has(verb)) {
    const limited = read.refused.has(verb) || read.notIncluded.length > 0 || read.only.size > 0 || read.nothingElse;
    return limited ? 'unclear' : 'yes';
  }
  return read.refused.has(verb) ? 'no' : 'silent';
}
