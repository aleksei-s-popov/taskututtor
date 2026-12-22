// Microphone access for shadowing practice. A recording lives in memory only: it is never saved or
// uploaded by the app. The word check is different: the browser's own speech service does it.

export interface Recording {
  url: string;
  /** from the first to the last sound, without the silence around it */
  spokenMs: number;
}

export interface MicSession<T> {
  /** ends early and keeps what was said so far */
  stop(): void;
  /** ends and throws the result away */
  cancel(): void;
  /** null when cancelled or nothing was said */
  result: Promise<T | null>;
}

export const canRecord = () => !!navigator.mediaDevices?.getUserMedia && "MediaRecorder" in window;

const SILENCE_MS = 1300;
const NO_VOICE_MS = 6000;
const MAX_CHECK_MS = 20000;

/** Records until the speaker falls silent. `onLevel` gets the loudness, 0–1, for a meter. */
export async function record(maxMs: number, onLevel: (level: number) => void): Promise<MicSession<Recording>> {
  // Created before the first await: Safari only lets a tap start an audio context.
  const ctx = new AudioContext();
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    void ctx.close();
    throw e;
  }
  void ctx.resume();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => chunks.push(e.data);

  const samples = new Float32Array(analyser.fftSize);
  const started = performance.now();
  let floor = Infinity;
  let first = 0;
  let last = 0;
  let cancelled = false;
  const stop = () => {
    if (recorder.state !== "inactive") recorder.stop();
  };
  const timer = window.setInterval(() => {
    analyser.getFloatTimeDomainData(samples);
    const rms = Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);
    const now = performance.now();
    if (rms > 0) floor = Math.min(floor, rms);
    onLevel(Math.min(1, rms * 6));
    // Speech stands clear of the quietest moment so far; the cap keeps an early start from raising it.
    if (rms > Math.max(0.012, Math.min(0.05, floor * 3))) {
      first ||= now;
      last = now;
    }
    if ((last && now - last > SILENCE_MS) || (!last && now - started > NO_VOICE_MS) || now - started > maxMs) stop();
  }, 50);

  const result = new Promise<Recording | null>((resolve) => {
    recorder.onstop = () => {
      clearInterval(timer);
      // Released at once: while the microphone is open, phones play all sound in call quality.
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
      if (cancelled || !first) resolve(null);
      else resolve({ url: URL.createObjectURL(new Blob(chunks, { type: recorder.mimeType })), spokenMs: last - first });
    };
  });
  recorder.start();
  return {
    stop,
    cancel: () => {
      cancelled = true;
      stop();
    },
    result,
  };
}

// TypeScript's DOM library has no types for the recognition half of the Web Speech API.
interface Recogniser {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

const recogniser = () => {
  const w = window as unknown as Record<string, (new () => Recogniser) | undefined>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

export const canRecognise = () => !!recogniser();

/** Listens for one phrase of Finnish and resolves to the speech service's guesses, best first. */
export function recognise(): MicSession<string[]> {
  const r = new (recogniser()!)();
  r.lang = "fi-FI";
  r.interimResults = false;
  r.maxAlternatives = 5;
  let cancelled = false;
  const result = new Promise<string[] | null>((resolve, reject) => {
    let guesses: string[] = [];
    r.onresult = (e) => {
      const parts = Array.from(e.results, (alternatives) => Array.from(alternatives, (a) => a.transcript));
      // Usually one part. When a pause split the phrase, join the best guess of each.
      guesses = parts.length === 1 ? parts[0] : [parts.map((p) => p[0]).join(" ")];
    };
    // Some browsers offer recognition but never answer. Don't leave the reader waiting for them.
    const giveUp = window.setTimeout(() => {
      r.abort();
      reject(new Error("no-answer"));
    }, MAX_CHECK_MS);
    r.onerror = (e) => {
      clearTimeout(giveUp);
      if (cancelled || e.error === "no-speech" || e.error === "aborted") resolve(null);
      else reject(new Error(e.error));
    };
    r.onend = () => {
      clearTimeout(giveUp);
      resolve(cancelled || !guesses.length ? null : guesses);
    };
  });
  r.start();
  return {
    stop: () => r.stop(),
    cancel: () => {
      cancelled = true;
      r.abort();
    },
    result,
  };
}
