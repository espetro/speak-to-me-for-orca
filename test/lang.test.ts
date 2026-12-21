import assert from "node:assert/strict";
import { test } from "node:test";
import { bcp47, edgeLocale, normalizeLang } from "../src/lang.ts";
import { offeredVoices, sameLanguage } from "../src/voices.ts";

test("normalizeLang keeps usable tags and refuses the rest", () => {
  assert.equal(normalizeLang("ko-KR"), "ko-KR");
  assert.equal(normalizeLang("en"), "en");
  assert.equal(normalizeLang("auto"), undefined);
  assert.equal(normalizeLang("detect"), undefined);
  assert.equal(normalizeLang(""), undefined);
  assert.equal(normalizeLang("en-US'><voice"), undefined);
  assert.equal(normalizeLang(42), undefined);
});

test("edgeLocale reads the locale out of a voice name", () => {
  assert.equal(edgeLocale("en-US-AvaMultilingualNeural"), "en-US");
  assert.equal(edgeLocale("ko-KR-SunHiNeural"), "ko-KR");
  assert.equal(edgeLocale("AvaNeural"), undefined);
});

test("bcp47 turns say's en_US into en-US", () => {
  assert.equal(bcp47("en_US"), "en-US");
  assert.equal(bcp47(""), undefined);
});

test("sameLanguage matches on the primary subtag", () => {
  assert.equal(sameLanguage("en-GB", "en-US"), true);
  assert.equal(sameLanguage("ko-KR", "en-US"), false);
  assert.equal(sameLanguage("zh", "zh-CN"), true);
});

test("offeredVoices filters by language but never hides the current voice", () => {
  const voices = [
    { ShortName: "en-US-AvaNeural", Locale: "en-US" },
    { ShortName: "en-GB-SoniaNeural", Locale: "en-GB" },
    { ShortName: "es-ES-ElviraNeural", Locale: "es-ES" },
    { ShortName: "ja-JP-NanamiNeural", Locale: "ja-JP" },
    { ShortName: "flite:slt", Locale: "" },
  ];
  const names = (list: { ShortName: string }[]) => list.map((v) => v.ShortName);
  // Japanese keeps Japanese voices, voices with no known locale, and the saved English voice.
  assert.deepEqual(names(offeredVoices(voices, "ja-JP", "en-US-AvaNeural")), ["en-US-AvaNeural", "ja-JP-NanamiNeural", "flite:slt"]);
  // English matches across regions.
  assert.deepEqual(names(offeredVoices(voices, "en-US", "es-ES-ElviraNeural")), ["en-US-AvaNeural", "en-GB-SoniaNeural", "es-ES-ElviraNeural", "flite:slt"]);
  // No filter offers everything.
  assert.equal(offeredVoices(voices, "", "en-US-AvaNeural").length, voices.length);
});
