// Shadowing: repeating a phrase together with the voice, a split second behind it, until its
// rhythm and sounds come by themselves. Every phrase climbs the same short ladder:
//
//   Listen → Together (with the text) → Shadow (text hidden) → Solo (say it alone, then compare)
//
// The first three steps run by themselves, so the learner can keep their eyes and mouth on the
// phrase. The voice waits for a tap before each new phrase, so there is time to read it first.
// The microphone is only opened in Solo: on phones an open microphone drops all sound to
// call quality, and a recording made over the voice would mostly contain the voice.

import { esc } from "./html";
import { icon } from "./icons";
import { canRecognise, canRecord, recognise, record, type MicSession, type Recording } from "./mic";
import { checkSpeech, phrases, type WordCheck } from "./shadow-text";
import * as narration from "./narration";
import { tokenize, type Sentence, type Settings } from "./store";

interface Options {
  sentences: (Sentence & { sid: string })[];
  /** id of the sentence to start from */
  from: string;
  settings: Settings;
  /** gives a phrase in the expressive voice; left out when the device's own voice reads */
  narrate?(sid: string, words: { from: number; count: number }): Promise<narration.Clip | null>;
  /** the expressive voice failed; returns what to tell the reader */
  onNarrateError(e: unknown): string;
  rates: number[];
  onSettings(): void;
  /** the reader looked this word up in the chapter */
  isLooked(word: string): boolean;
  /** the translation of a sentence was revealed */
  onTranslate(sid: string): void;
  /** every phrase of a sentence has been shadowed */
  onSentence(sid: string): void;
  onClose(sid: string, practised: number): void;
}

interface Phrase {
  sid: string;
  text: string;
  tr: string;
  /** which words of the sentence it holds */
  words: { from: number; count: number };
  /** closes its sentence */
  last: boolean;
}

const STEPS = [
  { name: "Listen", hint: "Just listen. Notice the rhythm and the long sounds." },
  { name: "Together", hint: "Speak with the voice. Start as soon as it starts." },
  { name: "Shadow", hint: "Now without the text. Follow the voice like a shadow." },
  { name: "Solo", hint: "Your turn. Say it alone, then compare." },
];
const READ_HINT = "Read it first and tap any word you don't know. Then press play.";
const SOLO = 3;
/** Time to breathe between two steps. */
const BREATH_MS = 1100;

type Solo =
  | { state: "idle" }
  | { state: "starting" }
  | { state: "consent" }
  | { state: "listening"; checking: boolean }
  | { state: "recorded"; recording: Recording }
  | { state: "checked"; words: WordCheck[] }
  | { state: "problem"; text: string };

const root = document.getElementById("shadow")!;

let opts: Options | null = null;
let list: Phrase[] = [];
let idx = 0;
let step = 0;
let screen: "intro" | "practice" | "end" = "practice";
let playing = false;
/** the expressive voice is still being recorded */
let preparing = false;
let peeking = false;
let translated = false;
let solo: Solo = { state: "idle" };
let voiceProblem = "";
let practised = new Set<string>();
/** phrases of the current sentence that were shadowed, by index */
let shadowedPhrases = new Set<number>();
/** how long the voice took for the current phrase at the current speed; 0 = not heard yet */
let voiceMs = 0;
/** bumped on every action, so callbacks of whatever was going on before are ignored */
let run = 0;
let timer = 0;
let ticker = 0;
let mic: MicSession<unknown> | null = null;
let audio: HTMLAudioElement | null = null;
/** kept referenced: Chrome drops the events of an utterance that was garbage-collected */
let utterance: SpeechSynthesisUtterance | null = null;
let returnFocus: HTMLElement | null = null;

// ---------- the voice ----------

/** The device's best Finnish voice. Undefined when it has none, or has not listed its voices yet. */
function finnishVoice(): SpeechSynthesisVoice | undefined {
  const all = speechSynthesis.getVoices().filter((v) => /^fi\b/i.test(v.lang.replace("_", "-")));
  return all.find((v) => /natural|neural|premium|enhanced/i.test(v.name)) ?? all.find((v) => v.default) ?? all[0];
}

const lacksFinnish = () => speechSynthesis.getVoices().length > 0 && !finnishVoice();

