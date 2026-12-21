import assert from "node:assert/strict";
import { test } from "node:test";
import { bcp47, edgeLocale, normalizeLang } from "../src/lang.ts";
import { engineOf, isOfflineVoice, localName, OFFLINE_ENGINES } from "../src/voices.ts";
import { parseEspeakVoices, parseSayVoices } from "../src/engines.ts";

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

test("voice ids know their engine", () => {
  assert.equal(isOfflineVoice("say:Alex"), true);
  assert.equal(isOfflineVoice("pocket:marius"), true);
  assert.equal(isOfflineVoice("sherpa:lessac"), true);
  assert.equal(isOfflineVoice("win:Microsoft David"), true);
  assert.equal(isOfflineVoice("espeak:en-us"), true);
  assert.equal(isOfflineVoice("flite:slt"), true);
  assert.equal(isOfflineVoice("custom:default"), true);
  assert.equal(isOfflineVoice("en-US-AvaNeural"), false);
  assert.equal(engineOf("say:Alex"), "say");
  assert.equal(engineOf("espeak:en-us"), "espeak");
  assert.equal(engineOf("en-US-AvaNeural"), undefined);
  assert.equal(localName("say:Alex"), "Alex");
  assert.equal(localName("espeak:en-us"), "en-us");
  assert.equal(localName("en-US-AvaNeural"), "en-US-AvaNeural");
  assert.deepEqual([...OFFLINE_ENGINES].sort(), ["custom", "espeak", "flite", "pocket", "say", "sherpa", "win"]);
});

test("parseSayVoices reads names, locales and keeps names with spaces and parentheses", () => {
  const listing = [
    "Albert              en_US    # Hello! My name is Albert.",
    "Eddy (English (US)) en_US    # Hello! My name is Eddy.",
    "Yuna                ko_KR    # 안녕하세요.",
    "not a voice line",
  ].join("\n");
  const voices = parseSayVoices(listing);
  assert.deepEqual(
    voices.map((v) => [v.ShortName, v.Locale]),
    [
      ["say:Albert", "en-US"],
      ["say:Eddy (English (US))", "en-US"],
      ["say:Yuna", "ko-KR"],
    ],
  );
});

test("parseEspeakVoices reads the id column and a display name", () => {
  const listing = [
    "Pty Language       Age/Gender VoiceName          File                 Other Languages",
    " 5  en-us           --/M      English_(America)  gmw/en-US            (en 3)",
    " 2  en-gb           --/M      English_(Great_Britain) gmw/en       (en 2)",
    " 5  cmn             --/M      Chinese_(Mandarin) sit/cmn             (zh-cmn 5)(zh 5)",
    " 5  de              --/M      German             ger/de",
  ].join("\n");
  const voices = parseEspeakVoices(listing);
  assert.deepEqual(
    voices.map((v) => [v.ShortName, v.Locale, v.FriendlyName]),
    [
      ["espeak:en-us", "en-US", "English (America)"],
      ["espeak:en-gb", "en-GB", "English (Great Britain)"],
      ["espeak:cmn", "cmn", "Chinese (Mandarin)"],
      ["espeak:de", "de", "German"],
    ],
  );
});
