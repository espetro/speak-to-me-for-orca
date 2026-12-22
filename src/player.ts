/**
 * Playback, abstracted behind one interface so the reader does not care which program makes the
 * sound: ffplay reading a pipe (Windows, Linux), afplay reading temp files (macOS), or a fixture
 * in tests. Everything arrives already encoded — MP3 from the speech service, WAV from an offline
 * voice — and `format` tells the pipe player which demuxer to use.
 *
 * Two shapes cover every caller:
 *   - `createPlayer` returns a `Player`: `write` accepts encoded chunks in order, `end` resolves
 *     once the last of them has sounded, `stop` cuts it off. Used for a whole reply's pieces.
 *   - `playOnce` plays one buffer to its end (trimmed to `seconds` when known). Used for short
 *     notices and for offline voices, which are synthesized a chunk at a time.
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type AudioFormat = "mp3" | "wav";

export interface Player {
  write(chunk: Buffer): void;
  /** Resolves when everything written has played; rejects with PlayerError on failure. */
  end(): Promise<void>;
  stop(): void;
}

/** `heard`: some of it may have been heard, so it is not said again by itself. `missing`: the player itself is not there. */
export class PlayerError extends Error {
  heard: boolean;
  missing: boolean;
  constructor(message: string, heard: boolean, missing = false) {
    super(message);
    this.heard = heard;
    this.missing = missing;
  }
}

/** afplay says nothing about its progress; ending sooner than this after it started, it had not begun to sound. */
const SILENT_MS = 400;
/**
 * Whether a player has begun to sound. Only ffplay prints a clock ("nan" until then, then the
 * seconds played); the others are judged by how long they have been running.
 */
function soundOf(child: ChildProcess, clocked: boolean): () => boolean {
  if (!clocked) {
    const since = performance.now();
    return () => performance.now() - since > SILENT_MS;
  }
  let sounded = false;
  child.stderr?.on("data", (chunk) => (sounded ||= /(?:^|[\r\n])\s*\d+\.\d+ /.test(String(chunk))));
  return () => sounded;
}
/** Why a player that ended by itself failed, if it did. Without a sound device ffplay ends as if all went well, its clock never started. */
function failure(child: ChildProcess, code: number | null, sounded: boolean, heardBefore: boolean, clocked: boolean): PlayerError | undefined {
  if (code) return new PlayerError(`the player stopped with an error (${code})`, heardBefore || sounded);
  if (clocked && !sounded) return new PlayerError("no sound came out, check the sound device", heardBefore);
}

const MAC = process.platform === "darwin";
const LINUX = process.platform === "linux";
const FFPLAY = ["ffplay", "C:\\ffmpeg\\bin\\ffplay.exe"];
/**
 * Linux audio players that need no ffmpeg; tried for one-file WAV playback when ffplay is absent. None
 * of them is known to decode MP3 (aplay plays it as noise), so MP3 is left to ffplay alone.
 */
const LINUX_PLAYERS = ["paplay", "aplay", "pw-play"];
const FFMPEG_FORMAT: Record<AudioFormat, string> = { mp3: "mp3", wav: "wav" };

function ffplayArgs(format: AudioFormat, input: string, seconds?: number): string[] {
  return ["-nodisp", "-autoexit", "-loglevel", "quiet", "-stats", "-probesize", "32", "-analyzeduration", "0", ...(input === "pipe:0" ? ["-f", FFMPEG_FORMAT[format]] : []), ...(seconds ? ["-t", seconds.toFixed(2)] : []), input];
}

