// The expressive voice: chapters read by ElevenLabs through the reader's own OpenRouter key.
//
// A chapter is recorded in parts of about a minute, each made the first time it is needed and then
// kept in IndexedDB, so it is paid for once and also plays offline. Sentences and phrases are cut
// out of the recording at the word timings that come with it.

import { generateCues, generateSpeech } from "./ai";
import { parts, script, stretch, wordTimes, type Part, type Span } from "./narration-text";
import type { Chapter, State } from "./store";

/** Finnish voices from the ElevenLabs voice library. */
export const VOICES = [
  { id: "YSabzCJMvEHDduIDMdwV", label: "Aurora — woman, cheerful (default)" },
  { id: "Sz0tRTEpybtDJ9ru2kgD", label: "Viisas Kertoja — man, calm and warm storyteller" },
  { id: "W9YsrfUjc4DOYR4fhg8M", label: "Jarmo — man, warm narrator" },
  { id: "RiWFFlzYFZuu4lPMig3i", label: "Soili — woman, neutral" },
  { id: "3OArekHEkHv5XvmZirVD", label: "Christoffer Weiss — man, steady" },
];
/** Built into the service, so it is there even if a library voice is withdrawn by its owner. */
const STANDBY_VOICE = "sarah";

export const TRY_TEXT = "[whispering] Hiljaa… Kuulitko sinä tuon? [excited] Ovi on auki!";

interface Recording {
  audio: ArrayBuffer;
  /** the sentences it was made from: a recording of any other text is not used */
  sentences: string[];
  times: Span[][];
}

/** A cut-out piece of a recording. */
export interface Clip {
  url: string;
  /** seconds from the start of the clip at which each word starts */
  words: number[];
}

// ---------- storage ----------

const DB = "taskututtor-voice";
const STORE = "recordings";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result);
      t.onerror = t.onabort = () => reject(t.error ?? req.error);
    });
  } finally {
    db.close();
  }
}

const read = <T>(key: string) => tx<T | undefined>("readonly", (s) => s.get(key)).catch(() => undefined);
/** A full disk only means the recording has to be made again another time. */
const write = (key: string, value: unknown) => tx("readwrite", (s) => s.put(value, key)).catch(() => undefined);

/** Removes everything recorded for a chapter. */
export function deleteNarration(chapterId: string): Promise<unknown> {
  return tx("readwrite", (s) => s.delete(IDBKeyRange.bound(`${chapterId}/`, `${chapterId}/\uffff`))).catch(() => undefined);
}

// ---------- recording ----------

const recordingKey = (ch: Chapter, voice: string, n: number) => `${ch.id}/${voice}/${n}`;

async function stored(ch: Chapter, voice: string, n: number, part: Part): Promise<Recording | undefined> {
  const r = await read<Recording>(recordingKey(ch, voice, n));
  return r && r.sentences.join("\n") === part.sentences.join("\n") ? r : undefined;
}

const directing = new Map<string, Promise<string[]>>();

/** The acting cues of a chapter. Without them the voice still reads well, so a failure is no problem. */
function cuesFor(state: State, ch: Chapter): Promise<string[]> {
  let job = directing.get(ch.id);
  if (!job) {
    job = (async () => {
      const count = ch.paragraphs.flat().length;
      const saved = await read<string[]>(`${ch.id}/cues`);
      if (saved?.length === count) return saved;
      try {
        const cues = await generateCues(state, ch);
        void write(`${ch.id}/cues`, cues);
        return cues;
      } catch {
        return new Array<string>(count).fill("");
      }
    })();
    directing.set(ch.id, job);
  }
  return job;
}

/** Reads `text` with the chosen voice, or with the standby one if that voice no longer exists. */
async function speech(state: State, text: string) {
  const voice = state.settings.voiceId || VOICES[0].id;
  try {
    return { ...(await generateSpeech(state, text, voice)), standby: false };
  } catch (e) {
    if (voice === STANDBY_VOICE || !(e instanceof Error) || !/unknown voice|voice[^.]*not found/i.test(e.message)) throw e;
    return { ...(await generateSpeech(state, text, STANDBY_VOICE)), standby: true };
  }
}

const recording = new Map<string, Promise<Recording>>();
let onStandby: () => void = () => undefined;
/** Called when the chosen voice does not exist and another one reads instead. */
export function whenStandby(fn: () => void): void {
  onStandby = fn;
}

function record(state: State, ch: Chapter, n: number, all: Part[]): Promise<Recording> {
  const voice = state.settings.voiceId || VOICES[0].id;
  const key = recordingKey(ch, voice, n);
  let job = recording.get(key);
  if (!job) {
    job = (async () => {
      const part = all[n];
      const old = await stored(ch, voice, n, part);
      if (old) return old;
      const offset = all.slice(0, n).reduce((sum, p) => sum + p.sentences.length, 0);
      const cues = (await cuesFor(state, ch)).slice(offset, offset + part.sentences.length);
      const { audio, words, standby } = await speech(state, script(part, cues));
      const made: Recording = { audio, sentences: part.sentences, times: wordTimes(part.sentences, words) };
      await write(key, made);
      if (standby) onStandby();
      return made;
    })();
    recording.set(key, job);
    // Kept only while it is being made: afterwards it is in storage.
    const forget = () => recording.delete(key);
    job.then(forget, forget);
  }
  return job;
}

