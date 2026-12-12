export interface TranscriptResult {
  transcript: string;
  isFinal: boolean;
  speechFinal: boolean;
  fromFinalize: boolean;
}

export class UtteranceAssembler {
  private finals: string[] = [];
  private interim = '';

  push(result: TranscriptResult): string | null {
    const text = result.transcript.trim();
    if (!result.isFinal) {
      this.interim = text;
      return null;
    }
    if (text) this.finals.push(text);
    this.interim = '';
    return result.speechFinal || result.fromFinalize ? this.flush() : null;
  }

  utteranceEnd(): string | null {
    return this.finals.length > 0 ? this.flush() : null;
  }

  flush(): string | null {
    const text = this.display;
    this.reset();
    return text.length > 0 ? text : null;
  }

  reset(): void {
    this.finals = [];
    this.interim = '';
  }

  get display(): string {
    return [...this.finals, this.interim].filter((part) => part.length > 0).join(' ');
  }

  get hasInterim(): boolean {
    return this.interim.length > 0;
  }

  get hasFinals(): boolean {
    return this.finals.length > 0;
  }
}

const FILLER_WORDS = new Set([
  'ok', 'okay', 'k', 'yeah', 'yes', 'yep', 'yup', 'no', 'nope', 'thanks', 'thank', 'you', 'mm', 'mhm', 'mmhmm',
  'hmm', 'hm', 'uh', 'um', 'uhhuh', 'ah', 'oh', 'huh', 'right', 'sure', 'got', 'it', 'i', 'see', 'cool', 'great',
  'nice', 'alright', 'all', 'good', 'perfect', 'awesome', 'so', 'well', 'and', 'but', 'like', 'hello', 'hi', 'hey',
  'interesting', 'makes', 'sense', 'exactly', 'correct', 'indeed', 'totally', 'absolutely', 'wow', 'fine', 'bye'
]);

export function isFiller(text: string): boolean {
  const words = text
    .toLowerCase()
    .replace(/[-']/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 0);
  return words.length === 0 || words.every((word) => FILLER_WORDS.has(word));
}