/** ffplay fed on stdin: one process for the whole reply, so no player starts between pieces. */
function pipePlayer(format: AudioFormat, signal: AbortSignal): Player {
  const args = ffplayArgs(format, "pipe:0");
  const pending: Buffer[] = [];
  let exe = 0;
  let ended = false;
  let spawned = false;
  let p: ChildProcess;
  let finished!: () => void;
  let failed!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => ((finished = resolve), (failed = reject)));
  done.catch(() => {}); // reported by end()
  const start = () => {
    const child = spawn(FFPLAY[exe], args, { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
    p = child;
    const sounded = soundOf(child, true);
    child.stdin?.on("error", () => {});
    // "spawn", not "close": once it exists its stdin took everything written so far, so nothing
    // needs replaying to a fallback binary. pending only holds what a never-started child lost.
    child.on("spawn", () => {
      spawned = true;
      pending.length = 0;
    });
    // "close", not "exit": by then everything it printed has been read.
    child.on("close", (code) => {
      if (child.pid === undefined) return; // it never started: see "error"
      const error = signal.aborted ? undefined : failure(child, code, sounded(), false, true);
      error ? failed(error) : finished();
    });
    child.on("error", () => {
      if (child.pid !== undefined) return; // it did start
      if (signal.aborted) return finished();
      if (++exe >= FFPLAY.length) return failed(new PlayerError("ffplay was not found", false, true));
      // "ffplay" not on PATH: try the full path once, with what was written so far.
      start();
      for (const b of pending) p.stdin?.write(b);
      if (ended) p.stdin?.end();
    });
  };
  start();
  const onAbort = () => p?.kill();
  signal.addEventListener("abort", onAbort, { once: true });
  return {
    write(b: Buffer) {
      if (!spawned) pending.push(b);
      p?.stdin?.write(b);
    },
    end: () => {
      ended = true;
      p?.stdin?.end();
      return done.finally(() => signal.removeEventListener("abort", onAbort));
    },
    stop: () => p?.kill(),
  };
}

/**
 * afplay reads no stream: what came in during one file plays as the next. Each piece is a whole
 * encoded clip (an MP3 part or an offline engine's WAV) and plays on its own — concatenating WAVs
 * under no common header plays only the first (afplay, paplay) or stops ffplay at the first RIFF.
 * `play` is injectable so tests can watch the pieces.
 */
export function filePlayer(format: AudioFormat, signal: AbortSignal, play: typeof playOnce = playOnce): Player {
  const waiting: Buffer[] = [];
  let heardSome = false;
  let played = Promise.resolve();
  const ext = format;
  return {
    write(b: Buffer) {
      waiting.push(b);
      played = played.then(async () => {
        while (!signal.aborted && waiting.length) {
          await play(waiting.shift()!, undefined, signal, ext, heardSome);
          heardSome = true;
        }
      });
      played.catch(() => {}); // reported by end()
    },
    end: () => played,
    stop: () => {
      waiting.length = 0;
    },
  };
}

type Candidate = { exe: string; args: string[]; clocked: boolean };

/**
 * Plays one encoded buffer to its end. `seconds` trims it (used for the trailing-silence cut on
 * Edge MP3s); `heardBefore` marks clips after the first so a mid-reply failure still counts as
 * partially heard. ffplay goes first; on Linux the system players follow for WAV, so a machine
 * without ffmpeg still makes sound for the offline engines' WAV files. An online voice's MP3 there
 * makes no sound at all and says to install ffmpeg.
 */
export async function playOnce(audio: Buffer, seconds: number | undefined, signal: AbortSignal, format: AudioFormat = "mp3", heardBefore = false): Promise<void> {
  const file = join(tmpdir(), `speak-to-me-${randomUUID()}.${format}`);
  const ffArgs = [...(MAC ? [] : ["-nodisp", "-autoexit", "-loglevel", "quiet", "-stats"]), ...(seconds ? ["-t", seconds.toFixed(2)] : []), file];
  const candidates: Candidate[] = MAC
    ? [{ exe: "/usr/bin/afplay", args: [file], clocked: false }]
    : [
        ...FFPLAY.map((exe) => ({ exe, args: ffArgs, clocked: true })),
        ...(LINUX && format === "wav" ? LINUX_PLAYERS.map((exe) => ({ exe, args: [file], clocked: false })) : []),
      ];
  try {
    await writeFile(file, audio, { mode: 0o600, flag: "wx" }); // only its owner can read it
    for (const { exe, args, clocked } of candidates) {
      if (signal.aborted) return; // stopped while the file was written
      const ok = await new Promise<boolean>((resolve, reject) => {
        const p = spawn(exe, args, { windowsHide: true, stdio: ["ignore", "ignore", clocked ? "pipe" : "ignore"] });
        const sounded = soundOf(p, clocked);
        const onAbort = () => p.kill();
        signal.addEventListener("abort", onAbort, { once: true });
        p.on("error", () => resolve(false));
        p.on("close", (code) => {
          signal.removeEventListener("abort", onAbort);
          const error = signal.aborted ? undefined : failure(p, code, sounded(), heardBefore, clocked);
          error ? reject(error) : resolve(true);
        });
      });
      if (ok) return;
    }
    if (LINUX && format === "mp3") throw new PlayerError("ffplay was not found: install ffmpeg to hear the online voices", heardBefore, true);
    throw new PlayerError(`${MAC ? "afplay" : "ffplay or a system audio player"} was not found`, heardBefore, true);
  } finally {
    unlink(file).catch(() => {});
  }
}

let ffplayThere: boolean | undefined;
/** ffplay on PATH, probed once; the full Windows path is not worth a spawnSync on Linux. */
function hasFfplay(): boolean {
  if (ffplayThere === undefined) {
    try {
      ffplayThere = spawnSync("ffplay", ["-version"], { stdio: "ignore", timeout: 5_000 }).status === 0;
    } catch {
      ffplayThere = false;
    }
  }
  return ffplayThere;
}

/**
 * The player for this machine. MP3 pieces concatenate legally, so they stream into one ffplay
 * pipe where it exists (Windows, Linux); WAV pieces do not, so they play one file at a time on
 * every platform — through ffplay where it is installed, afplay on a Mac, or a system player on
 * a Linux without ffmpeg. `platform` is a parameter so tests can drive either path.
 */
export function createPlayer(format: AudioFormat, signal: AbortSignal, platform: NodeJS.Platform = process.platform): Player {
  if (format === "wav" || platform === "darwin" || (platform === "linux" && !hasFfplay())) return filePlayer(format, signal);
  return pipePlayer(format, signal);
}

/** Records chunks instead of playing them; `end` resolves at once unless `failWith` was set. */
export function fixturePlayer(failWith?: Error) {
  const chunks: Buffer[] = [];
  let stopped = false;
  const player: Player & { chunks: Buffer[]; stopped: () => boolean } = {
    chunks,
    stopped: () => stopped,
    write(b: Buffer) {
      chunks.push(b);
    },
    end: () => (failWith ? Promise.reject(failWith) : Promise.resolve()),
    stop: () => {
      stopped = true;
    },
  };
  return player;
}
