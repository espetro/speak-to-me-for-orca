import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import type { ServerConfig } from "../src/voices.ts";

// The worker loads the background reader, which keeps its settings in the temp folder.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "speak-to-me-test-"));
delete process.env.SPEAK_TO_ME_TTS_CMD;
delete process.env.TTS_CMD;

// Stand-in programs are shell scripts.
const posix = { skip: process.platform === "win32" && "the stand-ins are shell scripts" };

// say comes with macOS, so there it is never "not installed": with PATH emptied it cannot be run, and that is a failure.
const sayFails = process.platform === "darwin" ? ["say"] : [];

/** A folder of stand-in programs, each a shell script. */
function programs(scripts: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "speak-to-me-bin-"));
  for (const [name, body] of Object.entries(scripts)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}

/** Runs `work` with these environment variables, then puts them back. */
async function withEnv(env: Record<string, string | undefined>, work: () => Promise<void>) {
  const before = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(env)) value === undefined ? delete process.env[key] : (process.env[key] = value);
  try {
    await work();
  } finally {
    for (const [key, value] of Object.entries(before)) value === undefined ? delete process.env[key] : (process.env[key] = value);
  }
}

/** Runs `work` as if on another system: the engines ask process.platform on every list. */
async function asPlatform(platform: NodeJS.Platform, work: () => Promise<void>) {
  const real = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...real, value: platform });
  try {
    await work();
  } finally {
    Object.defineProperty(process, "platform", real);
  }
}

const waitFor = async (ok: () => boolean, ms = 5_000) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await new Promise((resolve) => setTimeout(resolve, 20));
};

const ava = { ShortName: "en-US-AvaNeural", Locale: "en-US", Gender: "Female" };
const sonia = { ShortName: "en-GB-SoniaNeural", Locale: "en-GB", Gender: "Female" };
const david = { ShortName: "win:Microsoft David Desktop", Locale: "en-US", Gender: "", Offline: true };
const zira = { ShortName: "win:Microsoft Zira Desktop", Locale: "en-US", Gender: "", Offline: true };
const alex = { ShortName: "say:Alex", Locale: "en-US", Gender: "", Offline: true };
const server = { ShortName: "api:alloy", Locale: "", Gender: "", FriendlyName: "alloy (server)" };

// ---------- F1: a voice list that came only in part ----------

test("an engine whose voice list fails is told apart from one that is not installed", posix, async () => {
  const { offlineVoices } = await import("../src/engines.ts");
  const empty = mkdtempSync(join(tmpdir(), "speak-to-me-bin-"));
  // flite is there but its listing fails; Windows' PowerShell is there but its listing fails.
  const failing = programs({ flite: "exit 3", "powershell.exe": "echo broken >&2; exit 1" });
  await withEnv({ PATH: `${failing}${delimiter}${empty}` }, async () => {
    const { voices, failed } = await offlineVoices();
    assert.ok(Array.isArray(voices));
    assert.deepEqual(failed, [...sayFails, "flite"]);
    await asPlatform("win32", async () => {
      assert.deepEqual((await offlineVoices()).failed, ["win", "flite"]);
    });
  });
  // Not installed at all: an empty list, and nothing failed (but say on macOS).
  await withEnv({ PATH: empty }, async () => {
    const { voices, failed } = await offlineVoices();
    assert.deepEqual(voices, []);
    assert.deepEqual(failed, sayFails);
  });
});

test("the worker answers the voices with the lists that did not come", posix, async () => {
  const { net } = await import("../src/tts.ts");
  const { voices } = await import("../src/worker.ts");
  const empty = mkdtempSync(join(tmpdir(), "speak-to-me-bin-"));
  const failing = programs({ flite: "exit 3" });
  const realFetch = net.fetch;
  try {
    // Microsoft unreachable and flite's listing failing; the custom command still lists its voice.
    net.fetch = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    await withEnv({ PATH: `${failing}${delimiter}${empty}`, SPEAK_TO_ME_TTS_CMD: "piper {out}" }, async () => {
      const answer = await voices();
      assert.deepEqual(answer.voices.map((v) => v.ShortName), ["custom:default"]);
      assert.deepEqual(answer.failed, ["edge", ...sayFails, "flite"]);
    });
    // Everything came: nothing failed (but say on macOS).
    net.fetch = (async () => new Response(JSON.stringify([ava]))) as typeof fetch;
    await withEnv({ PATH: empty }, async () => {
      const answer = await voices();
      assert.deepEqual(answer.voices.map((v) => v.ShortName), [ava.ShortName]);
      assert.deepEqual(answer.failed, sayFails);
    });
  } finally {
    net.fetch = realFetch;
  }
});

