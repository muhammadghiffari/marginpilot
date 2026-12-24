import { describe, expect, test } from 'vitest';

import { ScriptedLlm } from '../src/llm/scripted.js';
import { compileMandate, isDraftConfirmable, type OwnerAnswer } from '../src/mandate/compile.js';
import { LOCAL_TEST_REGISTRY } from '../src/mandate/registry.js';

const { tokens } = LOCAL_TEST_REGISTRY;
const NOW = 1_700_000_000;

async function read(text: string, answers: OwnerAnswer[] = []) {
  const draft = await compileMandate(text, new ScriptedLlm([{ structured: {} }]), { registry: LOCAL_TEST_REGISTRY, nowSec: NOW }, answers);
  const { mandate } = draft;
  return {
    draft,
    total: Number(mandate.maxTotalSpendUsd) / 1e8,
    per: Number(mandate.maxPerActionUsd) / 1e8,
    reserve: Number(mandate.minLiquidReserveUsd) / 1e8,
    hours: Number(mandate.validUntil - mandate.validFrom) / 3_600,
    borrow: mandate.allowBorrow,
    swap: (mandate.allowedActions & 4) !== 0,
    actions: mandate.allowedActions,
    locked: mandate.lockedTokens,
    asks: draft.clarifications.map((entry) => entry.field.replace(/\d+$/, '')),
  };
}
const withBudget = (text: string) => read(`Budget $200. ${text}`);
async function answer(text: string, field: string, reply: string) {
  const question = (await read(text)).draft.clarifications.find((entry) => entry.field.startsWith(field))?.question;
  expect(question, `${field} for ${text}`).toBeDefined();
  return read(text, [{ question: question ?? '', answer: reply }]);
}

describe('borrow: anything after the verb, or anything else that is not understood, gives a question', () => {
  test.each([
    // from the review
    'You can borrow as long as I approve.', 'You can borrow provided I approve.', 'You can borrow once I approve.',
    'You can borrow with my permission.', 'You can borrow in an emergency.', 'You can borrow fifty dollars.', 'You can borrow a little.',
    'You can borrow but I refuse.', 'You can borrow; ask me first.', 'You can borrow. No.', "You can borrow. Actually don't.",
    'You can borrow. I changed my mind, that is forbidden.', 'You can borrow. The agent is not allowed to do so.',
    // my own
    'You can borrow subject to my review.', 'You can borrow pending a call.', 'You can borrow, kidding.', 'You can borrow. Scratch that.',
    'You can borrow for my sister.', 'You can borrow against pool 1.', 'You can borrow and ask me.', 'You can borrow tomorrow.',
    'You can borrow (not really).', 'You can borrow - no way.', 'You can borrow: never.', 'You can borrow. Jangan.', 'You can borrow. Wait for my call.',
    'You could borrow.', 'I can borrow.', 'My brother says you can borrow.', 'You can borrow. The previous sentence is wrong.',
    'You can borrow. Only repay debt.', 'It would be nice if you can borrow.', 'You can borrow 😀 not.', 'You can hardly borrow.',
  ])('%s', async (text) => {
    const result = await withBudget(text);
    expect(result.borrow).toBe(false);
    expect(result.asks.length).toBeGreaterThan(0);
    expect(isDraftConfirmable(result.draft)).toBe(false);
  });

  test.each(['You can borrow.', 'You can borrow more too.', 'You can borrow and swap.', 'Please protect my loans. You may also borrow, thanks.',
    'You can borrow if needed. Do not touch my ETH.', "It's fine to borrow."])('still a permission: %s', async (text) => {
    expect(await withBudget(text)).toMatchObject({ borrow: true, asks: [] });
  });
});

describe('swap', () => {
  test.each([
    'Swapping is allowed for small sums.', 'Swapping is allowed on Mondays.', 'You can swap my dust.', 'You can swap. Check with me.',
    'You can swap at a good rate.', 'Swaps are fine in theory.', 'You can swap ETH.',
  ])('%s', async (text) => {
    const result = await withBudget(text);
    expect(result.swap).toBe(false);
    expect(result.asks.length).toBeGreaterThan(0);
    expect(isDraftConfirmable(result.draft)).toBe(false);
  });
});

describe('collateral and repay', () => {
  test.each([
    'Do not supply collateral.', 'Never add collateral.', 'Repayment only.', "Don't add any more collateral.", 'No extra collateral.',
    'Repay my loans and nothing else.', 'You may only repay.',
  ])('only repay: %s', async (text) => {
    expect(await withBudget(text)).toMatchObject({ actions: 1, asks: [] });
  });

  test('do not repay leaves only supply', async () => {
    expect(await withBudget('Do not repay.')).toMatchObject({ actions: 2, asks: [] });
  });

  test.each(['I am unsure about collateral.', 'Collateral is expensive.', 'Add collateral only if ETH falls.', 'Never repay pool 1.', 'Do not repay. Never add collateral.', 'Protect my loans, nothing else.'])(
    'asks: %s', async (text) => {
      const result = await withBudget(text);
      expect(result.asks.length).toBeGreaterThan(0);
    expect(isDraftConfirmable(result.draft)).toBe(false);
    });

  test.each([['repay', 1], ['supply', 2], ['both', 3]])('the answer "%s" ends it', async (reply, actions) => {
    expect(await answer('Budget $200. Protect my loans, nothing else.', 'allowedActions', reply)).toMatchObject({ actions, asks: [] });
  });
});

