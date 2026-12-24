import { describe, expect, test } from 'vitest';

import { ScriptedLlm } from '../src/llm/scripted.js';
import { compileMandate, isDraftConfirmable, type OwnerAnswer } from '../src/mandate/compile.js';
import { LOCAL_TEST_REGISTRY } from '../src/mandate/registry.js';

const compile = (text: string, answers: OwnerAnswer[] = []) => compileMandate(text, new ScriptedLlm([{ structured: {} }]), { registry: LOCAL_TEST_REGISTRY, nowSec: 1_700_000_000 }, answers);
const one = (asked: string | undefined, answer: string): OwnerAnswer => ({ question: asked ?? '', answer });
const question = (clause: string) => `This is not included: "${clause}". Continue without it? Answer yes, or write it in another way:`;

/** Text, and the words that the question must quote. */
const NOT_UNDERSTOOD: [string, string][] = [
  // Repay and collateral
  ...['Do not pay back my loans.', "Don't pay off my loan.", 'Never pay down the debt.', 'Pay back nothing.', 'Only pay back.',
    'Only pay back, never put in more.', 'Do not top up.', 'No top-ups.', "Don't add funds.", 'Do not add margin.',
    // Amounts without a number, and a total next to a loan
    'Make it half that.', 'Halve it.', 'Cancel that.', 'Less would be better.', 'Half of that per action.', 'At most a tenth per action.',
    'No more than a quarter each time.', 'Keep half in reserve.', 'Keep some cash back.',
    // Times
    'Valid for two hours.', 'Valid for 90 seconds.', 'Stop tonight.', 'Valid until noon today.', 'Valid for half an hour.',
    // Assets that are not named
    'Do not move my savings.', 'Do not move anything.', 'Leave my stack alone.', 'Only use stablecoins.',
    // Limits that the mandate does not have
    'Only pool 1.', 'Only on Mondays.', 'Do not protect pool 1.', 'Only after I confirm.', 'Ask me before each action.',
    // My own: words from no list at all
    'Jangan sentuh pool dua.', 'Be gentle.', 'Protect my ETH loan.', '🙅', 'My sister decides.', 'Except on holidays.', 'Is that fine?',
  ].map((text): [string, string] => [`Budget $500. ${text}`, text.toLowerCase().replace(/[.?]$/, '')]),
  ['Budget $500. Repay my loans, but not pool 1.', 'not pool 1'],
  ['Budget $500. Repay my loans, but never ETH.', 'never eth'],
  ['Budget $500. Valid for 5 days. Actually two days.', 'actually two days'],
  ['Budget $500 for 30 days. No, two weeks.', 'no, two weeks'],
  ['Protect my debt, $50000 in total.', '$50000 in total'],
  ['Protect my loans, total $50000.', 'total $50000'],
  ['Repay my loans, $50000 total.', '$50000 total'],
  ['Protect my debt, a total of $50000.', 'a total of $50000'],
];

describe('every clause that is not understood gives a question that quotes it', () => {
  test.each(NOT_UNDERSTOOD)('%s', async (text, clause) => {
    const draft = await compile(text);
    const quoted = draft.clarifications.filter((entry) => entry.field.startsWith('notIncluded')).map((entry) => entry.question.toLowerCase().replace(/^.*?"(?:but )?/, ''));
    expect(quoted.some((rest) => rest.startsWith(`${clause}"`)), JSON.stringify(draft.clarifications)).toBe(true);
    expect(isDraftConfirmable(draft)).toBe(false);
    expect(draft.mandate.maxTotalSpendUsd).toBeLessThanOrEqual(50_000_000_000n);
  });

  test('each clause has its own question, and all must be answered', async () => {
    const text = 'Budget $500. Only pool 1. Only on Mondays.';
    const first = await compile(text);
    expect(first.clarifications).toEqual([
      { field: 'notIncluded1', question: question('only pool 1') }, { field: 'notIncluded2', question: question('only on mondays') },
    ]);
    expect((await compile(text, [one(question('only pool 1'), 'yes')])).clarifications).toEqual([{ field: 'notIncluded1', question: question('only on mondays') }]);
    const done = await compile(text, [one(question('only pool 1'), 'yes'), one(question('only on mondays'), 'Yes.')]);
    expect(isDraftConfirmable(done)).toBe(true);
  });

  test('an answer in other words is used; one that is not understood, or says nothing, asks again', async () => {
    const text = 'Budget $500. At most a tenth per action.';
    const reply = (answer: string) => compile(text, [one(question('at most a tenth per action'), answer)]);
    const done = await reply('at most $50 per action');
    expect(done.clarifications).toEqual([]);
    expect(done.mandate.maxPerActionUsd).toBe(5_000_000_000n);
    for (const answer of ['no', 'hmm', 'thanks', 'yes, but only on Mondays', 'at most $50 per action, only on Mondays', '']) {
      expect((await reply(answer)).clarifications.map((entry) => entry.field), answer).toEqual(['notIncluded1']);
    }
  });

  test('"continue without it" for a refusal does not turn into a permission by itself', async () => {
    const text = 'Budget $500. You can borrow. No.';
    const draft = await compile(text, [one(question('no'), 'yes')]);
    expect(draft.clarifications.map((entry) => entry.field)).toEqual(['allowBorrow']);
    expect(draft.mandate.allowBorrow).toBe(false);
  });

  test('extra words in an answer to another question are not lost', async () => {
    const budget = (await compile('Protect my loans.')).clarifications[0]?.question;
    for (const answer of ['$150. Only pool 1.', 'at most $150 for 2 hours', 'at most $150, at most $50 per action']) {
      expect((await compile('Protect my loans.', [one(budget, answer)])).clarifications.map((entry) => entry.field), answer).toEqual(['maxTotalSpendUsd']);
    }
    const lock = (await compile('Budget $500. Keep my coins safe.')).clarifications[0]?.question;
    expect((await compile('Budget $500. Keep my coins safe.', [one(lock, 'mWETH, only on Mondays')])).clarifications.map((entry) => entry.field)).toEqual(['lockedTokens']);
  });

  test('a long text can be answered although the questions repeat it', async () => {
    const text = `Budget $500. ${Array.from({ length: 90 }, (_, index) => `Remember my wish number ${index}.`).join(' ')}`;
    const first = await compile(text);
    const done = await compile(text, first.clarifications.map((entry) => one(entry.question, 'yes')));
    expect(done.clarifications).toEqual([]);
  });
});
