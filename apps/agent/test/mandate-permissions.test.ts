import { describe, expect, test } from 'vitest';

import { DemoRuntime } from '../src/demo/runtime.js';
import { ScriptedLlm } from '../src/llm/scripted.js';
import { compileMandate, isDraftConfirmable, type OwnerAnswer } from '../src/mandate/compile.js';
import { LOCAL_TEST_REGISTRY } from '../src/mandate/registry.js';

const { tokens } = LOCAL_TEST_REGISTRY;

async function read(text: string, model: Record<string, unknown> = {}, answers: OwnerAnswer[] = []) {
  const draft = await compileMandate(`Budget $200. ${text}`, new ScriptedLlm([{ structured: model }]), {
    registry: LOCAL_TEST_REGISTRY, nowSec: 1_700_000_000,
  }, answers);
  return {
    draft,
    borrow: draft.mandate.allowBorrow,
    swap: (draft.mandate.allowedActions & 4) !== 0,
    actions: draft.mandate.allowedActions,
    locked: draft.mandate.lockedTokens,
    asks: draft.clarifications.map((entry) => entry.field.replace(/\d+$/, '')),
  };
}

/** What the page sends when the owner answers the open questions. */
function answered(clarifications: { question: string }[], answer: string): OwnerAnswer[] {
  return clarifications.map(({ question }) => ({ question, answer }));
}

describe('a refusal is never read as a permission', () => {
  test.each([
    "You can't borrow.", 'You can’t borrow.', 'You cannot borrow', 'You must not borrow.', 'Borrowing is not allowed.',
    'Don’t borrow more.', 'Do not borrow.', 'You may not borrow', 'Never borrow anything.', 'No borrowing.',
    'You are not allowed to borrow.', "Borrowing isn't ok.",
  ])('borrow: %s', async (text) => {
    expect(await read(text)).toMatchObject({ borrow: false, asks: [] });
  });

  test.each([
    "You can't swap.", 'Swapping is not allowed.', 'Don’t swap.', 'Never borrow or swap.', 'Swaps are not okay.',
  ])('swap: %s', async (text) => {
    expect(await read(text)).toMatchObject({ swap: false, asks: [] });
  });
});

describe('a clear permission still works', () => {
  test.each([
    'You may borrow.', 'You can borrow more if it helps.', 'Borrowing is fine.', 'The agent is allowed to borrow.', 'Feel free to borrow.',
  ])('borrow: %s', async (text) => {
    expect(await read(text)).toMatchObject({ borrow: true, asks: [] });
  });

  test.each(['You can swap.', 'Swapping is okay, but never sell mWETH.', 'You may swap or borrow.'])('swap: %s', async (text) => {
    expect(await read(text)).toMatchObject({ swap: true, asks: [] });
  });
});

describe('a sentence that cannot be read safely gives a question, never a permission', () => {
  test.each([
    'You are not allowed to borrow more than $50.', 'You can borrow up to fifty dollars.', 'You can borrow only if I agree.',
    'You can borrow if I say so.', 'You can borrow. Never borrow.', 'You can borrow, but not much.',
    'There is no reason not to borrow.', 'I doubt that you can borrow.', 'Can you borrow?', 'Borrow.', 'My borrowing is fine.',
    'You can, but not today, borrow.',
  ])('borrow: %s', async (text) => {
    const { borrow, asks, draft } = await read(text);
    expect([borrow, isDraftConfirmable(draft), asks.length > 0]).toEqual([false, false, true]);
  });

  test.each(["Don't hesitate to swap.", 'Swap.', 'You can swap, but never mWETH.', "Don't be afraid to swap."])('swap: %s', async (text) => {
    const { swap, asks, draft } = await read(text);
    expect([swap, isDraftConfirmable(draft), asks.length > 0]).toEqual([false, false, true]);
  });

  test('words about an old loan are not about new borrowing', async () => {
    expect(await read('Protect my borrow positions.')).toMatchObject({ borrow: false, asks: [] });
    expect(await read('The money I borrowed is fine. Protect my borrow positions.')).toMatchObject({ borrow: false, asks: ['notIncluded'] });
  });

  test.each([['yes', true], ['Yes.', true], ['no', false], ['no, never', false]])('the answer "%s" ends the question', async (answer, allowed) => {
    const text = 'You can borrow, but not much.';
    const first = await read(text);
    const [borrow, rest] = [true, false].map((wanted) => first.draft.clarifications.filter((entry) => (entry.field === 'allowBorrow') === wanted));
    expect(await read(text, {}, [...answered(rest ?? [], 'yes'), ...answered(borrow ?? [], answer)])).toMatchObject({ borrow: allowed, asks: [] });
  });

  test('an answer that is neither yes nor no asks again', async () => {
    const first = await read('Borrow.');
    expect(await read('Borrow.', {}, answered(first.draft.clarifications, 'yes, but only $50')))
      .toMatchObject({ borrow: false, asks: ['notIncluded'] });
    const both = await read('You can borrow. Never borrow.');
    expect(await read('You can borrow. Never borrow.', {}, answered(both.draft.clarifications, 'yes, but only $50')))
      .toMatchObject({ borrow: false, asks: ['allowBorrow'] });
  });
});

