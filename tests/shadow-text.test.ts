import { describe, expect, it } from "vitest";
import { checkSpeech, phrases } from "../src/shadow-text";

describe("phrases", () => {
  it("leaves short sentences whole", () => {
    expect(phrases("Aino asuu Helsingissä.")).toEqual(["Aino asuu Helsingissä."]);
  });

  it("cuts long sentences at punctuation first, losing nothing", () => {
    const text = "Kun Aino tulee illalla kotiin, hän näkee oven edessä pienen ruskean paketin.";
    expect(phrases(text)).toEqual(["Kun Aino tulee illalla kotiin, ", "hän näkee oven edessä pienen ruskean paketin."]);
  });

  it("falls back to connecting words", () => {
    const text = "Aino ottaa vanhan avaimen pöydältä ja kävelee hitaasti pimeään kellariin.";
    expect(phrases(text)).toEqual(["Aino ottaa vanhan avaimen pöydältä ", "ja kävelee hitaasti pimeään kellariin."]);
  });

  it("does not cut off tiny pieces", () => {
    const text = "Niin, hän katsoi pitkään vanhaa mustaa kissaa pienen talon pihalla.";
    expect(phrases(text)).toEqual([text]);
  });
});

describe("checkSpeech", () => {
  const status = (text: string, ...heard: string[]) => checkSpeech(text, heard).map((c) => c.status);

  it("ignores case and punctuation", () => {
    expect(status("”Älä avaa ovea!”", "älä avaa ovea")).toEqual(["ok", "ok", "ok"]);
  });

  it("points out long and short sounds", () => {
    expect(checkSpeech("Ulkona on kova tuuli.", ["ulkona on kova tuli"])[3]).toEqual({ word: "tuuli", heard: "tuli", status: "length" });
  });

  it("tells close words from missed ones, and keeps the rest in place", () => {
    expect(status("Aino avaa vanhan oven.", "Aino avaa vanha")).toEqual(["ok", "ok", "close", "missed"]);
    expect(status("Kissa nukkuu.", "kissa aika nukkuu")).toEqual(["ok", "ok"]);
  });

  it("accepts split and joined compounds, and digits for numbers", () => {
    expect(status("On maanantai-ilta.", "on maanantai ilta")).toEqual(["ok", "ok"]);
    expect(status("Hän on kotona nyt.", "hän on kotonanyt")).toEqual(["ok", "ok", "ok", "ok"]);
    expect(status("Hänellä on kolme kissaa.", "hänellä on 3 kissaa")).toEqual(["ok", "ok", "ok", "ok"]);
  });

  it("uses the best of several guesses", () => {
    expect(status("Hän juo teetä.", "hän juo tietä", "hän juo teetä")).toEqual(["ok", "ok", "ok"]);
  });

  it("marks everything missed when nothing was heard", () => {
    expect(status("Hän juo.")).toEqual(["missed", "missed"]);
  });
});