/** Says the current phrase in the expressive voice if that is on, otherwise in the device's. */
async function sayPhrase(done: (ms: number) => void): Promise<void> {
  const p = list[idx];
  const rate = opts!.settings.listenRate;
  if (!opts!.narrate) return say(p.text, rate, markWord, done);
  const mine = run;
  timer = window.setTimeout(() => {
    preparing = true;
    render();
  }, 250);
  let clip: narration.Clip | null = null;
  let problem: unknown;
  try {
    clip = await opts!.narrate(p.sid, p.words);
  } catch (e) {
    problem = e;
  }
  if (mine !== run) {
    if (clip) URL.revokeObjectURL(clip.url);
    return;
  }
  clearTimeout(timer);
  const deviceVoice = (e?: unknown) => {
    if (e) {
      // Not tried again until shadowing is reopened, so a failing service isn't asked for every phrase.
      opts!.narrate = undefined;
      voiceProblem = opts!.onNarrateError(e);
      render();
    }
    say(p.text, rate, markWord, done);
  };
  if (preparing) {
    preparing = false;
    render();
  }
  if (!clip) return deviceVoice(problem);
  const started = performance.now();
  narration.play(
    clip,
    rate,
    markWord,
    () => mine === run && done(performance.now() - started),
    () => mine === run && deviceVoice(new Error("The recording couldn't be played.")),
  );
}

/** Says `text` in the device's voice, reporting the word being spoken, and calls `done` with how long it took. */
function say(text: string, rate: number, onWord: ((i: number) => void) | null, done: (ms: number) => void): void {
  const mine = run;
  const words = wordStarts(text);
  const u = (utterance = new SpeechSynthesisUtterance(text));
  u.lang = "fi-FI";
  u.voice = finnishVoice() ?? null;
  u.rate = rate;
  let started = 0;
  let exact = false;
  u.onstart = () => {
    if (mine !== run) return;
    clearTimeout(timer);
    started = performance.now();
    if (!onWord) return;
    // Many voices never report word boundaries. Until one does, estimate from word lengths.
    const total = voiceMs || (text.length * 75) / rate;
    ticker = window.setInterval(() => {
      if (exact) return clearInterval(ticker);
      const at = ((performance.now() - started) / total) * text.length;
      onWord(words.filter((s) => s <= at).length - 1);
    }, 60);
  };
  u.onboundary = (e) => {
    if (mine !== run || !onWord || (e.name && e.name !== "word")) return;
    exact = true;
    onWord(words.filter((s) => s <= e.charIndex).length - 1);
  };
  u.onend = () => {
    if (mine !== run) return;
    clearTimeout(timer);
    clearInterval(ticker);
    done(started ? performance.now() - started : 0);
  };
  u.onerror = () => mine === run && voiceFailed();
  timer = window.setTimeout(() => mine === run && voiceFailed(), 6000);
  speechSynthesis.speak(u);
}

function voiceFailed(): void {
  halt();
  voiceProblem = "The voice didn't start. Check that a Finnish voice is installed in your device's text-to-speech settings.";
  render();
}

/** Index in the text where each word starts. */
function wordStarts(text: string): number[] {
  const starts: number[] = [];
  let at = 0;
  for (const t of tokenize(text)) {
    if (t.word) starts.push(at);
    at += t.text.length;
  }
  return starts;
}

// ---------- moving through the practice ----------

/** Stops the voice, the microphone and playback. */
function halt(): void {
  run++;
  clearTimeout(timer);
  clearInterval(ticker);
  // The word panel may be reading something aloud too.
  if (utterance || speechSynthesis.speaking) speechSynthesis.cancel();
  narration.stop();
  preparing = false;
  utterance = null;
  mic?.cancel();
  mic = null;
  audio?.pause();
  audio = null;
  playing = false;
}

function clearSolo(): void {
  if (solo.state === "recorded") URL.revokeObjectURL(solo.recording.url);
  solo = { state: "idle" };
}

function playStep(s: number): void {
  halt();
  clearSolo();
  step = s;
  peeking = false;
  voiceProblem = "";
  if (step === SOLO) return render();
  playing = true;
  render();
  const mine = run;
  void sayPhrase((ms) => {
    voiceMs = ms;
    markWord(Infinity);
    if (step === 2) finishedShadowing();
    timer = window.setTimeout(() => mine === run && playStep(step + 1), BREATH_MS);
  });
}