describe('the model can only make a draft stricter, and a difference gives a question', () => {
  test('borrow and swap', async () => {
    expect(await read('You can borrow and you can swap.', { allowBorrow: false, swapAllowed: false }))
      .toMatchObject({ borrow: false, swap: false, asks: ['swapAllowed', 'allowBorrow'] });
    expect(await read('Protect my loans.', { allowBorrow: true })).toMatchObject({ borrow: false, asks: ['allowBorrow'] });
    expect(await read('You can swap.', { allowedActions: ['REPAY'] })).toMatchObject({ swap: false, asks: ['swapAllowed'] });
  });

  test('locks and actions', async () => {
    expect(await read('Protect my loans.', { lockedTokenSymbols: ['mWSTETH'], allowedActions: ['REPAY'] }))
      .toMatchObject({ locked: [tokens.mWSTETH], actions: 1, asks: [] });
    expect(await read('Only supply.', { allowedActions: ['REPAY'] })).toMatchObject({ actions: 2, asks: ['allowedActions'] });
  });
});

describe('locks and "only"', () => {
  test.each([
    'Do not touch my ETH.', 'Don’t touch my ETH.', "You can't sell my ETH.", 'You cannot touch my ETH.', 'Never touch my ETH.',
    'You are not allowed to sell my ETH.', 'My ETH must not be sold.', 'Selling my ETH is not allowed.', 'Do not touch, sell or trade my ETH.',
  ])('locks ETH: %s', async (text) => {
    expect((await read(text)).locked).toEqual([tokens.mWETH]);
  });

  test('a spending limit does not lock the coin', async () => {
    expect((await read('Do not spend more than 200 USDC.')).locked).toEqual([]);
  });

  test.each(['Repay only.', 'Only repay debt.', 'You are only allowed to repay.'])('%s', async (text) => {
    expect((await read(text)).actions).toBe(1);
  });

  test('the answer about locked assets ends that question and locks only what was named', async () => {
    const text = 'Keep my long-term coins safe.';
    const first = await read(text);
    expect(first.asks).toEqual(['lockedTokens']);
    expect(await read(text, {}, answered(first.draft.clarifications, 'mWSTETH'))).toMatchObject({ locked: [tokens.mWSTETH], asks: [] });
  });
});

describe('the fixed answer of the public demo invents no amount', () => {
  const compile = (text: string, answers: OwnerAnswer[] = []) => new DemoRuntime().compile(text, answers);

  test.each([
    ["Protect my loans. Max $260. Don't touch my ETH. Keep $100 in reserve.", 260n],
    ['Protect both positions, spend at most $150, and keep $100 in reserve.', 150n],
    ['Budget $200.', 200n],
  ])('%s', async (text, dollars) => {
    const draft = await compile(text);
    expect(draft.clarifications).toEqual([]);
    expect(isDraftConfirmable(draft)).toBe(true);
    expect(draft.mandate.maxTotalSpendUsd).toBe(dollars * 100_000_000n);
    expect(draft.mandate.maxPerActionUsd).toBe(dollars * 100_000_000n);
  });

  test.each(['Protect my loans.', 'Spend $50 but also up to $500.'])('asks for "%s", and the answer ends the question', async (text) => {
    const first = await compile(text);
    expect(first.clarifications.map((entry) => entry.field)).toEqual(['maxTotalSpendUsd']);
    expect(first.mandate.minLiquidReserveUsd).toBe(0n);
    for (const answer of ['$150', '150', '150 dollars', 'at most $150.']) {
      const second = await compile(text, answered(first.clarifications, answer));
      expect(second.clarifications, answer).toEqual([]);
      expect(second.mandate.maxTotalSpendUsd, answer).toBe(15_000_000_000n);
    }
    expect((await compile(text, answered(first.clarifications, 'as you like'))).clarifications).toHaveLength(1);
  });
});
