import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { Reply } from "../src/replies.ts";

// The module keeps its settings in the temp folder; point it at an empty one before loading it.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "speak-to-me-test-"));
const background = await import("../src/background.ts");

const reply = (chat: string, id: string): Reply => ({
  id: `chat:${chat}:${id}`, conversationId: `chat:${chat}`, at: 0, prompt: "Hi", fromAgent: false,
  answer: `Answer in ${chat}.`, full: `Answer in ${chat}.`, done: true, idle: true, ready: true,
} as Reply);

test("only a new message in the chat being read stops the reading", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const revisions = new Map([["A", "1"], ["B", "1"]]);
  const asked: Record<string, number> = { A: 1, B: 1 };
  const replies: Record<string, Reply[]> = { A: [], B: [reply("B", "1")] };
  let speech: "fails" | "keeps going" = "fails";
  const spoken: string[] = [];
  background.start({
    chats: async () => ["A", "B"].map((id) => ({ id: `chat:${id}`, epoch: "e", title: id })),
    revisions: async () => new Map(revisions),
    chatReplies: async (id) => replies[id],
    lastAsked: async (id) => asked[id],
    pulse: async () => ({ conversationId: "chat:B", fingerprint: "" }),
    replies: async () => replies.B,
    speak: () => new Promise(() => {}),
    synth: (text) => {
      spoken.push(text);
      return speech === "fails" ? Promise.reject(new Error("offline")) : new Promise(() => {});
    },
    log: () => {},
  });
  background.panelPulse(false, { autoRead: true, wanted: "current", include: "answer", rules: {}, voice: "en-US-AvaNeural", rate: "+0%", pitch: "+0Hz", volume: "+0%" } as never);
  const write = (id: string) => (revisions.set(id, `${revisions.get(id)}+`), (asked[id] += 1));
  try {
    await run(2);
    // Chat A's reply is read automatically and ends.
    replies.A = [reply("A", "1")];
    revisions.set("A", "2");
    await run(6);
    assert.ok(spoken.some((text) => text.includes("Answer in A")));
    assert.equal(background.readingNow(), false);

    // Chat B is then read with the shortcut: writing in A leaves it playing.
    speech = "keeps going";
    await background.readLatest();
    assert.equal(background.readingNow(), true);
    write("A");
    await run(2);
    assert.equal(background.readingNow(), true);
    background.stopReading();

    // A reply being read automatically still stops when the person writes in its chat.
    replies.A = [reply("A", "1"), reply("A", "2")];
    revisions.set("A", "9");
    await run(6);
    assert.equal(background.readingNow(), true);
    write("B");
    await run(2);
    assert.equal(background.readingNow(), true);
    write("A");
    await run(1);
    assert.equal(background.readingNow(), false);
  } finally {
    background.stop();
    mock.timers.reset();
  }
});