function finishedShadowing(): void {
  const { sid, last } = list[idx];
  shadowedPhrases.add(idx);
  if (!last || practised.has(sid)) return;
  if (list.every((p, i) => p.sid !== sid || shadowedPhrases.has(i))) {
    practised.add(sid);
    opts!.onSentence(sid);
  }
}

function goTo(i: number): void {
  halt();
  if (i >= list.length) {
    screen = "end";
    clearSolo();
    return render();
  }
  idx = Math.max(0, i);
  voiceMs = 0;
  step = 0;
  translated = false;
  voiceProblem = "";
  clearSolo();
  render(); // and wait for the reader to press play
}

/** Goes quiet while a word is looked up. Keeps the words on screen: one of them was just tapped. */
export function pause(): void {
  if (!opts || screen !== "practice") return;
  halt();
  if (solo.state === "listening" || solo.state === "starting") clearSolo();
  const set = (selector: string, html: string) => {
    const el = root.querySelector(selector);
    if (el) el.innerHTML = html;
  };
  set("[role=status]", hintText());
  set(".sh-solo", soloHtml());
  set("[data-sh=toggle]", icon("play", 26));
  root.querySelector("[data-sh=toggle]")?.setAttribute("aria-label", "Play");
}

// ---------- solo ----------

async function startSolo(checking: boolean): Promise<void> {
  halt();
  clearSolo();
  if (checking && !opts!.settings.speechCheck) {
    solo = { state: "consent" };
    return render();
  }
  solo = { state: "starting" };
  render();
  const mine = run;
  try {
    if (checking) {
      const session = recognise();
      mic = session;
      solo = { state: "listening", checking };
      render();
      const guesses = await session.result;
      if (mine !== run) return;
      solo = guesses ? { state: "checked", words: checkSpeech(list[idx].text, guesses) } : { state: "problem", text: "Nothing was heard. Try again a little closer to the microphone." };
    } else {
      const session = await record(Math.max(8000, voiceMs * 3), (level) => root.style.setProperty("--level", String(level)));
      if (mine !== run) return session.cancel(); // moved on while the permission question was open
      mic = session;
      solo = { state: "listening", checking };
      render();
      const recording = await session.result;
      if (mine !== run) {
        if (recording) URL.revokeObjectURL(recording.url);
        return;
      }
      solo = recording ? { state: "recorded", recording } : { state: "problem", text: "Nothing was heard. Try again a little closer to the microphone." };
    }
  } catch (e) {
    if (mine !== run) return;
    solo = { state: "problem", text: micProblem(e, checking) };
  }
  mic = null;
  render();
  root.querySelector(".sh-solo")?.scrollIntoView({ block: "end" }); // below the fold on small phones
  if (solo.state === "recorded") playBoth();
}

function micProblem(e: unknown, checking: boolean): string {
  const code = e instanceof Error ? (e.name === "Error" ? e.message : e.name) : "";
  if (code === "NotAllowedError" || code === "not-allowed") return "The microphone is blocked. Allow it for this site in your browser's settings, or carry on without it.";
  if (code === "NotFoundError" || code === "audio-capture") return "No microphone was found. You can carry on without it.";
  if (checking) return code === "network" ? "The word check needs an internet connection." : "This browser's speech service can't check Finnish here. You can still record and compare by ear.";
  return "The recording didn't work. You can carry on without it.";
}

function playVoice(then?: () => void): void {
  halt();
  playing = true;
  render();
  void sayPhrase(() => {
    playing = false;
    if (then) then();
    else render();
  });
}

function playMine(): void {
  if (solo.state !== "recorded") return;
  halt();
  playing = true;
  render();
  const mine = run;
  const done = () => {
    if (mine !== run) return;
    playing = false;
    render();
  };
  audio = new Audio(solo.recording.url);
  audio.onended = done;
  audio.onerror = done;
  audio.play().catch(done); // some browsers want a tap first: the buttons are right there
}

const playBoth = () => playVoice(playMine);

// ---------- screens ----------

/** Highlights word `i` and marks the ones before it as said. */
function markWord(i: number): void {
  root.querySelectorAll(".sh-w").forEach((el, n) => {
    el.classList.toggle("said", n < i);
    el.classList.toggle("now", n === i);
  });
}

