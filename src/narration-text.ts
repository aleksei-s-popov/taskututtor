// The text side of the expressive voice: which sentences are recorded together, which acting cues
// they get, and where each word of the chapter sits in the finished recording.

import { tokenize, type Chapter } from "./store";

/**
 * Acting cues the voice understands (written into its script in square brackets). A fixed list, so
 * a chapter can never make the voice do something odd.
 */
export const CUES = [
  "whispering",
  "shouting",
  "laughing",
  "sigh",
  "excited",
  "happy",
  "warm",
  "sad",
  "angry",
  "annoyed",
  "nervous",
  "scared",
  "surprised",
  "curious",
  "tense",
  "tired",
  "playful",
  "serious",
];

/** One recording: a few neighbouring paragraphs, so listening can start before all of it is made. */
export interface Part {
  /** "paragraph.sentence" ids */
  sids: string[];
  sentences: string[];
  /** index in `sentences` of each sentence that opens a paragraph */
  breaks: number[];
}

/** About a minute of speech. */
const PART_CHARS = 900;

/** Cuts a chapter into recordings, at paragraph ends. */
export function parts(ch: Chapter): Part[] {
  const out: Part[] = [];
  let chars = Infinity;
  ch.paragraphs.forEach((p, pi) => {
    if (!p.length) return;
    const size = p.reduce((n, s) => n + s.fi.length + 1, 0);
    if (chars + size > PART_CHARS) {
      out.push({ sids: [], sentences: [], breaks: [] });
      chars = 0;
    }
    chars += size;
    const part = out[out.length - 1];
    part.breaks.push(part.sentences.length);
    p.forEach((s, si) => {
      part.sids.push(`${pi}.${si}`);
      part.sentences.push(s.fi);
    });
  });
  return out;
}

/** What the voice is asked to read. `cues` holds one cue, or "", for each sentence of the part. */
export function script(part: Part, cues: string[]): string {
  return part.sentences
    .map((s, i) => {
      const gap = i === 0 ? "" : part.breaks.includes(i) ? "\n\n" : " ";
      // Square brackets in the story itself would be taken for cues.
      const text = s.replace(/\[/g, "(").replace(/\]/g, ")");
      return `${gap}${cues[i] ? `[${cues[i]}] ` : ""}${text}`;
    })
    .join("");
}

export const CUES_SCHEMA = {
  type: "object",
  properties: {
    cues: {
      type: "array",
      items: {
        type: "object",
        properties: { sentence: { type: "integer" }, cue: { type: "string", enum: CUES } },
        required: ["sentence", "cue"],
        additionalProperties: false,
      },
    },
  },
  required: ["cues"],
  additionalProperties: false,
} as const;

export function cuesPrompt(ch: Chapter): string {
  const lines = ch.paragraphs.flat().map((s, i) => `${i + 1}. ${s.fi}`);
  return `You direct the narrator of a Finnish story for language learners. Decide which sentences need an acting cue.

- Give a cue only where the feeling is clear from the story: a line of dialogue, a shock, a secret. Most sentences need none: leave them out.
- At most one sentence in three. Never the same cue on neighbouring sentences unless the scene demands it.
- Notices, adverts, e-mails and other matter-of-fact texts are read plainly.
- Allowed cues: ${CUES.join(", ")}.

Answer with the sentence numbers and their cues.

${lines.join("\n")}`;
}

/** One cue, or "", for each sentence of the chapter, in reading order. */
export function parseCues(text: string, sentences: number): string[] {
  const out = new Array<string>(sentences).fill("");
  const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as { cues?: unknown };
  if (!Array.isArray(json.cues)) throw new Error("No cues in the answer.");
  for (const c of json.cues as { sentence?: unknown; cue?: unknown }[]) {
    const i = Number(c?.sentence) - 1;
    if (i in out && CUES.includes(String(c.cue))) out[i] = String(c.cue);
  }
  return out;
}

/** A word as the voice service times it, in seconds. */
export interface TimedWord {
  text: string;
  start: number;
  end: number;
}

export type Span = [start: number, end: number];

const letters = (s: string) => s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * When each word of each sentence is spoken. The service splits words at spaces and may list the
 * cues too, so the two sides are lined up letter by letter. Words it left out get the time between
 * their neighbours.
 */
export function wordTimes(sentences: string[], timed: TimedWord[]): Span[][] {
  // Every spoken letter with its own moment.
  const heard: { c: string; start: number; end: number }[] = [];
  let cue = false;
  for (const w of timed) {
    let spoken = "";
    for (const c of w.text) {
      if (c === "[") cue = true;
      if (!cue) spoken += c;
      if (c === "]") cue = false;
    }
    const chars = [...letters(spoken)];
    const step = (w.end - w.start) / (chars.length || 1);
    chars.forEach((c, i) => heard.push({ c, start: w.start + i * step, end: w.start + (i + 1) * step }));
  }
  if (!heard.length) throw new Error("The voice came back without word timings.");

  let at = 0;
  const spans: (Span | null)[][] = sentences.map((s) =>
    tokenize(s)
      .filter((t) => t.word)
      .map((t) => {
        const want = letters(t.text);
        const found = find(heard, want, at);
        if (found < 0) return null;
        at = found + [...want].length;
        return [heard[found].start, heard[at - 1].end];
      }),
  );

  // Fill the gaps evenly.
  const flat = spans.flat();
  const total = heard[heard.length - 1].end;
  for (let i = 0; i < flat.length; i++) {
    if (flat[i]) continue;
    let j = i;
    while (j < flat.length && !flat[j]) j++;
    const from = i ? flat[i - 1]![1] : 0;
    const to = j < flat.length ? flat[j]![0] : total;
    for (let k = i; k < j; k++) flat[k] = [from + ((to - from) * (k - i)) / (j - i), from + ((to - from) * (k - i + 1)) / (j - i)];
    i = j;
  }
  let n = 0;
  return spans.map((s) => s.map(() => flat[n++]!));
}

/** Where `want` is heard next. Only looks a little ahead: further on it would be another mention. */
function find(heard: { c: string }[], want: string, from: number): number {
  const chars = [...want];
  for (let i = from; i <= Math.min(from + 40, heard.length - chars.length); i++) {
    if (chars.every((c, k) => heard[i + k].c === c)) return i;
  }
  return -1;
}

/**
 * The stretch of the recording to play for the words `first` to `last` (counted through the whole
 * part): the words themselves plus some of the silence around them, but never a neighbouring word.
 */
export function stretch(flat: Span[], first: number, last: number, total: number): Span {
  const before = first ? flat[first - 1][1] : 0;
  const after = last + 1 < flat.length ? flat[last + 1][0] : total;
  return [Math.max(before, flat[first][0] - 0.12, 0), Math.max(flat[last][1], Math.min(after, flat[last][1] + 0.4))];
}
