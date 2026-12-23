// Data model + persistence (everything lives in this device's localStorage).

export interface Sentence {
  fi: string;
  tr: string;
}

export interface GlossEntry {
  lemma: string;
  tr: string;
  note: string;
  name?: boolean;
}

export interface Question {
  q: string;
  tr: string;
  options: string[];
  answer: number;
}

export type Feedback = "easy" | "right" | "hard";

export interface Chapter {
  id: string;
  title: string;
  titleTr: string;
  paragraphs: Sentence[][];
  /** keyed by lowercased word form exactly as it appears in the text */
  glossary: Record<string, GlossEntry>;
  /** the story is ready but its word glossary is still being written */
  glossaryPending?: boolean;
  /** level the chapter was written for */
  level: number;
  /** lemmas the reader looked up */
  lookedUp: string[];
  /** "p.s" ids of sentences whose translation was revealed */
  peeked: string[];
  /** "p.s" ids of sentences practised by speaking along */
  shadowed?: string[];
  finished: boolean;
  feedback?: Feedback;
  levelDelta?: number;
  /** comprehension questions in the style of the YKI reading test */
  questions?: Question[];
  /** index of the option the reader picked for each question */
  answers?: number[];
  /** one-line summary of what happened (kept as a log so later chapters don't repeat it) */
  recap?: string;
  /** the moment of this chapter to illustrate (written by the story model) */
  scene?: string;
  /** an illustration is stored for this chapter (see images.ts) */
  hasImage?: boolean;
}

export interface SeriesPlan {
  /** what is really going on (the answer to the story's central question) */
  truth: string;
  ending: string;
  /** one planned event per chapter */
  beats: string[];
  /** index of the chapter that beats[0] belongs to */
  start: number;
}

/** Number of chapters the current arc runs to, or 0 when the series has no plan. */
export function arcLength(s: Series): number {
  return s.plan ? s.plan.start + s.plan.beats.length : 0;
}

export interface Series {
  id: string;
  title: string;
  premise: string;
  genre: string;
  /** running summary used to keep continuity between chapters */
  storySoFar: string;
  /** id of the series whose world and characters this one continues */
  basedOn?: string;
  /** hidden plot plan for the current story arc — never shown to the reader (spoilers) */
  plan?: SeriesPlan;
  /** fixed art style + character looks, so every illustration of the series matches */
  artBible?: string;
  chapters: Chapter[];
  createdAt: number;
  sample?: boolean;
}

export interface WordStat {
  tr: string;
  seen: number;
  lookups: number;
  /** consecutive chapters read without looking the word up */
  streak: number;
  known: boolean;
  lastSeen: number;
}

export type Provider = "openrouter" | "anthropic";

export interface Settings {
  onboarded: boolean;
  provider: Provider;
  /** OpenRouter key + model */
  orKey: string;
  orModel: string;
  /** OpenRouter model that writes each chapter's word glossary (a cheap one does this well) */
  orGlossModel: string;
  /** Anthropic key + model */
  apiKey: string;
  model: string;
  /** language translations are shown in */
  lang: string;
  /** 0.5 (absolute beginner) … 6 (C2); 1 = A1, 2 = A2, 3 = B1 … */
  level: number;
  interests: string;
  /** preparing for the YKI intermediate test: everyday themes, real-life text types, comprehension questions */
  yki: boolean;
  fontSize: number;
  /** listening: seconds of silence after each sentence; 0 = wait for the reader to tap next */
  listenGap: number;
  listenRate: number;
  /** the explanation of shadowing has been shown on this device */
  shadowIntro?: boolean;
  /** agreed on this device to the browser's speech service checking spoken words */
  speechCheck?: boolean;
  /** which generation of default models this install has been moved to */
  modelDefaults?: number;
  /** illustrate each new chapter (needs an OpenRouter key) */
  illustrations: boolean;
  imageModel: string;
  /** chapters are read by an AI voice instead of the device's (needs an OpenRouter key) */
  expressive?: boolean;
  /** ElevenLabs voice id; empty = the default one */
  voiceId?: string;
}

export interface State {
  settings: Settings;
  series: Series[];
  words: Record<string, WordStat>;
  /** account mode only: what still has to be sent to, or fetched from, the server */
  sync?: SyncState;
}

export interface SyncState {
  /** server time of the last successful pull */
  lastSync: number;
  dirtyProfile: boolean;
  /** ids of chapters whose reading progress changed on this device */
  dirtyChapters: string[];
}

export const LOCAL_KEY = "taskututtor.v1";
let KEY = LOCAL_KEY;