function phraseHtml(text: string): string {
  const checks = solo.state === "checked" ? solo.words : null;
  let n = 0;
  return tokenize(text.trim())
    .map((t) => {
      if (!t.word) return esc(t.text);
      const check = checks?.[n++];
      return `<span class="w sh-w ${check ? `is-${check.status}` : opts!.isLooked(t.text) ? "looked" : ""}" data-act="word">${esc(t.text)}</span>`;
    })
    .join("");
}

function checkHtml(words: WordCheck[]): string {
  const right = words.filter((w) => w.status === "ok").length;
  const say = (w: WordCheck) => `<button class="link" data-sh="word" data-text="${esc(w.word)}" lang="fi">${icon("volume", 16)} ${esc(w.word)}</button>`;
  const note = (w: WordCheck) => {
    if (w.status === "missed") return "not recognised";
    const heard = `sounded like <i lang="fi">${esc(w.heard)}</i>`;
    return w.status === "length" ? `${heard}: ${w.word.length > w.heard.length ? "hold the long sound" : "keep the sound short"}` : heard;
  };
  const wrong = words.filter((w) => w.status !== "ok");
  if (words.every((w) => w.status === "missed")) return `<p>That didn't match the phrase. Listen once more, then try again.</p>`;
  return `
    <p><b>${right === words.length ? "Every word understood" : `${right} of ${words.length} words understood`}</b></p>
    ${wrong.length ? `<ul>${wrong.map((w) => `<li>${say(w)} <span>${note(w)}</span></li>`).join("")}</ul>` : ""}`;
}

function paceHtml(r: Recording): string {
  if (!voiceMs) return "";
  const ratio = r.spokenMs / voiceMs;
  const verdict = ratio > 1.35 ? "Slower than the voice. Try to link the words together." : ratio < 0.7 ? "Faster than the voice. Give the long sounds their time." : "Right with the voice.";
  const s = (ms: number) => (ms / 1000).toFixed(1);
  return `<p><b>You ${s(r.spokenMs)} s · voice ${s(voiceMs)} s.</b> ${verdict}</p>`;
}

function soloHtml(): string {
  const recordBtn = (label: string) => (canRecord() ? `<button class="btn small" data-sh="record">${icon("mic", 18)} ${label}</button>` : "");
  const checkBtn = canRecognise() ? `<button class="btn small" data-sh="check">${icon("check", 18)} Check my words</button>` : "";
  switch (solo.state) {
    case "idle":
      return recordBtn("") || checkBtn
        ? `<div class="sh-row">${recordBtn("Record and compare")}${checkBtn}</div>`
        : `<p class="hint">Say it aloud, then go on. This browser can't use the microphone.</p>`;
    case "starting":
      return `<p class="hint">Waiting for the microphone…</p>`;
    case "consent":
      return `
        <p>To check your words, your browser sends what you say to its own speech service, usually run by Google, Apple or Microsoft. Recordings made with <b>Record and compare</b> never leave this device.</p>
        <div class="sh-row"><button class="btn small" data-sh="agree">Turn on word check</button><button class="btn small" data-sh="disagree">Not now</button></div>`;
    case "listening":
      return `<button class="sh-mic ${solo.checking ? "checking" : ""}" data-sh="stop" aria-label="Stop">${icon("stop", 30)}</button><p class="hint">Speak now. It stops when you do.</p>`;
    case "recorded":
      return `${paceHtml(solo.recording)}
        <div class="sh-row">
          <button class="btn small" data-sh="voice">${icon("volume", 18)} Voice</button>
          <button class="btn small" data-sh="mine">${icon("mic", 18)} You</button>
          ${recordBtn("Try again")}
        </div>${checkBtn ? `<div class="sh-row">${checkBtn}</div>` : ""}`;
    case "checked":
      return `${checkHtml(solo.words)}
        <div class="sh-row"><button class="btn small" data-sh="voice">${icon("volume", 18)} Voice</button><button class="btn small" data-sh="check">${icon("mic", 18)} Try again</button></div>`;
    case "problem":
      return `<p>${esc(solo.text)}</p><div class="sh-row">${recordBtn("Record and compare")}${checkBtn}</div>`;
  }
}

function hintText(): string {
  if (preparing) return "Preparing the voice. This takes a moment the first time.";
  return step === 0 && !playing ? READ_HINT : STEPS[step].hint;
}

