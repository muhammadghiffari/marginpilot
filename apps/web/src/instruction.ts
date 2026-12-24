import type { MandateDraft } from '@marginpilot/core';

export interface Answer { question: string; answer: string }

/** The owner's words, the draft made from them, and the answers to its questions. */
export interface Instruction {
  text: string;
  /** Goes up with every edit, so a draft that was asked for before the edit can be dropped. */
  revision: number;
  draft: MandateDraft | null;
  /** Answers of earlier rounds. */
  answers: Answer[];
  /** What is typed now, by field of the open questions. */
  inputs: Record<string, string>;
}

export type InstructionAction =
  | { type: 'edit'; text: string }
  | { type: 'answer'; field: string; value: string }
  | { type: 'drafted'; revision: number; answers: Answer[]; draft: MandateDraft };

export function startInstruction(text: string, revision = 0): Instruction {
  return { text, revision, draft: null, answers: [], inputs: {} };
}

export function instructionReducer(state: Instruction, action: InstructionAction): Instruction {
  switch (action.type) {
    case 'edit': // Answers and draft belong to the old words.
      return startInstruction(action.text, state.revision + 1);
    case 'answer':
      return { ...state, inputs: { ...state.inputs, [action.field]: action.value } };
    case 'drafted':
      return action.revision === state.revision ? { ...state, draft: action.draft, answers: action.answers, inputs: {} } : state;
  }
}

/** Earlier answers plus the ones typed now; a question that was asked again keeps only the new answer. */
export function answersToSend({ draft, answers, inputs }: Instruction): Answer[] {
  const now = (draft?.clarifications ?? [])
    .map(({ field, question }) => ({ question, answer: (inputs[field] ?? '').trim() }))
    .filter(({ answer }) => answer !== '');
  return [...answers.filter((old) => !now.some(({ question }) => question === old.question)), ...now];
}
