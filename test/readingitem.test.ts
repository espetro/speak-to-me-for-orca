import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { mock, test } from "node:test";
import type { Reply } from "../src/replies.ts";

// The module keeps its settings in the temp folder; point it at an empty one before loading it.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "speak-to-me-test-"));
const background = await import("../src/background.ts");

const prefs = { autoRead: true, wanted: "current", include: "answer", notes: false, rules: {}, voice: "en-US-AvaNeural", rate: "+0%", pitch: "+0Hz", volume: "+0%" } as never;

// A stand-in for ffplay that takes the whole reply, shows its clock as having played, and ends: the reading finishes.
test("a question read to its end is not read again when the panel plays its reply during a spoken note", { skip: process.platform === "win32" && "the stand-in player is a shell script" }, async () => {
  const folder = mkdtempSync(join(tmpdir(), "speak-to-me-player-"));
  writeFileSync(join(folder, "ffplay"), `#!/bin/sh\ncat >/dev/null\nprintf '   0.10 M-A: 0.000\\r' >&2\nexit 0\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${folder}${delimiter}${path}`;
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 90_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const ended = async () => {
    for (let i = 0; i < 100 && background.readingNow(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
  };
  let revision = 1;
  let replies: Reply[] = [];
  const spoken: string[] = [];
  const notes: (() => void)[] = [];
  background.start({
    chats: async () => [{ id: "chat:RI", epoch: "e", title: "RI" }],
    revisions: async () => new Map([["RI", String(revision)]]),
    chatReplies: async () => replies,
    lastAsked: async () => 1,
    pulse: async () => ({ conversationId: "chat:RI", fingerprint: "" }),
    replies: async () => replies,
    // The spoken on/off note ends only when the test says so; it fails, which ends it as quietly as a sound would.
    speak: () => new Promise((_, reject) => void notes.push(() => reject(new Error("done")))),
    synth: (text) => (spoken.push(text), Promise.resolve({ audio: new Uint8Array([1, 2, 3]), boundaries: [], format: "wav" as const })),
    log: () => {},
  });
  background.panelPulse(false, prefs);
  const asked = () => spoken.filter((s) => s.includes("Shall I go on")).length;
  try {
    await run(2);
    replies = [{ id: "chat:RI:1", conversationId: "chat:RI", at: 0, prompt: "Hi", fromAgent: false, answer: "", full: "", done: false, idle: false, ready: false, interrupts: ["Shall I go on?"] } as Reply];
    revision++;
    await run(2);
    await ended();
    assert.equal(asked(), 1);
    assert.equal(background.readingNow(), false, "the question was read to its end");
    // Reading aloud is turned off and on again; "Speak to Me on." is still being said when the panel plays that reply.
    void background.toggleMuted();
    await run(1);
    void background.toggleMuted();
    await run(1);
    assert.equal(notes.length, 2, "both notes are being said");
    assert.equal(background.readingNow(), true);
    background.panelPlays("chat:RI:1", true, true, "chat:RI");
    await run(2);
    for (const end of notes) end();
    background.panelPlays(undefined);
    await run(3);
    await ended();
    assert.equal(asked(), 1, JSON.stringify(spoken));
  } finally {
    background.panelPlays(undefined);
    background.stop();
    mock.timers.reset();
    process.env.PATH = path;
  }
});