function practiceHtml(): string {
  const p = list[idx];
  const hidden = step === 2 && !peeking;
  const rate = opts!.settings.listenRate;
  return `
    <header class="sh-top">
      <button class="icon" data-sh="close" aria-label="Back to the story">${icon("close", 22)}</button>
      <progress max="${list.length}" value="${idx}" aria-label="Progress through the chapter"></progress>
      <small>${idx + 1} / ${list.length}</small>
    </header>
    <main class="sh-main">
      <ol class="sh-steps">
        ${STEPS.map((s, i) => `<li><button data-sh="step" data-step="${i}" class="${i < step ? "past" : ""}" ${i === step ? 'aria-current="step"' : ""}>${s.name}</button></li>`).join("")}
      </ol>
      <p class="hint" role="status">${hintText()}</p>
      <p class="s sh-text ${hidden ? "hidden" : ""}" data-sid="${p.sid}" lang="fi" ${hidden ? 'aria-hidden="true"' : ""}>${phraseHtml(p.text)}</p>
      ${translated ? `<p class="sh-tr">${esc(p.tr)}</p>` : `<button class="link sh-tr" data-sh="translate">Show translation</button>`}
      ${step === 2 ? `<button class="link" data-sh="peek">${peeking ? "Hide the text" : "Show the text"}</button>` : ""}
      ${voiceProblem || (!opts!.narrate && lacksFinnish()) ? `<p class="sh-warn">${esc(voiceProblem || "This device has no Finnish voice, so the pronunciation will be wrong. Add Finnish in your device's text-to-speech settings.")}</p>` : ""}
      ${step === SOLO ? `<div class="sh-solo">${soloHtml()}</div>` : ""}
    </main>
    <footer class="sh-foot">
      <button class="btn small" data-sh="rate">Speed ${rate}×</button>
      <button class="icon" data-sh="prev" aria-label="Previous phrase" ${idx ? "" : "disabled"}>${icon("prev", 24)}</button>
      ${
        step === SOLO
          ? `<button class="btn primary" data-sh="next">${idx + 1 < list.length ? "Next phrase" : "Finish"} ${icon("forward", 18)}</button>`
          : `<button class="icon play" data-sh="toggle" aria-label="${playing ? "Pause" : "Play"}">${icon(playing ? "pause" : "play", 26)}</button>
             <button class="icon" data-sh="next" aria-label="Next phrase">${icon("next", 24)}</button>`
      }
    </footer>`;
}

function introHtml(): string {
  return `
    <main class="sh-main sh-card">
      <h2>Shadowing</h2>
      <p>Speak <b>together with the voice</b>, a split second behind it, like its shadow. It trains your ear, rhythm and pronunciation at the same time.</p>
      <ol>
        <li><b>Listen</b> to a short phrase.</li>
        <li><b>Together:</b> speak along while reading.</li>
        <li><b>Shadow:</b> speak along with the text hidden.</li>
        <li><b>Solo:</b> say it alone and compare yourself with the voice.</li>
      </ol>
      <p>The voice waits before each new phrase, so read it first. <b>Tap a word</b> you have forgotten to see its meaning.</p>
      <p class="hint">Mumbling at first is fine: keep up with the voice rather than getting every sound right. It works best with headphones, on a chapter you have already read, for about ten minutes a day.</p>
      <button class="btn primary wide" data-sh="begin">Start</button>
      <button class="btn ghost" data-sh="close">Back to the story</button>
    </main>`;
}

function endHtml(): string {
  const n = practised.size;
  return `
    <main class="sh-main sh-card">
      <h2>End of the chapter</h2>
      <p>${n ? `You shadowed <b>${n}</b> sentence${n === 1 ? "" : "s"} this time.` : "You skipped to the end this time."} Coming back to the same chapter tomorrow helps it stick.</p>
      <button class="btn primary wide" data-sh="close">Back to the story</button>
      <button class="btn wide" data-sh="restart">${icon("repeat", 18)} Go through it again</button>
    </main>`;
}

function render(): void {
  // Redrawing replaces the buttons, so hand the focus to the new copy of the one that had it.
  const focused = root.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : null;
  root.innerHTML = screen === "intro" ? introHtml() : screen === "end" ? endHtml() : practiceHtml();
  if (!focused) return;
  const again = focused.sh && root.querySelector<HTMLElement>(`[data-sh="${focused.sh}"]${focused.step ? `[data-step="${focused.step}"]` : ""}:not(:disabled)`);
  (again || root).focus({ preventScroll: true });
}