test("a list with an offline engine missing is not saved as whole, and keeps that engine's saved voices", async () => {
  const { freshVoices } = await import("../src/voices.ts");
  // The Windows list failed this time; Edge and say came.
  const partial = freshVoices([ava, alex], [ava, david, alex], david.ShortName, ["win"]);
  assert.equal(partial.complete, false, "asked for again next time");
  assert.ok(partial.voices.some((v) => v.ShortName === david.ShortName), "the saved Windows voice stays listed");
  // The same list with nothing failed: whole, and the Windows voice is really gone (no engine there).
  const whole = freshVoices([ava, alex], [ava, david, alex], david.ShortName, []);
  assert.equal(whole.complete, true);
  assert.ok(!whole.voices.some((v) => v.ShortName === david.ShortName));
});

test("a voice hidden by a failed list is not swapped; a voice really gone still is", async () => {
  const { replacementVoice } = await import("../src/voices.ts");
  const saved = [david];
  assert.equal(replacementVoice([ava, zira], david.ShortName, "", saved, ["win"]), undefined, "the Windows list failed: David is kept");
  assert.equal(replacementVoice([ava, zira], david.ShortName, "", saved, ["say"]), zira.ShortName, "another engine failed: David is gone");
  assert.equal(replacementVoice([ava, zira], david.ShortName, "", saved, []), zira.ShortName, "the list came: David is gone");
  // An Edge voice not in the saved online list, read while Microsoft could not be reached.
  assert.equal(replacementVoice([sonia, ava], "en-US-JennyNeural", "", [], ["edge"]), undefined);
  assert.equal(replacementVoice([sonia, ava], "en-US-JennyNeural", "", [], []), ava.ShortName);
});

// ---------- F2: which list the warning names ----------

test("the voice list warning names the list that did not come, and only for the voice in use", async () => {
  const { freshVoices, VOICES_WARNING } = await import("../src/voices.ts");
  // A server voice: no word about the online or this computer's voices, whatever failed.
  assert.equal(freshVoices([alex], [], server.ShortName).warn, false);
  assert.equal(freshVoices([alex], [], server.ShortName, ["edge", "say"]).warn, false);
  assert.equal(freshVoices([ava], [], server.ShortName, ["win"]).warn, false);
  // This computer's list failed for a voice of this computer: it is named, not the online voices.
  const local = freshVoices([ava], [], david.ShortName, ["win"]);
  assert.equal(local.warn, true);
  assert.equal(local.missing, "offline");
  assert.match(VOICES_WARNING.offline, /this computer/);
  assert.doesNotMatch(VOICES_WARNING.offline, /online/i);
  // The online list failed for an online voice: the online voices are named.
  const online = freshVoices([alex], [ava], ava.ShortName, ["edge"]);
  assert.equal(online.missing, "edge");
  assert.match(VOICES_WARNING.edge, /online voices/);
  // A list the voice in use does not come from: no word.
  assert.equal(freshVoices([ava, alex], [], ava.ShortName, ["win"]).warn, false);
  assert.equal(freshVoices([alex], [ava], alex.ShortName, ["edge"]).warn, false);
});

// ---------- F3: temp files of a stopped engine ----------

