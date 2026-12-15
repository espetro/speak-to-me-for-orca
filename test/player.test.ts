import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

process.env.TEMP = process.env.TMP = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "speak-to-me-test-"));
process.env.PATH = process.env.Path = ""; // no ffplay to be found by name
const background = await import("../src/background.ts");

test("reading ends when ffplay is not on PATH", async () => {
  const reply = { id: "chat:A:1", conversationId: "chat:A", at: 0, prompt: "Hi", fromAgent: false, answer: "Short.", full: "Short.", done: true, idle: true, ready: true };
  background.start({
    chats: async () => [], revisions: async () => new Map(), chatReplies: async () => [], lastAsked: async () => 0,
    pulse: async () => ({ conversationId: "chat:A", fingerprint: "" }), replies: async () => [reply],
    speak: async () => { throw new Error("unused"); },
    synth: async () => ({ audio: new Uint8Array(16), boundaries: [] }),
    log: () => {},
  });
  background.panelPulse(false, { autoRead: true, wanted: "current", include: "answer", rules: {}, voice: "en-US-AvaNeural", rate: "+0%", pitch: "+0Hz", volume: "+0%" } as never);
  try {
    await background.readLatest();
    assert.equal(background.readingNow(), true);
    for (let i = 0; i < 60 && background.readingNow(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(background.readingNow(), false);
  } finally {
    background.stop();
  }
});