// ---------- open, close, events ----------

export function open(o: Options): void {
  opts = o;
  list = o.sentences.flatMap((s) => {
    const parts = phrases(s.fi);
    let from = 0;
    return parts.map((text, i) => {
      const words = { from, count: wordStarts(text).length };
      from += words.count;
      return { sid: s.sid, text, tr: s.tr, words, last: i === parts.length - 1 };
    });
  });
  if (!list.length) return;
  practised = new Set();
  shadowedPhrases = new Set();
  returnFocus = document.activeElement as HTMLElement | null;
  root.classList.add("open");
  document.body.classList.add("shadowing");
  document.getElementById("app")!.inert = true;
  root.focus();
  const start = Math.max(0, list.findIndex((p) => p.sid === o.from));
  speechSynthesis.getVoices(); // asks the browser to load its list
  if (o.settings.shadowIntro) {
    screen = "practice";
    goTo(start);
  } else {
    screen = "intro";
    idx = start;
    render();
  }
}

export function close(): void {
  if (!opts) return;
  halt();
  clearSolo();
  const { onClose } = opts;
  opts = null;
  root.classList.remove("open");
  root.innerHTML = "";
  document.body.classList.remove("shadowing");
  document.getElementById("app")!.inert = false;
  returnFocus?.focus({ preventScroll: true });
  onClose(list[idx].sid, practised.size);
}

root.addEventListener("click", (ev) => {
  const el = (ev.target as HTMLElement).closest<HTMLElement>("[data-sh]");
  if (!el || !opts) return;
  if (opts.narrate) narration.unlock();
  const { settings, rates, onSettings } = opts;
  switch (el.dataset.sh) {
    case "begin":
      settings.shadowIntro = true;
      onSettings();
      screen = "practice";
      goTo(idx);
      break;
    case "restart":
      screen = "practice";
      goTo(0);
      break;
    case "close":
      close();
      break;
    case "toggle":
      // Between two steps the voice is silent but the practice is still running, so it can be paused too.
      if (playing) {
        halt();
        render();
      } else playStep(step);
      break;
    case "step":
      playStep(Number(el.dataset.step));
      break;
    case "prev":
      goTo(idx - 1);
      break;
    case "next":
      goTo(idx + 1);
      break;
    case "peek":
      // Without a redraw, so the voice and the highlighting carry on undisturbed.
      peeking = !peeking;
      el.textContent = peeking ? "Hide the text" : "Show the text";
      root.querySelector(".sh-text")!.classList.toggle("hidden", !peeking);
      root.querySelector(".sh-text")!.setAttribute("aria-hidden", String(!peeking));
      break;
    case "translate": {
      // Without a redraw too.
      translated = true;
      opts.onTranslate(list[idx].sid);
      const p = document.createElement("p");
      p.className = "sh-tr";
      p.textContent = list[idx].tr;
      el.replaceWith(p);
      break;
    }
    case "rate":
      settings.listenRate = rates[(rates.indexOf(settings.listenRate) + 1) % rates.length];
      onSettings();
      voiceMs = 0;
      if (playing && step !== SOLO) playStep(step);
      else el.textContent = `Speed ${settings.listenRate}×`;
      break;
    case "record":
      void startSolo(false);
      break;
    case "check":
      void startSolo(true);
      break;
    case "agree":
      settings.speechCheck = true;
      onSettings();
      void startSolo(true);
      break;
    case "disagree":
      clearSolo();
      render();
      break;
    case "stop":
      mic?.stop();
      break;
    case "voice":
      playVoice();
      break;
    case "mine":
      playMine();
      break;
    case "word":
      halt();
      say(el.dataset.text!, 0.7, null, () => undefined);
      break;
  }
});

document.addEventListener("keydown", (ev) => {
  if (!opts || ev.key !== "Escape") return;
  const panel = document.querySelector<HTMLElement>('#sheet.open [data-act="close-sheet"]');
  if (panel) panel.click();
  else close();
});

document.addEventListener("visibilitychange", () => {
  if (!opts || document.visibilityState !== "hidden" || screen !== "practice") return;
  // Nothing should keep talking, or listening, in the background.
  const wasListening = solo.state === "listening" || solo.state === "starting";
  halt();
  if (wasListening) clearSolo();
  render();
});