/** Whether this system lets a test mount a tmpfs: a busy mount point stands in for a file Windows still holds. */
function canMount(): boolean {
  if (process.platform !== "linux") return false;
  const dir = mkdtempSync(join(tmpdir(), "speak-to-me-mount-"));
  try {
    execFileSync("mount", ["-t", "tmpfs", "none", dir], { stdio: "ignore" });
    execFileSync("umount", [dir], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a temp file that cannot be removed at once is removed once it is let go, without holding up the reading", { skip: !canMount() && "needs Linux and the right to mount a tmpfs" }, async () => {
  const { offlineSynthesize } = await import("../src/engines.ts");
  const scratch = mkdtempSync(join(tmpdir(), "speak-to-me-scratch-"));
  // The engine leaves its output busy (a mount point: one delete fails with EBUSY) and lets go 400 ms later,
  // like a stopped engine that still holds its WAV on Windows. Nothing is read from it, so the reading fails.
  const bin = programs({ engine: 'mkdir "$1" && mount -t tmpfs none "$1" || exit 1\n( sleep 0.4; umount "$1" ) >/dev/null 2>&1 &\nexit 0' });
  await withEnv({ TMPDIR: scratch, TMP: scratch, TEMP: scratch, SPEAK_TO_ME_TTS_CMD: `${join(bin, "engine")} {out}` }, async () => {
    const started = Date.now();
    await assert.rejects(offlineSynthesize("Hello.", { voice: "custom:default", rate: "+0%", pitch: "+0Hz", volume: "+0%" }));
    assert.ok(Date.now() - started < 400, "the reading did not wait for the file to be let go");
    assert.equal(readdirSync(scratch).length, 1, "still held right after");
    await waitFor(() => readdirSync(scratch).length === 0);
    assert.deepEqual(readdirSync(scratch), [], "removed once let go");
  });
});

test("a temp output a single delete cannot remove is still removed", posix, async () => {
  const { offlineSynthesize } = await import("../src/engines.ts");
  const scratch = mkdtempSync(join(tmpdir(), "speak-to-me-scratch-"));
  // The engine leaves a folder where its WAV should be: a single unlink fails on it.
  const bin = programs({ engine: 'mkdir "$1" && : > "$1/part"' });
  await withEnv({ TMPDIR: scratch, TMP: scratch, TEMP: scratch, SPEAK_TO_ME_TTS_CMD: `${join(bin, "engine")} {out}` }, async () => {
    await assert.rejects(offlineSynthesize("Hello.", { voice: "custom:default", rate: "+0%", pitch: "+0Hz", volume: "+0%" }));
    await waitFor(() => readdirSync(scratch).length === 0, 2_000);
    assert.deepEqual(readdirSync(scratch), []);
  });
});

// ---------- F4: a voice saved under an old model ----------

test("with the voice box empty, a voice saved under the model used before is not sent as a voice", async (t) => {
  const { serverSynthesize } = await import("../src/servervoice.ts");
  const { withModel } = await import("../src/voices.ts");
  const { createServer } = await import("node:http");
  const bodies: Record<string, unknown>[] = [];
  const http = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      bodies.push(JSON.parse(body));
      res.writeHead(200, { "content-type": "audio/wav" });
      res.end(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]));
    });
  });
  await new Promise<void>((r) => http.listen(0, r));
  const { port } = http.address() as { port: number };
  t.after(() => http.close());
  const url = `http://localhost:${port}`;
  // Only a model was set ("api:kokoro" saved), then the panel changed the model.
  const config: ServerConfig = withModel({ url, model: "kokoro", voice: "" }, "kokoro-v2");
  assert.equal(config.model, "kokoro-v2");
  const say = (voice: string, server: object) => serverSynthesize("hi", { voice, rate: "+0%", server } as never);
  await say("api:kokoro", config);
  assert.equal(bodies[0].model, "kokoro-v2");
  assert.equal("voice" in bodies[0], false, "the old model is not sent as a voice");
  await say("api:kokoro-v2", config);
  assert.equal("voice" in bodies[1], false, "nor the current one");
  // A voice written in its box is sent, even one named like an old model.
  await say("api:af_bella", { ...config, voice: "af_bella" });
  assert.equal(bodies[2].voice, "af_bella");
  await say("api:kokoro", { ...config, voice: "kokoro" });
  assert.equal(bodies[3].voice, "kokoro");
  // A bot's saved server voice that is no model is still sent with the box empty.
  await say("api:af_sky", config);
  assert.equal(bodies[4].voice, "af_sky");
  // Changing the model twice keeps both old names; setting the same model again adds nothing.
  assert.deepEqual(withModel(withModel(config, "tts-1"), "tts-1").oldModels, ["kokoro", "kokoro-v2"]);
});
