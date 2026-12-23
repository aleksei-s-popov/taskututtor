import { describe, expect, it } from "vitest";
import { parseCues, parts, script, stretch, wordTimes, type TimedWord } from "../src/narration-text";
import { chapter } from "./helpers";

const ch = (...paragraphs: string[][]) => chapter("1", [], [], { paragraphs: paragraphs.map((p) => p.map((fi) => ({ fi, tr: "" }))) });
/** One second per word, split at spaces like the service does. */
const timed = (text: string): TimedWord[] => text.split(/\s+/).map((t, i) => ({ text: t, start: i, end: i + 0.8 }));

describe("parts", () => {
  it("keeps every sentence once, in order, and cuts only at paragraph ends", () => {
    const long = "a".repeat(500);
    const all = parts(ch([long, "Yksi."], ["Kaksi.", long], ["Kolme."]));
    expect(all.map((p) => p.sids)).toEqual([["0.0", "0.1"], ["1.0", "1.1", "2.0"]]);
    expect(all[1].breaks).toEqual([0, 2]);
  });
  it("gives a paragraph longer than a part its own recording", () => {
    expect(parts(ch(["a".repeat(2000)], ["Loppu."])).map((p) => p.sids)).toEqual([["0.0"], ["1.0"]]);
  });
  it("skips empty paragraphs", () => {
    expect(parts(ch([], ["Hei."]))).toHaveLength(1);
  });
});

describe("script", () => {
  it("adds cues and paragraph breaks, and defuses brackets in the story", () => {
    const [part] = parts(ch(["Hei.", "Kuka [siellä]?"], ["Minä."]));
    expect(script(part, ["", "whispering", ""])).toBe("Hei. [whispering] Kuka (siellä)?\n\nMinä.");
  });
});

describe("parseCues", () => {
  it("drops unknown cues and sentences that don't exist", () => {
    const answer = JSON.stringify({ cues: [{ sentence: 2, cue: "sad" }, { sentence: 1, cue: "singing opera" }, { sentence: 9, cue: "sad" }] });
    expect(parseCues(answer, 3)).toEqual(["", "sad", ""]);
  });
});

describe("wordTimes", () => {
  it("lines words up with the timings, leaving the cues out", () => {
    const times = wordTimes(["Hei, Aino!", "Tule tänne."], timed("[quietly curious] Hei, Aino! [sad] Tule tänne."));
    expect(times.map((s) => s.map(([start]) => start))).toEqual([[2, 3], [5, 6]]);
  });
  it("handles words the service splits or joins differently", () => {
    const [times] = wordTimes(["On maanantai-ilta nyt"], [
      { text: "On", start: 0, end: 1 },
      { text: "maanantai", start: 1, end: 2 },
      { text: "ilta nyt", start: 2, end: 3 },
    ]);
    expect(times[1][0]).toBe(1);
    expect(times[1][1]).toBeCloseTo(2 + 4 / 7);
    expect(times[2][1]).toBeCloseTo(3);
  });
  it("puts a word the service left out between its neighbours, and recovers after it", () => {
    const [times] = wordTimes(["Kello on 12 nyt jo"], [
      { text: "Kello", start: 0, end: 1 },
      { text: "on", start: 1, end: 2 },
      { text: "kaksitoista", start: 2, end: 4 },
      { text: "nyt", start: 4, end: 5 },
      { text: "jo", start: 5, end: 6 },
    ]);
    expect(times[2]).toEqual([2, 4]);
    expect(times[3]).toEqual([4, 5]);
  });
  it("refuses a recording without timings", () => {
    expect(() => wordTimes(["Hei."], [])).toThrow();
  });
});

describe("stretch", () => {
  it("takes some silence around the words but never a neighbouring word", () => {
    const flat: [number, number][] = [[0.05, 1], [1.02, 2], [4, 5]];
    expect(stretch(flat, 0, 0, 6)).toEqual([0, 1.02]);
    expect(stretch(flat, 1, 1, 6)).toEqual([1, 2.4]);
    expect(stretch(flat, 2, 2, 5.1)).toEqual([3.88, 5.1]);
  });
});