// ---------- cutting ----------

let decoded: { key: string; recording: Recording; samples: Float32Array; rate: number } | null = null;

async function decode(key: string, r: Recording) {
  if (decoded?.key === key) return decoded;
  // Decoding empties the buffer it is given, so hand it a copy.
  const buffer = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(r.audio.slice(0));
  return (decoded = { key, recording: r, samples: buffer.getChannelData(0), rate: buffer.sampleRate });
}

/** A piece of the recording as a sound file, faded in and out so the cuts don't click. */
function wav(samples: Float32Array, rate: number, [from, to]: Span): Blob {
  const piece = samples.subarray(Math.floor(from * rate), Math.ceil(to * rate));
  const view = new DataView(new ArrayBuffer(44 + piece.length * 2));
  const text = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + piece.length * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, piece.length * 2, true);
  const fade = rate * 0.008;
  piece.forEach((v, i) => {
    const gain = Math.min(1, i / fade, (piece.length - 1 - i) / fade);
    view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v * gain)) * 0x7fff, true);
  });
  return new Blob([view], { type: "audio/wav" });
}

interface ClipOptions {
  /** first word of the sentence to include, and how many; the whole sentence when left out */
  words?: { from: number; count: number };
  /** give up rather than pay for a recording that hasn't been made yet */
  storedOnly?: boolean;
}

/** A sentence, or some words of it, read by the expressive voice. Null if it can't be cut out. */
export async function clip(state: State, ch: Chapter, sid: string, o: ClipOptions = {}): Promise<Clip | null> {
  const all = parts(ch);
  const n = all.findIndex((p) => p.sids.includes(sid));
  if (n < 0) return null;
  const voice = state.settings.voiceId || VOICES[0].id;
  const key = recordingKey(ch, voice, n);
  let r = decoded?.key === key ? decoded.recording : undefined;
  if (!r) {
    r = o.storedOnly ? await stored(ch, voice, n, all[n]) : await record(state, ch, n, all);
    if (!r) return null;
  }
  const { samples, rate } = await decode(key, r);

  const at = all[n].sids.indexOf(sid);
  // Past the middle of a part, get the next one ready so listening doesn't stall between them.
  if (!o.storedOnly && at >= Math.floor(all[n].sids.length / 2) && n + 1 < all.length) void record(state, ch, n + 1, all).catch(() => undefined);

  const flat = r.times.flat();
  const first = r.times.slice(0, at).reduce((sum, s) => sum + s.length, 0) + (o.words?.from ?? 0);
  const count = o.words?.count ?? r.times[at].length;
  if (!count) return null;
  const span = stretch(flat, first, first + count - 1, samples.length / rate);
  return {
    url: URL.createObjectURL(wav(samples, rate, span)),
    words: flat.slice(first, first + count).map(([start]) => start - span[0]),
  };
}

// ---------- playing ----------

/** One player for everything: phones only let an element play later if a tap has started it once. */
const player = new Audio();
let unlocked = false;
let playingUrl = "";
let ticker = 0;

/** Call during a tap, before waiting for anything. */
export function unlock(): void {
  if (unlocked || !player.paused) return;
  unlocked = true;
  player.src = URL.createObjectURL(wav(new Float32Array(441), 44100, [0, 0.01]));
  player.play().catch((e: unknown) => {
    // Replaced by a real clip straight away: the tap still counted.
    if (!(e instanceof DOMException && e.name === "AbortError")) unlocked = false;
  });
}

export function stop(): void {
  clearInterval(ticker);
  player.onended = player.onerror = null;
  player.pause();
  if (playingUrl) URL.revokeObjectURL(playingUrl);
  playingUrl = "";
}

/** Plays a clip once, reporting the word being spoken. */
export function play(c: Clip, rate: number, onWord: ((i: number) => void) | null, done: () => void, failed: () => void): void {
  stop();
  const end = (then: () => void) => () => {
    stop();
    then();
  };
  player.src = playingUrl = c.url;
  player.defaultPlaybackRate = player.playbackRate = rate;
  player.onended = end(done);
  player.onerror = end(failed);
  if (onWord) ticker = window.setInterval(() => onWord(c.words.filter((s) => s <= player.currentTime).length - 1), 40);
  player.play().catch((e: unknown) => {
    // Being stopped or replaced also ends up here; that is not a failure.
    if (playingUrl === c.url && !(e instanceof DOMException && e.name === "AbortError")) end(failed)();
  });
}

/** Reads a short sample with a voice, for choosing one in Settings. */
export async function tryVoice(state: State): Promise<Clip> {
  const { audio, standby } = await speech(state, TRY_TEXT);
  if (standby) throw new Error("ElevenLabs doesn't know this voice. Pick another one.");
  return { url: URL.createObjectURL(new Blob([audio], { type: "audio/mpeg" })), words: [] };
}
