import assert from "node:assert/strict";
import { test } from "node:test";
import { bcp47 } from "../src/lang.ts";
import { engineOf, isOfflineVoice, localName, OFFLINE_ENGINES } from "../src/voices.ts";
import { parseEspeakVoices, parseSayVoices } from "../src/engines.ts";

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
      ["espeak:cmn", "zh", "Chinese (Mandarin)"],
      ["espeak:de", "de", "German"],
    ],
  );
});

test("sherpa lists a Piper model with only espeak-ng-data, passes only what the model has, and never takes the text for an option", async () => {
  const { mkdirSync, mkdtempSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { sherpaArgs, sherpaModels } = await import("../src/engines.ts");
  const root = mkdtempSync(join(tmpdir(), "speak-to-me-sherpa-"));
  const model = (name: string, files: string[], dirs: string[] = []) => {
    mkdirSync(join(root, name));
    for (const f of ["voice.onnx", "tokens.txt", ...files]) writeFileSync(join(root, name, f), "");
    for (const d of dirs) mkdirSync(join(root, name, d));
    return join(root, name);
  };
  const piper = model("piper", [], ["espeak-ng-data"]);
  const vits = model("vits", ["lexicon.txt"]);
  model("neither", []);
  const before = process.env.SPEAK_TO_ME_SHERPA_MODELS;
  process.env.SPEAK_TO_ME_SHERPA_MODELS = root;
  try {
    assert.deepEqual(sherpaModels().map((m) => m.name).sort(), ["piper", "vits"]);
  } finally {
    if (before === undefined) delete process.env.SPEAK_TO_ME_SHERPA_MODELS;
    else process.env.SPEAK_TO_ME_SHERPA_MODELS = before;
  }
  const piperArgs = sherpaArgs(piper, "Hello.", "+0%", "out.wav");
  assert.ok(!piperArgs.some((a) => a.startsWith("--vits-lexicon=")), "no lexicon the model does not have");
  assert.ok(piperArgs.includes(`--vits-data-dir=${join(piper, "espeak-ng-data")}`));
  const vitsArgs = sherpaArgs(vits, "Hello.", "+0%", "out.wav");
  assert.ok(vitsArgs.includes(`--vits-lexicon=${join(vits, "lexicon.txt")}`));
  assert.ok(!vitsArgs.some((a) => a.startsWith("--vits-data-dir=")));
  for (const text of ["--help", "-v loud", "--output-filename=/tmp/x.wav"]) assert.ok(!sherpaArgs(vits, text, "+0%", "out.wav").at(-1)!.startsWith("-"), text);
  assert.equal(sherpaArgs(vits, "Hello.", "+0%", "out.wav").at(-1), "Hello.");
});
