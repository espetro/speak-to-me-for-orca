/**
 * Speech made on this computer, so it works with no network: each engine is a command-line
 * program that writes a WAV file. Voice ids carry their engine ("say:Alex", "pocket:marius",
 * "sherpa:lessac", "win:Microsoft David"); an engine appears in the voice list only when its
 * program is actually there, so nothing is offered that cannot speak.
 *
 *   say       macOS's built-in voices (always there, robotic but clear)
 *   pocket    pocket-tts (Kyutai): neural voices, voice cloning, en/fr/de/it/es/pt/nl
 *   sherpa    sherpa-onnx VITS/Piper models the user put in $SPEAK_TO_ME_SHERPA_MODELS
 *   espeak    espeak-ng (or espeak): the usual Linux talking head, ~140 languages
 *   flite     flite: tiny footprints, a handful of voices
 *   custom    any command in $SPEAK_TO_ME_TTS_CMD (or $TTS_CMD): piper, a
 *             wrapper script. Text arrives on stdin; {out}/{voice}/{rate}/{text}
 *             placeholders are filled in.
 *   win       Windows SAPI voices (src/winvoice.ts)
 *
 * None of them report word timings, so boundaries come back empty and the panel just does not
 * highlight words for these voices.
 */

import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { bcp47 } from "./lang.ts";
import { isWindowsVoice, windowsSynthesize, windowsVoices } from "./winvoice.ts";
import type { Clip, Prosody, Voice } from "./tts.ts";
import type { OfflineEngine } from "./voices.ts";

const run = promisify(execFile);

/** Long enough for a slow first run (a model still warming up), short enough to notice a hang. */
const TIMEOUT_MS = 90_000;
/** A scratch name no one can guess ahead of time: a predictable one in the shared temp dir can be pre-created by someone else. */
const scratch = (ext: string) => join(tmpdir(), `speak-to-me-${randomUUID()}.${ext}`);
/**
 * Removes a scratch file without waiting for it. A stopped engine holds its WAV a moment longer on Windows:
 * tried again until it lets go, as in src/winvoice.ts (Node retries only with `recursive`).
 */
const remove = (file: string) => void rm(file, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});

/** `say` and friends take the text on stdin, so nothing is parsed as an argument or hit by a length limit. */
function speakToFile(cmd: string, args: string[], text: string, out: string, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { timeout: TIMEOUT_MS, signal, windowsHide: true }, (error) => (error ? reject(error) : resolve()));
    child.stdin?.on("error", () => {});
    child.stdin?.end(text, "utf8");
  });
}

/** Same deal, but the program writes WAV to stdout instead of a file (espeak --stdout, custom commands). */
function speakCapture(cmd: string, args: string[], text: string, signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Already stopped before the spawn: starting the engine at all would read to the end.
    if (signal?.aborted) return reject(new Error(`${cmd} aborted`));
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const chunks: Buffer[] = [];
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done(new Error(`${cmd} timed out`));
    }, TIMEOUT_MS);
    const onAbort = () => {
      child.kill("SIGTERM");
      done(new Error(`${cmd} aborted`));
    };
    const done = (error: Error | null, audio?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      error ? reject(error) : resolve(audio!);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8").slice(-4000)));
    child.on("error", (error) => done(error));
    child.on("close", (code) => {
      if (code === 0) done(null, Buffer.concat(chunks));
      else done(new Error(`${cmd} exited with ${code}${stderr.trim() ? `: ${stderr.trim()}` : ""}`));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(text, "utf8");
  });
}

/** A program is there when it answers `--version` (or `--help`) quickly; the answer itself is not used. */
const found = new Map<string, Promise<boolean>>();
function has(cmd: string, arg = "--version"): Promise<boolean> {
  let probe = found.get(cmd);
  if (!probe) {
    probe = run(cmd, [arg], { timeout: 10_000 }).then(
      () => true,
      () => ((found.set(cmd, Promise.resolve(false)), false)),
    );
    found.set(cmd, probe);
  }
  return probe;
}

// ---------- macOS `say` ----------

export const SAY = "say:";
export const isSayVoice = (voice: string) => voice.startsWith(SAY);