/** Switches which stored library load() and save() use (the device's own, or a signed-in account's cache). */
export function useStorage(key: string): void {
  KEY = key;
}

/** Suggestions only — any OpenRouter model id can be typed in. */
export const OR_MODELS = [
  { id: "openai/gpt-6.1-terra", label: "GPT-6.1 Terra — best stories for the price (default)" },
  { id: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash — open weights, a third of the price" },
  { id: "openai/gpt-6-luna", label: "GPT-6 Luna — cheapest, simpler plots" },
  { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5" },
  { id: "anthropic/claude-opus-5.5", label: "Claude Opus 5.5 — priciest" },
];

/** Default model for word glossaries: see docs/model-evaluation.md. */
export const GLOSSARY_MODEL = "openai/gpt-6-luna";

/** OpenRouter image models (suggestions only). */
export const IMAGE_MODELS = [
  { id: "microsoft/mai-image-2.7-flash", label: "MAI Image 2.7 Flash — good and cheap (default)" },
  { id: "google/gemini-nano-banana-2.1", label: "Gemini Nano Banana 2.1 — best, about 5× the price" },
  { id: "google/gemini-3.1-flash-lite-image", label: "Gemini 3.1 Flash Lite Image" },
  { id: "black-forest-labs/flux-3-image-klein", label: "Flux 3 Klein — cheapest" },
];

export function activeKey(s: Settings): string {
  return s.provider === "openrouter" ? s.orKey : s.apiKey;
}

export const MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5 — best stories" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5 — faster, cheaper" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5 — fastest, cheapest" },
];

function defaults(): State {
  return {
    settings: {
      onboarded: false,
      provider: "openrouter",
      orKey: "",
      orModel: OR_MODELS[0].id,
      orGlossModel: GLOSSARY_MODEL,
      apiKey: "",
      model: MODELS[0].id,
      lang: "English",
      level: 1,
      interests: "",
      yki: true,
      fontSize: 20,
      listenGap: 0,
      listenRate: 0.85,
      illustrations: false,
      imageModel: IMAGE_MODELS[0].id,
      modelDefaults: 2,
    },
    series: [],
    words: {},
  };
}

export function load(): State {
  const base = defaults();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw) as Partial<State>;
    // Saved before providers existed: keep using the Anthropic key that was entered.
    const legacy: Partial<Settings> = saved.settings && !saved.settings.provider && saved.settings.apiKey ? { provider: "anthropic" } : {};
    // Installs still on an earlier default model move to the current one (see docs/model-evaluation.md);
    // a model the reader picked themselves is left alone.
    const st = (saved.settings ?? {}) as Partial<Settings>;
    if (st.orModel === "anthropic/claude-sonnet-5.5" && !st.modelDefaults) st.orModel = base.settings.orModel;
    if (st.imageModel === "google/gemini-nano-banana-2.1" && !st.modelDefaults) st.imageModel = base.settings.imageModel;
    st.modelDefaults = 2;
    return {
      settings: { ...base.settings, ...saved.settings, ...legacy },
      series: saved.series ?? [],
      words: saved.words ?? {},
      sync: saved.sync,
    };
  } catch {
    return base;
  }
}

export function save(state: State): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function uid(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/** Split a sentence into word and non-word tokens. Words keep inner - ' : (EU:n, maanantai-ilta). */
const WORD = /[\p{L}\p{N}]+(?:[-'’:][\p{L}\p{N}]+)*/gu;

export function tokenize(text: string): { text: string; word: boolean }[] {
  const out: { text: string; word: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(WORD)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ text: text.slice(last, i), word: false });
    out.push({ text: m[0], word: true });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), word: false });
  return out;
}

export function formKey(word: string): string {
  return word.toLowerCase().replace(/’/g, "'");
}

/** Distinct, non-name lemmas of a chapter (words missing from the glossary are skipped). */
export function chapterLemmas(ch: Chapter): Map<string, string> {
  const lemmas = new Map<string, string>();
  for (const p of ch.paragraphs)
    for (const s of p)
      for (const t of tokenize(s.fi)) {
        if (!t.word) continue;
        const g = ch.glossary[formKey(t.text)];
        if (g && !g.name && !/^\d/.test(g.lemma)) lemmas.set(g.lemma.toLowerCase(), g.tr);
      }
  return lemmas;
}

/** Names of the people and places in a series (from its glossaries), most frequent first. */
export function seriesNames(s: Series): string[] {
  const count = new Map<string, number>();
  for (const ch of s.chapters)
    for (const g of Object.values(ch.glossary)) if (g.name) count.set(g.lemma, (count.get(g.lemma) ?? 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);
}
