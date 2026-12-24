import { describe, expect, test } from 'vitest';

import { ScriptedLlm } from '../src/llm/scripted.js';
import { compileMandate, isDraftConfirmable } from '../src/mandate/compile.js';
import { LOCAL_TEST_REGISTRY } from '../src/mandate/registry.js';

const { tokens } = LOCAL_TEST_REGISTRY;
type Model = Record<string, unknown>;

async function read(text: string, model: Model = {}) {
  const draft = await compileMandate(text, new ScriptedLlm([{ structured: model }]), { registry: LOCAL_TEST_REGISTRY, nowSec: 1_700_000_000 });
  const { mandate } = draft;
  return {
    draft, total: Number(mandate.maxTotalSpendUsd) / 1e8, per: Number(mandate.maxPerActionUsd) / 1e8,
    hours: Number(mandate.validUntil - mandate.validFrom) / 3_600, borrow: mandate.allowBorrow,
    swap: (mandate.allowedActions & 4) !== 0, actions: mandate.allowedActions, locked: mandate.lockedTokens,
    asks: draft.clarifications.map((entry) => entry.field),
  };
}

/** The lines the page adds to `text` when the owner answers the question about `field`; every quote gets "yes". */
async function answers(text: string, field: string, answer: string, model: Model = {}): Promise<string> {
  const { draft } = await read(text, model);
  expect(draft.clarifications.map((entry) => entry.field)).toContain(field);
  return draft.clarifications.map((entry) => `${entry.question} ${entry.field === field ? answer : 'yes'}`).join('\n');
}

describe('an old answer never beats the current text', () => {
  test.each([
    ['budget', 'Protect my loans.', 'maxTotalSpendUsd', '$500', 'Budget $200.', { total: 200, asks: [] }],
    ['borrow', 'Budget $200. You can borrow. No.', 'allowBorrow', 'yes', 'Budget $200. Do not borrow.', { borrow: false, asks: [] }],
    ['swap', 'Budget $200. You can swap. No.', 'swapAllowed', 'yes', 'Budget $200. Do not swap.', { swap: false, asks: [] }],
    ['borrow, silent text', 'Budget $200. You can borrow. No.', 'allowBorrow', 'yes', 'Budget $200.', { borrow: false, asks: [] }],
    ['borrow no, then allowed', 'Budget $200. You can borrow. No.', 'allowBorrow', 'no', 'Budget $200. You can borrow.', { borrow: true, asks: [] }],
    ['actions', 'Budget $200. Protect my loans, nothing else.', 'allowedActions', 'both', 'Budget $200. Only repay.', { actions: 1, asks: [] }],
    ['per action', 'Budget $200. At most $300 per action.', 'maxPerActionUsd', '$150', 'Budget $200. At most $50 per action.', { per: 50, asks: [] }],
    ['a named lock', 'Budget $200. Keep my coins.', 'lockedTokens', 'none', 'Budget $200. Keep my ETH.', { locked: [tokens.mWETH], asks: [] }],
    ['a quote', 'Budget $200. Only pool 1.', 'notIncluded1', 'at most $150 per action', 'Budget $200. Only on Mondays.', { per: 200, asks: ['notIncluded1'] }],
  ])('%s', async (_label, before, field, answer, after, expected) => {
    expect(await read(`${after}\n${await answers(before, field, answer)}`)).toMatchObject(expected);
  });

  test('time', async () => {
    const model = { validUntil: 'no date' };
    const old = await answers('Budget $200.', 'validUntil', '2 hours', model);
    expect(await read(`Budget $200.\n${old}`, model)).toMatchObject({ hours: 2, asks: [] });
    expect(await read(`Budget $200. Valid for 6 hours.\n${old}`, model)).toMatchObject({ hours: 6, asks: [] });
  });
});

