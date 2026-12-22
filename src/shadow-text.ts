// The text side of shadowing practice: cutting sentences into phrases short enough to repeat,
// and comparing what a speech recogniser understood with what should have been said.

import { tokenize } from "./store";

/** Longest phrase, in words, that is comfortable to repeat in one go. */
const MAX_WORDS = 8;
const MIN_WORDS = 3;

const countWords = (text: string) => tokenize(text).filter((t) => t.word).length;

/** A pause the writer already marked: punctuation, a closing quote perhaps, then a space. */
const PAUSE = /[.,;:!?…–—][”"’»]?\s+/gu;
/** Otherwise a phrase can start at a connecting word. */
const CONNECTOR = /\s+(?=(?:ja|mutta|tai|että|koska|kun|jos|joka|jonka|jossa|jotka|vaan|sekä|eikä|niin|kuin)\s)/giu;

/** Splits a long sentence at its natural pauses. Joined together, the phrases are the sentence again. */
export function phrases(text: string): string[] {
  if (countWords(text) <= MAX_WORDS) return [text];
  for (const pattern of [PAUSE, CONNECTOR]) {
    let best = -1;
    let bestGap = Infinity;
    for (const m of text.matchAll(pattern)) {
      const at = m.index + m[0].length;
      const left = countWords(text.slice(0, at));
      const right = countWords(text.slice(at));
      if (left < MIN_WORDS || right < MIN_WORDS) continue;
      const gap = Math.abs(left - right);
      if (gap < bestGap) [best, bestGap] = [at, gap];
    }
    if (best > 0) return [...phrases(text.slice(0, best)), ...phrases(text.slice(best))];
  }
  return [text];
}

/**
 * ok: understood as written. length: right sounds, but a long sound came out short or the other way
 * round (tuli / tuuli), which changes the meaning in Finnish. close: similar. missed: not heard.
 */
export type WordStatus = "ok" | "length" | "close" | "missed";

export interface WordCheck {
  word: string;
  heard: string;
  status: WordStatus;
}

const letters = (s: string) => s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const shorten = (s: string) => s.replace(/(.)\1+/gu, "$1");
const hasDigit = (s: string) => /\p{N}/u.test(s);
/** Recognisers write numbers as digits, so "kolme" comes back as "3". */
const NUMBER = /^(nolla|yksi|yhd|yht|yhte|kaksi|kahd|kaht|kahte|kolm|nelj|viisi|viid|viit|kuusi|kuud|kuut|seitsem|kahdeks|yhdeks|kymmen|sata|sada|tuhat|tuhan)/;

function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}

function sameNumber(expected: string, heard: string): boolean {
  return hasDigit(heard) !== hasDigit(expected) && NUMBER.test(hasDigit(heard) ? expected : heard);
}

function judge(expected: string, heard: string): WordStatus {
  if (expected === heard || sameNumber(expected, heard)) return "ok";
  if (heard && shorten(expected) === shorten(heard)) return "length";
  return similarity(expected, heard) >= 0.6 ? "close" : "missed";
}

/** Lines up the recognised words with the expected ones, allowing for joined and split compounds. */
function align(expected: string[], heard: string[]): { cost: number; checks: WordCheck[] } {
  const exp = expected.map(letters);
  const got = heard.map(letters);
  type Cell = { cost: number; checks: WordCheck[] };
  const grid: Cell[][] = [];
  for (let i = 0; i <= exp.length; i++) {
    grid[i] = [];
    for (let j = 0; j <= got.length; j++) {
      if (!i && !j) {
        grid[0][0] = { cost: 0, checks: [] };
        continue;
      }
      let best: Cell | null = null;
      const consider = (from: Cell, cost: number, ...add: WordCheck[]) => {
        if (!best || from.cost + cost < best.cost) best = { cost: from.cost + cost, checks: [...from.checks, ...add] };
      };
      const match = (a: string, b: string) => (sameNumber(a, b) ? 0 : 1 - similarity(a, b));
      if (i && j) {
        const [a, b] = [exp[i - 1], got[j - 1]];
        consider(grid[i - 1][j - 1], match(a, b), { word: expected[i - 1], heard: heard[j - 1], status: judge(a, b) });
      }
      if (i && j > 1) {
        const b = got[j - 2] + got[j - 1];
        consider(grid[i - 1][j - 2], match(exp[i - 1], b), { word: expected[i - 1], heard: `${heard[j - 2]} ${heard[j - 1]}`, status: judge(exp[i - 1], b) });
      }
      if (i > 1 && j) {
        const a = exp[i - 2] + exp[i - 1];
        const status = judge(a, got[j - 1]);
        if (status !== "missed")
          consider(grid[i - 2][j - 1], match(a, got[j - 1]), { word: expected[i - 2], heard: heard[j - 1], status }, { word: expected[i - 1], heard: heard[j - 1], status });
      }
      if (i) consider(grid[i - 1][j], 1, { word: expected[i - 1], heard: "", status: "missed" });
      if (j) consider(grid[i][j - 1], 0.3);
      grid[i][j] = best!;
    }
  }
  return grid[exp.length][got.length];
}

/** Checks each word of `text` against the recogniser's guesses, using whichever guess fits best. */
export function checkSpeech(text: string, guesses: string[]): WordCheck[] {
  const expected = tokenize(text).filter((t) => t.word).map((t) => t.text);
  let best: { cost: number; checks: WordCheck[] } | null = null;
  for (const g of guesses.length ? guesses : [""]) {
    const result = align(expected, g.split(/\s+/).filter((w) => letters(w)));
    if (!best || result.cost < best.cost) best = result;
  }
  return best!.checks;
}