/** "say -v '?'" lines look like "Alex  en_US  # Hello! ..."; long names overflow the column, so the locale is the token before the "#". */
export function parseSayVoices(listing: string): Voice[] {
  const voices: Voice[] = [];
  for (const line of listing.split("\n")) {
    const at = line.search(/[A-Za-z]{2,3}_[A-Za-z]{2,}\s*#/);
    if (at < 0) continue;
    const name = line.slice(0, at).trim();
    const locale = line.slice(at).trim().split(/\s+/)[0] ?? "";
    if (!name || !locale) continue;
    voices.push({ ShortName: SAY + name, Locale: bcp47(locale) ?? locale, Gender: "", FriendlyName: name });
  }
  return voices;
}

let sayListed: Promise<Voice[]> | undefined;
export function sayVoices(): Promise<Voice[]> {
  if (process.platform !== "darwin") return Promise.resolve([]);
  sayListed ??= run("say", ["-v", "?"], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 })
    .then(({ stdout }) => parseSayVoices(stdout))
    .catch((error) => {
      sayListed = undefined;
      throw error;
    });
  return sayListed;
}

/** `say` takes words per minute; its default is 175. */
const wpm = (rate: string) => Math.max(50, Math.min(500, Math.round(175 * (1 + (Number.parseFloat(rate) || 0) / 100))));

async function saySynthesize(text: string, prosody: Prosody, signal?: AbortSignal): Promise<Buffer> {
  const out = scratch("wav");
  try {
    await speakToFile(
      "say",
      ["-v", prosody.voice.slice(SAY.length), "-r", String(wpm(prosody.rate)), "-o", out, "--data-format=LEI16@24000"],
      text,
      out,
      signal,
    );
    return await readFile(out);
  } finally {
    remove(out);
  }
}

// ---------- pocket-tts (Kyutai) ----------

export const POCKET = "pocket:";
export const isPocketVoice = (voice: string) => voice.startsWith(POCKET);

/** The catalog from pocket-tts's README: name -> [language flag, locale]. `--language` picks the model. */
const POCKET_VOICES: [name: string, language: string, locale: string][] = [
  ["alba", "english", "en-US"], ["anna", "english", "en-US"], ["azelma", "english", "en-US"],
  ["bill_boerst", "english", "en-US"], ["caro_davy", "english", "en-US"], ["charles", "english", "en-US"],
  ["cosette", "english", "en-US"], ["eponine", "english", "en-US"], ["eve", "english", "en-US"],
  ["fantine", "english", "en-US"], ["george", "english", "en-US"], ["jane", "english", "en-US"],
  ["jean", "english", "en-US"], ["javert", "english", "en-US"], ["marius", "english", "en-US"],
  ["mary", "english", "en-US"], ["michael", "english", "en-US"], ["paul", "english", "en-US"],
  ["peter_yearsley", "english", "en-US"], ["stuart_bell", "english", "en-US"], ["vera", "english", "en-US"],
  ["giovanni", "italian", "it-IT"], ["lola", "spanish", "es-ES"], ["juergen", "german", "de-DE"],
  ["rafael", "portuguese", "pt-BR"], ["estelle", "french", "fr-FR"],
];
const pocketLanguage = new Map(POCKET_VOICES.map(([name, language]) => [name, language]));

let pocketListed: Promise<Voice[]> | undefined;
export function pocketVoices(): Promise<Voice[]> {
  pocketListed ??= has("pocket-tts", "--help").then(async (ok) => {
    if (!ok) return ((pocketListed = undefined), []);
    return POCKET_VOICES.map(([name, , locale]) => ({ ShortName: POCKET + name, Locale: locale, Gender: "", FriendlyName: name }));
  });
  return pocketListed;
}

async function pocketSynthesize(text: string, prosody: Prosody, signal?: AbortSignal): Promise<Buffer> {
  const name = prosody.voice.slice(POCKET.length);
  const out = scratch("wav");
  try {
    // generate takes the text as an argument here: execFile never goes near a shell.
    await run(
      "pocket-tts",
      ["generate", "--text", text, "--voice", name, "--language", pocketLanguage.get(name) ?? "english", "--output-path", out, "--quiet"],
      { timeout: TIMEOUT_MS, signal, windowsHide: true },
    );
    return await readFile(out);
  } finally {
    remove(out);
  }
}