describe('an answer belongs to the question as it was asked: other words in the text ask again', () => {
  test.each([
    ['another unnamed lock', 'Budget $200. Keep my coins.', 'lockedTokens', 'none', 'Budget $200. Keep my portfolio.'],
    ['one more unnamed lock', 'Budget $200. Keep my coins.', 'lockedTokens', 'none', 'Budget $200. Keep my coins. Keep my portfolio.'],
    ['a refusal instead of an unclear word', 'Budget $200. You can borrow. No.', 'allowBorrow', 'yes', 'Budget $200. You can borrow. Do not borrow.'],
    ['"only repay" instead of an unclear word', 'Budget $200. You can borrow. No.', 'allowBorrow', 'yes', 'Budget $200. You can borrow. Only repay.'],
    ['another unclear word', 'Budget $200. You can borrow. No.', 'allowBorrow', 'yes', 'Budget $200. You can borrow. Ask me first.'],
    ['other budgets', 'Budget $50. Budget $500.', 'maxTotalSpendUsd', '$500', 'Budget $50. Budget $600.'],
    ['another conflict about actions', 'Budget $200. Protect my loans, nothing else.', 'allowedActions', 'both', 'Budget $200. Do not repay. No collateral.'],
    ['another per-action limit', 'Budget $200. At most $300 per action.', 'maxPerActionUsd', '$150', 'Budget $200. At most $250 per action.'],
  ])('%s', async (_label, before, field, answer, after) => {
    const same = await read(`${before}\n${await answers(before, field, answer)}`);
    expect(same.asks).toEqual([]);
    const changed = await read(`${after}\n${await answers(before, field, answer)}`);
    expect(changed.asks).toContain(field);
    expect(changed.borrow).toBe(false);
    const fresh = await read(`${after}\n${await answers(before, field, answer)}\n${await answers(after, field, field === 'maxTotalSpendUsd' ? '$50' : answer)}`);
    expect(fresh.asks).toEqual([]); // no dead end
  });
});

describe('an answer that contradicts the text asks again', () => {
  test.each<[string, string, string, string, Model]>([
    ['more than every budget in the text', 'Budget $50. Budget $500.', 'maxTotalSpendUsd', '$900', {}],
    ['more than the budget in the text', 'Budget $200.', 'maxTotalSpendUsd', '$300', { maxTotalSpendUsd: 300 }],
    ['more than the per-action limit in the text', 'Budget $200. At most $50 per action.', 'maxPerActionUsd', '$80', { maxPerActionUsd: 80 }],
    ['more per action than the budget', 'Budget $200. At most $300 per action.', 'maxPerActionUsd', '$250', {}],
    ['an action that the text forbids', 'Budget $200. Do not repay. Nothing else.', 'allowedActions', 'both', {}],
  ])('%s', async (_label, text, field, answer, model) => {
    expect((await read(`${text}\n${await answers(text, field, answer, model)}`, model)).asks).toEqual([field]);
  });

  test('a plain "no" in the text needs no question, whatever the model says', async () => {
    expect(await read('Budget $200. Do not borrow.', { allowBorrow: true })).toMatchObject({ borrow: false, asks: [] });
  });
});

describe('fixed answers are only the word itself', () => {
  const BORROW = 'Budget $200. You can borrow. Never borrow.';
  test.each(['yes', 'Yes.', 'YES!'])('"%s" is yes', async (answer) => {
    expect(await read(`${BORROW}\n${await answers(BORROW, 'allowBorrow', answer)}`)).toMatchObject({ borrow: true, asks: [] });
  });
  test.each([
    ['allowBorrow', BORROW, ['yes, но нет', 'yes?', 'no?', 'yes 不', 'yes...', 'yes ❌', 'no но да']],
    ['notIncluded1', 'Budget $200. Only pool 1.', ['yes, но нет', 'yes?', 'yes 不', 'yes ❌']],
    ['lockedTokens', 'Budget $200. Keep my coins.', ['none?', 'no, но ETH', 'none кроме ETH', 'nothing?']],
    ['allowedActions', 'Budget $200. Protect my loans, nothing else.', ['both?', 'both нет', 'repay?']],
  ])('%s asks again', async (field, text, unclear) => {
    for (const answer of unclear) {
      expect((await read(`${text}\n${await answers(text, field, answer)}`)).asks, answer).toEqual([field]);
    }
  });
  test('a confirmable draft stays confirmable', async () => {
    const text = 'Budget $200. Keep my coins.';
    expect(isDraftConfirmable((await read(`${text}\n${await answers(text, 'lockedTokens', 'None.')}`)).draft)).toBe(true);
  });
});
