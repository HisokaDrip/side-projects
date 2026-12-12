import type { AnswerKind, Mode } from './types';

export interface ParsedAnswer {
  kind: AnswerKind;
  body: string;
  pending: boolean;
}

const LABELED = /^[\s*]*(INTERRUPT|WAIT)[\s*]*[:\-–—][\s*]*/i;
const LABEL_WORDS = ['INTERRUPT', 'WAIT'];

function couldBecomeLabel(text: string): boolean {
  const head = text.replace(/^[\s*]+/, '').toUpperCase();
  if (head.length === 0) return true;
  return LABEL_WORDS.some(
    (word) => word.startsWith(head) || (head.startsWith(word) && /^[\s*]*$/.test(head.slice(word.length)))
  );
}

export function parseAnswer(text: string, mode: Mode, final = false): ParsedAnswer {
  const trimmed = text.trimStart();
  if (mode !== 'debate') return { kind: 'answer', body: trimmed, pending: false };

  const match = LABELED.exec(trimmed);
  if (match) {
    const kind: AnswerKind = match[1]!.toUpperCase() === 'INTERRUPT' ? 'interrupt' : 'wait';
    return { kind, body: trimmed.slice(match[0].length), pending: false };
  }
  if (!final && couldBecomeLabel(trimmed)) return { kind: 'answer', body: '', pending: true };
  return { kind: 'answer', body: trimmed, pending: false };
}
