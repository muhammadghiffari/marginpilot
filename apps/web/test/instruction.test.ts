import type { MandateDraft } from '@marginpilot/core';
import { describe, expect, test } from 'vitest';

import { answersToSend, instructionReducer, startInstruction, type Instruction } from '../src/instruction.js';

const draft = (...questions: string[]) =>
  ({ clarifications: questions.map((question, index) => ({ field: `f${index}`, question })) }) as unknown as MandateDraft;

/** A round: the server asks, the owner types an answer, and the page sends it. */
function round(state: Instruction, question: string, answer: string): Instruction {
  const asked = instructionReducer(state, { type: 'drafted', revision: state.revision, answers: answersToSend(state), draft: draft(question) });
  return instructionReducer(asked, { type: 'answer', field: 'f0', value: answer });
}

describe('the instruction and its answers', () => {
  const start = startInstruction('Protect my loans.');

  test('answers of earlier rounds stay while the text is unchanged, and never enter the text', () => {
    const second = round(round(start, 'Total?', '$500'), 'Borrow?', ' yes ');
    expect(answersToSend(second)).toEqual([{ question: 'Total?', answer: '$500' }, { question: 'Borrow?', answer: 'yes' }]);
    expect(second.text).toBe('Protect my loans.');
  });

  test('a question that is asked again keeps only the new answer', () => {
    expect(answersToSend(round(round(start, 'Total?', 'much'), 'Total?', '$500'))).toEqual([{ question: 'Total?', answer: '$500' }]);
  });

  test.each(['Protect my loans. Do not borrow.', 'Protect my loans.'])('an edit clears every answer and the draft: %s', (text) => {
    const edited = instructionReducer(round(round(start, 'Total?', '$500'), 'Borrow?', 'yes'), { type: 'edit', text });
    expect(edited).toMatchObject({ text, draft: null, answers: [], inputs: {} });
  });

  test('a draft that arrives after an edit is dropped, also when the old text is back', () => {
    const there = instructionReducer(start, { type: 'edit', text: 'Budget $5.' });
    const back = instructionReducer(there, { type: 'edit', text: start.text });
    for (const state of [there, back]) {
      expect(instructionReducer(state, { type: 'drafted', revision: start.revision, answers: [], draft: draft() })).toBe(state);
    }
  });
});