// ---------- sherpa-onnx (VITS/Piper models) ----------

export const SHERPA = "sherpa:";
export const isSherpaVoice = (voice: string) => voice.startsWith(SHERPA);

/**
 * Models live one directory per voice under $SPEAK_TO_ME_SHERPA_MODELS (or
 * ~/.config/speak-to-me/sherpa): each needs an .onnx file, tokens.txt, and lexicon.txt or
 * espeak-ng-data/ for phonemization (the usual Piper model has only the latter).
 */
function sherpaRoot(): string | undefined {
  return process.env.SPEAK_TO_ME_SHERPA_MODELS ?? join(homedir(), ".config", "speak-to-me", "sherpa");
}

export function sherpaModels(): { name: string; dir: string }[] {
  const root = sherpaRoot();
  if (!root || !existsSync(root)) return [];
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => join(root, d.name))
      .filter((dir) => readdirSync(dir).some((f) => f.endsWith(".onnx")) && existsSync(join(dir, "tokens.txt")) && (existsSync(join(dir, "lexicon.txt")) || existsSync(join(dir, "espeak-ng-data"))))
      .map((dir) => ({ name: basename(dir), dir }));
  } catch {
    return [];
  }
}

let sherpaListed: Promise<Voice[]> | undefined;
export function sherpaVoices(): Promise<Voice[]> {
  sherpaListed ??= has("sherpa-onnx-offline-tts", "--help").then(async (ok) => {
    if (!ok) return ((sherpaListed = undefined), []);
    return sherpaModels().map(({ name }) => ({ ShortName: SHERPA + name, Locale: "", Gender: "", FriendlyName: name }));
  });
  return sherpaListed;
}

/** VITS length-scale: below 1 speaks faster. */
const lengthScale = (rate: string) => Math.max(0.5, Math.min(2, 1 / (1 + (Number.parseFloat(rate) || 0) / 100)));

/**
 * The command line for one model: only the lexicon and espeak-ng-data the model has. The text is the
 * last argument; one starting with "-" gets a space in front, so it is never taken for an option.
 */
export function sherpaArgs(dir: string, text: string, rate: string, out: string): string[] {
  const onnx = readdirSync(dir).find((f) => f.endsWith(".onnx"))!;
  const lexicon = join(dir, "lexicon.txt");
  const espeak = join(dir, "espeak-ng-data");
  return [
    `--vits-model=${join(dir, onnx)}`,
    `--vits-tokens=${join(dir, "tokens.txt")}`,
    ...(existsSync(lexicon) ? [`--vits-lexicon=${lexicon}`] : []),
    ...(existsSync(espeak) ? [`--vits-data-dir=${espeak}`] : []),
    `--vits-length-scale=${lengthScale(rate).toFixed(3)}`,
    `--output-filename=${out}`,
    text.startsWith("-") ? ` ${text}` : text,
  ];
}

async function sherpaSynthesize(text: string, prosody: Prosody, signal?: AbortSignal): Promise<Buffer> {
  const model = sherpaModels().find((m) => SHERPA + m.name === prosody.voice);
  if (!model) throw new Error(`No sherpa-onnx model for ${prosody.voice}`);
  const out = scratch("wav");
  try {
    await run("sherpa-onnx-offline-tts", sherpaArgs(model.dir, text, prosody.rate, out), { timeout: TIMEOUT_MS, signal, windowsHide: true });
    return await readFile(out);
  } finally {
    remove(out);
  }
}

// ---------- espeak-ng / espeak (the common Linux speech binary) ----------

export const ESPEAK = "espeak:";
export const isEspeakVoice = (voice: string) => voice.startsWith(ESPEAK);

/** espeak-ng first, then the classic espeak; whichever answers becomes the binary for everything. */
let espeakBin: Promise<string | undefined> | undefined;
function espeakBinary(): Promise<string | undefined> {
  espeakBin ??= (async () => {
    for (const bin of ["espeak-ng", "espeak"]) {
      if (await has(bin, "--version")) return bin;
    }
    return ((espeakBin = Promise.resolve(undefined)), undefined);
  })();
  return espeakBin;
}