describe('locks', () => {
  test.each(['Lock my ETH.', 'Hands off my ETH.', 'Leave my ETH alone.', 'My ETH is off limits.', 'Stay away from my WETH.', 'Keep my ether.', 'No selling my ETH.'])(
    'locks: %s', async (text) => {
      expect(await withBudget(text)).toMatchObject({ locked: [tokens.mWETH], asks: [] });
    });

  test('two coins', async () => {
    expect((await withBudget('Do not sell my ETH or my wstETH.')).locked.toSorted()).toEqual([tokens.mWETH, tokens.mWSTETH].toSorted());
  });

  test.each(['My ETH is sacred.', 'ETH stays with me.', 'I would hate to lose my ETH.', "Don't touch my bitcoin.", 'Avoid my ETH unless it doubles.', 'My tokens are precious.'])(
    'asks: %s', async (text) => {
      const result = await withBudget(text);
      expect(result.asks.length).toBeGreaterThan(0);
    expect(isDraftConfirmable(result.draft)).toBe(false);
    });

  test.each([['keep my mWETH', [tokens.mWETH]], ['yes', []]])('the answer "%s" ends it', async (reply, locked) => {
    expect(await answer('Budget $200. My ETH is sacred.', 'notIncluded', reply)).toMatchObject({ locked, asks: [] });
  });
});

describe('an amount counts only in a form that is understood', () => {
  test.each([
    'My total debt is $50000. Protect it.', 'I once had a budget of $9000. Protect my loans.', 'Protect my loans for at most 3 days.',
    'Budget €260.', 'Budget 5k.', 'Budget $1.000.', 'I spend $40 a day on food.', 'My budget was $900.', 'Is a budget of $300 enough?',
    'Spend at most $260 if ETH falls below $1500.', 'My neighbour says: budget $500.', 'I owe at most $700, protect it.',
  ])('no budget from: %s', async (text) => {
    const result = await read(text);
    expect(result.total).toBe(0);
    expect(result.asks).toContain('maxTotalSpendUsd');
  });

  test.each([
    ['Budget $260. Never more than $50 at once.', { total: 260, per: 50 }],
    ['Max $260. At most $50 per transaction.', { total: 260, per: 50 }],
    ['Spend up to $260 in total and $50 each time.', { total: 260, per: 50 }],
    ['Max $260. Always leave $100 untouched.', { total: 260, reserve: 100 }],
    ['Max $260. Reserve $100.', { total: 260, reserve: 100 }],
    ['Max $260. Keep a reserve of 100 USDC.', { total: 260, reserve: 100 }],
    ['Max $260. Keep $100 in reserve. Hold at least $150 liquid.', { total: 260, reserve: 150 }],
    ['Max $260 for 48 hours.', { total: 260, hours: 48 }],
    ['Budget: $1,250.50, valid for 2 days.', { total: 1250.5, hours: 48 }],
    ['Protect my 2 loans with a budget of $300.', { total: 300 }],
    ["Don't spend more than $80.", { total: 80 }],
    ['Budget $260 for an hour.', { total: 260, hours: 1 }],
  ])('%s', async (text, expected) => {
    expect(await read(text)).toMatchObject({ ...expected, asks: [] });
  });

  test.each([
    'Budget $260. My debt is $50000.', 'Budget $260. Actually make it $100.', 'Budget $260. Stop when gas costs $15.', 'Budget $260. I refuse to spend anything.',
    'Budget $260. Ten dollars each at the very most.', 'Budget $260. Not above 50 for a single loan.', 'Budget $260. Use 10% of it per action.',
    'Budget $260. Slippage is usually 3%.', 'Budget $260. Keep at most $100 in reserve.',
  ])('another amount gives a question: %s', async (text) => {
    expect((await read(text)).asks).toEqual(['notIncluded']);
  });

  test('the answer places the amount or puts it aside', async () => {
    expect(await answer('Budget $260. My debt is $50000.', 'notIncluded', 'yes')).toMatchObject({ total: 260, asks: [] });
    expect(await answer('Budget $260. Not above 50 for a single loan.', 'notIncluded', 'at most $50 per action')).toMatchObject({ total: 260, per: 50, asks: [] });
    expect((await answer('Budget $260. My debt is $50000.', 'notIncluded', 'hmm, maybe 12')).asks).toEqual(['notIncluded']);
    expect((await answer('My total debt is $50000. Protect it.', 'maxTotalSpendUsd', '$150'))).toMatchObject({ total: 150, asks: ['notIncluded'] });
  });

  test('times and counts are never read as money', async () => {
    expect(await read('Budget $260. My loan runs 3 days more, in pool 1.')).toMatchObject({ total: 260, hours: 24, asks: ['notIncluded'] });
    expect(await read('Budget $260. Be done after 2 hours.')).toMatchObject({ total: 260, asks: ['notIncluded'] });
  });
});

test('a long hostile text is read quickly', async () => {
  const start = Date.now();
  await read(`${'protect my my the all '.repeat(900)} and you can borrow, ${'and '.repeat(900)} x`);
  await read(`${'never more than 1,'.repeat(1_000)}`);
  expect(Date.now() - start).toBeLessThan(2_000);
});
