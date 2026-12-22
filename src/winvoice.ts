/**
 * Windows' own voices (offline), through System.Speech in PowerShell. Their ids are "win:" plus the
 * voice name, so they sit in the same voice list as Edge's. Speed and volume are mapped to SAPI's
 * scales; pitch is not supported by these voices.
 */
import { execFile } from "node:child_process";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const WIN = "win:";
export const isWindowsVoice = (voice: string) => voice.startsWith(WIN);

/** Values reach the script as environment variables, so nothing in them is parsed as PowerShell. `signal` ends it. */
const run = (script: string, env: Record<string, string> = {}, signal?: AbortSignal) =>
  new Promise<string>((resolve, reject) =>
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, ...env }, signal },
      (error, stdout, stderr) => (error ? reject(new Error(stderr.trim() || error.message)) : resolve(stdout)),
    ),
  );

export type WindowsVoice = { ShortName: string; Locale: string; Gender: string; FriendlyName: string };

let listed: Promise<WindowsVoice[]> | undefined;
export function windowsVoices(): Promise<WindowsVoice[]> {
  if (process.platform !== "win32") return Promise.resolve([]);
  listed ??= run(
    "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; " +
      "@($s.GetInstalledVoices() | Where-Object Enabled | ForEach-Object { $v = $_.VoiceInfo; " +
      "[pscustomobject]@{ Name = $v.Name; Locale = $v.Culture.Name; Gender = [string]$v.Gender } }) | ConvertTo-Json -Compress; $s.Dispose()",
  )
    .then((out) => {
      const raw = JSON.parse(out.trim() || "[]") as { Name: string; Locale: string; Gender: string }[] | { Name: string; Locale: string; Gender: string };
      return (Array.isArray(raw) ? raw : [raw]).map((v) => ({
        ShortName: WIN + v.Name,
        Locale: v.Locale,
        Gender: v.Gender,
        FriendlyName: v.Name.replace(/^Microsoft /, ""),
      }));
    })
    .catch((error) => {
      // A failed list is not an empty one: the panel keeps the saved Windows voices and asks again.
      listed = undefined;
      throw error;
    });
  return listed;
}

/** "+25%" -> SAPI rate (-10..10, where 10 is about 3x). */
function sapiRate(rate: string): number {
  const speed = Math.max(0.3, 1 + (Number.parseFloat(rate) || 0) / 100);
  return Math.max(-10, Math.min(10, Math.round((10 * Math.log(speed)) / Math.log(3))));
}
/** "-20%" -> SAPI volume (0..100). */
const sapiVolume = (volume: string) => Math.max(0, Math.min(100, Math.round(100 * (1 + (Number.parseFloat(volume) || 0) / 100))));

let n = 0;
/** Speaks `text` into a WAV file and returns its bytes. `signal` stops PowerShell; one already ended starts none. */
export async function windowsSynthesize(text: string, prosody: { voice: string; rate: string; volume: string }, signal?: AbortSignal): Promise<Buffer> {
  const base = join(tmpdir(), `speak-to-me-win-${process.pid}-${n++}`);
  const textFile = `${base}.txt`;
  const wavFile = `${base}.wav`;
  await writeFile(textFile, text, "utf8");
  try {
    signal?.throwIfAborted();
    await run(
      "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; " +
        "try { $s.SelectVoice($env:WS_VOICE); $s.Rate = [int]$env:WS_RATE; $s.Volume = [int]$env:WS_VOLUME; $s.SetOutputToWaveFile($env:WS_OUT); " +
        "$s.Speak([IO.File]::ReadAllText($env:WS_TEXT, [Text.Encoding]::UTF8)) } finally { $s.Dispose() }",
      {
        WS_TEXT: textFile,
        WS_VOICE: prosody.voice.slice(WIN.length),
        WS_RATE: String(sapiRate(prosody.rate)),
        WS_VOLUME: String(sapiVolume(prosody.volume)),
        WS_OUT: wavFile,
      },
      signal,
    );
    return await readFile(wavFile);
  } finally {
    // A stopped PowerShell holds the WAV file a moment longer on Windows: tried again until it lets go (Node retries only with `recursive`).
    for (const file of [textFile, wavFile]) rm(file, { force: true, recursive: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}