/**
 * "espeak-ng --voices" columns are whitespace-separated: Pty, id, Age/Gender, Name, File, ...
 * The second field is the id `-v` takes ("en-us", "cmn"); the fourth is a display name.
 */
export function parseEspeakVoices(listing: string): Voice[] {
  const voices: Voice[] = [];
  for (const line of listing.split("\n")) {
    const fields = line.trim().split(/\s+/);
    const id = fields[1];
    if (!id || fields[0] === "Pty" || id.startsWith("-")) continue;
    const name = (fields[3] ?? id).replaceAll("_", " ");
    voices.push({ ShortName: ESPEAK + id, Locale: espeakLocale(id), Gender: "", FriendlyName: name });
  }
  return voices;
}

/** Chinese varieties are their own ids here (cmn, yue, hak) but one language in the picker and everywhere else. */
const MACRO_LANGUAGE: Record<string, string> = { cmn: "zh", yue: "zh", wuu: "zh", hak: "zh", nan: "zh", cdo: "zh", hsn: "zh" };

/** "en-us-nyc" -> "en-US", "de" -> "de"; the id doubles as a good-enough locale tag. */
function espeakLocale(id: string): string {
  const [raw, region] = id.split("-");
  const lang = MACRO_LANGUAGE[raw.toLowerCase()] ?? raw.toLowerCase();
  if (!region) return lang;
  const tag = region.length <= 3 ? region.toUpperCase() : region[0].toUpperCase() + region.slice(1).toLowerCase();
  return `${lang}-${tag}`;
}

let espeakListed: Promise<Voice[]> | undefined;
export function espeakVoices(): Promise<Voice[]> {
  espeakListed ??= espeakBinary().then(async (bin) => {
    if (!bin) return ((espeakListed = undefined), []);
    return run(bin, ["--voices"], { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 })
      .then(({ stdout }) => parseEspeakVoices(stdout))
      .catch((error) => {
        espeakListed = undefined;
        throw error;
      });
  });
  return espeakListed;
}

async function espeakSynthesize(text: string, prosody: Prosody, signal?: AbortSignal): Promise<Buffer> {
  const bin = await espeakBinary();
  if (!bin) throw new Error("No espeak-ng or espeak binary found");
  // --stdin reads the text, --stdout writes WAV to stdout: nothing touches the disk.
  return speakCapture(bin, ["--stdin", "--stdout", "-v", prosody.voice.slice(ESPEAK.length), "-s", String(wpm(prosody.rate))], text, signal);
}

// ---------- flite ----------

export const FLITE = "flite:";
export const isFliteVoice = (voice: string) => voice.startsWith(FLITE);

