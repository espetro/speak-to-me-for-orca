import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// The worker loads the background reader, which keeps its settings in the temp folder.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "speak-to-me-test-"));
delete process.env.SPEAK_TO_ME_TTS_CMD;
delete process.env.TTS_CMD;
const { speak } = await import("../src/worker.ts");

/** A TTS server that answers "slow" after `delay` ms and everything else at once. */
async function tts(t: { after: (fn: () => void) => void }, delay: number) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const answer = () => {
        res.writeHead(200, { "content-type": "audio/wav" });
        res.end(new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]));
      };
      if (JSON.parse(body).input === "slow") setTimeout(answer, delay);
      else answer();
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  t.after(() => server.close());
  return `http://localhost:${(server.address() as { port: number }).port}`;
}

const input = (text: string, voice: string, url: string) => ({ text, voice, rate: "+0%", pitch: "+0Hz", volume: "+0%", server: { url, voice: "alloy" } });

test("a slow server voice does not hold up the next server request", async (t) => {
  const url = await tts(t, 1_500);
  const done: string[] = [];
  const slow = speak(input("slow", "api:alloy", url)).then(() => done.push("slow"));
  const fast = speak(input("fast", "api:alloy", url)).then(() => done.push("fast"));
  await Promise.all([slow, fast]);
  assert.deepEqual(done, ["fast", "slow"]);
});

test("a slow server voice does not hold up offline voices", async (t) => {
  const url = await tts(t, 1_500);
  const done: string[] = [];
  const slow = speak(input("slow", "api:alloy", url)).then(() => done.push("server"));
  // A custom offline engine with no command set fails at once, once its turn comes.
  const offline = speak(input("hello", "custom:any", url)).then(
    () => done.push("offline"),
    () => done.push("offline"),
  );
  await Promise.all([slow, offline]);
  assert.deepEqual(done, ["offline", "server"]);
});

test("the background reader's speech ends with its signal", async (t) => {
  const { synth } = await import("../src/worker.ts");
  let asked = 0;
  const server = createServer((_req, res) => {
    asked++;
    res.writeHead(200, { "content-type": "audio/wav" });
    res.end(new Uint8Array([0x52, 0x49, 0x46, 0x46]));
  });
  await new Promise<void>((r) => server.listen(0, r));
  t.after(() => server.close());
  const url = `http://localhost:${(server.address() as { port: number }).port}`;
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(synth("hello", input("hello", "api:alloy", url), stopped.signal), /cancelled/);
  assert.equal(asked, 0, "nothing was sent for a reading already stopped");
});