let fliteListed: Promise<Voice[]> | undefined;
export function fliteVoices(): Promise<Voice[]> {
  // `flite -lv` is both the probe and the listing; --version exits nonzero on some builds.
  fliteListed ??= run("flite", ["-lv"], { timeout: 10_000 })
    .then(({ stdout }) => {
      const at = stdout.indexOf(":");
      return (at < 0 ? "" : stdout.slice(at + 1)).trim().split(/\s+/).filter(Boolean).map(
        (name): Voice => ({ ShortName: FLITE + name, Locale: "", Gender: "", FriendlyName: name }),
      );
    })
    .catch((error) => {
      fliteListed = undefined;
      // Not installed is an empty list; a flite that is there but fails to list is a failure.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    });
  return fliteListed;
}

async function fliteSynthesize(text: string, prosody: Prosody, signal?: AbortSignal): Promise<Buffer> {
  const out = scratch("wav");
  try {
    // flite has no rate flag; the voice's own duration is used as-is.
    await speakToFile("flite", ["-voice", prosody.voice.slice(FLITE.length), "-o", out], text, out, signal);
    return await readFile(out);
  } finally {
    remove(out);
  }
}

// ---------- custom command ($SPEAK_TO_ME_TTS_CMD / $TTS_CMD) ----------

export const CUSTOM = "custom:";
export const isCustomVoice = (voice: string) => voice.startsWith(CUSTOM);
export const CUSTOM_VOICE = CUSTOM + "default";

/** Split a command line on whitespace, honoring single and double quotes; no shell is ever involved. */
function splitCmd(line: string): string[] {
  const args: string[] = [];
  let cur = "";
  let quote: string | undefined;
  for (const ch of line.trim()) {
    if (quote) {
      if (ch === quote) quote = undefined;
      else cur += ch;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (/\s/.test(ch)) {
      if (cur) args.push(cur), (cur = "");
    } else cur += ch;
  }
  if (cur) args.push(cur);
  return args;
}

/** The user's own TTS command, e.g. SPEAK_TO_ME_TTS_CMD='piper --model voice.onnx --output_file {out}'. */
function customCmd(): string[] | undefined {
  const line = process.env.SPEAK_TO_ME_TTS_CMD ?? process.env.TTS_CMD;
  if (!line?.trim()) return undefined;
  const args = splitCmd(line);
  return args.length ? args : undefined;
}

/** The env is fixed for the worker's lifetime, so there is nothing to cache or re-probe. */
export function customVoices(): Promise<Voice[]> {
  return Promise.resolve(
    customCmd()
      ? [{ ShortName: CUSTOM_VOICE, Locale: "", Gender: "", FriendlyName: "Custom command (SPEAK_TO_ME_TTS_CMD)" }]
      : [],
  );
}

async function customSynthesize(text: string, prosody: Prosody, signal?: AbortSignal): Promise<Buffer> {
  const template = customCmd();
  if (!template) throw new Error("Set SPEAK_TO_ME_TTS_CMD (or TTS_CMD) to a command that writes WAV");
  const name = prosody.voice.slice(CUSTOM.length);
  const out = scratch("wav");
  const fill = (arg: string) =>
    arg
      .replaceAll("{out}", out)
      .replaceAll("{voice}", name)
      .replaceAll("{rate}", prosody.rate)
      .replaceAll("{text}", text);
  const args = template.map(fill);
  try {
    if (template.some((arg) => arg.includes("{out}"))) {
      // The command writes the WAV itself; the text still goes to stdin for engines that read it there.
      await speakToFile(args[0], args.slice(1), text, out, signal);
      return await readFile(out);
    }
    // No {out}: the command writes WAV to stdout.
    return await speakCapture(args[0], args.slice(1), text, signal);
  } finally {
    remove(out);
  }
}

// ---------- the front door ----------

/**
 * Every offline voice on this machine, each marked so the panel can keep them out of the online group,
 * and the engines whose list failed this time. An engine that is not installed lists nothing and has
 * not failed; one that failed may still have voices, so the panel neither saves the list as whole nor
 * takes its voices for gone.
 */
export async function offlineVoices(): Promise<{ voices: Voice[]; failed: OfflineEngine[] }> {
  const engines: OfflineEngine[] = ["win", "say", "pocket", "sherpa", "espeak", "flite", "custom"];
  const lists = await Promise.allSettled([windowsVoices(), sayVoices(), pocketVoices(), sherpaVoices(), espeakVoices(), fliteVoices(), customVoices()]);
  return {
    voices: lists.flatMap((list): Voice[] => (list.status === "fulfilled" ? list.value : [])).map((v) => ({ ...v, Offline: true })),
    failed: engines.filter((_, i) => lists[i].status === "rejected"),
  };
}

/** `isWindowsVoice` is kept for callers that only knew about SAPI; prefer this. */
export { isWindowsVoice };

/** One clip of offline speech as WAV. Throws the engine's own error when its program fails. */
export async function offlineSynthesize(text: string, prosody: Prosody, signal?: AbortSignal): Promise<Clip> {
  const voice = prosody.voice;
  const audio = isWindowsVoice(voice)
    ? await windowsSynthesize(text, prosody, signal)
    : isSayVoice(voice)
      ? await saySynthesize(text, prosody, signal)
      : isPocketVoice(voice)
        ? await pocketSynthesize(text, prosody, signal)
        : isSherpaVoice(voice)
          ? await sherpaSynthesize(text, prosody, signal)
          : isEspeakVoice(voice)
            ? await espeakSynthesize(text, prosody, signal)
            : isFliteVoice(voice)
              ? await fliteSynthesize(text, prosody, signal)
              : isCustomVoice(voice)
                ? await customSynthesize(text, prosody, signal)
                : (() => {
                    throw new Error(`Not an offline voice: ${voice}`);
                  })();
  return { audio, boundaries: [], format: "wav" };
}
