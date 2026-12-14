import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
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

const prefs = { autoRead: true, wanted: "current", include: "answer", rules: {}, voice: "en-US-AvaNeural", rate: "+0%", pitch: "+0Hz", volume: "+0%" } as never;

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
  background.panelPulse(false, prefs);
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

test("a failed lookup is tried again, and turning reading off during one stops it", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 2_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const revisions = new Map([["C", "1"], ["D", "1"]]);
  const asked: Record<string, number> = { C: 1, D: 1 };
  const replies: Record<string, Reply[]> = { C: [], D: [] };
  const looked: Record<string, number> = { C: 0, D: 0 };
  const spoken: string[] = [];
  let broken = "";
  let duringPulse = () => {};
  let epoch = "e";
  background.start({
    chats: async () => ["C", "D"].map((id) => ({ id: `chat:${id}`, epoch, title: id })),
    revisions: async () => new Map(revisions),
    chatReplies: async (id) => {
      looked[id]++;
      if (broken === id) throw new Error("database is locked");
      return replies[id];
    },
    lastAsked: async (id) => {
      if (broken === `asked ${id}`) throw new Error("database is locked");
      return asked[id];
    },
    pulse: async () => {
      duringPulse();
      if (broken === "pulse") throw new Error("database is locked");
      return { conversationId: "chat:C", fingerprint: "" };
    },
    replies: async () => replies.C,
    speak: () => new Promise(() => {}),
    synth: (text) => (spoken.push(text), new Promise(() => {})),
    log: () => {},
  });
  background.panelPulse(false, prefs);
  const answer = (chat: string, id: string) => {
    replies[chat] = [...replies[chat], { ...reply(chat, id), answer: `Answer ${chat}${id}.` }];
    revisions.set(chat, `${revisions.get(chat)}+`);
  };
  const heard = (text: string) => spoken.some((s) => s.includes(text));
  try {
    await run(7);

    // The lookup fails right after the reply arrives. Another chat's reply is still read.
    broken = "C";
    answer("C", "1");
    answer("D", "1");
    await run(6);
    assert.ok(heard("Answer D1") && !heard("Answer C1"));
    background.stopReading();
    broken = "";
    await run(6);
    assert.ok(heard("Answer C1"));
    background.stopReading();

    // The last lookup before reading fails: the reply stays in line.
    broken = "pulse";
    answer("C", "2");
    await run(6);
    assert.ok(!heard("Answer C2"));
    broken = "";
    await run(5);
    assert.ok(heard("Answer C2"));
    background.stopReading();

    // A chat whose lookups keep failing does not hold up another chat's reply.
    broken = "asked C";
    answer("C", "5");
    await run(1);
    answer("D", "5");
    await run(8);
    assert.ok(heard("Answer D5") && !heard("Answer C5"));
    background.stopReading();
    broken = "";
    await run(5);
    assert.ok(heard("Answer C5"));
    background.stopReading();

    // The person writes again during a lookup that fails: the retry does not read the old reply.
    broken = "pulse";
    duringPulse = () => (asked.C = 1.5);
    answer("C", "6");
    await run(6);
    broken = "";
    duringPulse = () => {};
    await run(6);
    assert.ok(!heard("Answer C6"));

    // Read with the shortcut while it waits in line: it is not read a second time.
    broken = "asked C";
    answer("C", "7");
    await run(4);
    broken = "";
    await background.readLatest();
    await run(1);
    background.stopReading();
    await run(6);
    assert.equal(spoken.filter((s) => s.includes("Answer C7")).length, 1);

    // The shortcut reads the answer only: a note that waits is still read, unless the full text was read.
    for (const [id, include, times] of [["n", "answer", 1], ["f", "full", 0]] as const) {
      background.panelPulse(false, { ...(prefs as object), include } as never);
      broken = "pulse";
      replies.C = [...replies.C, { ...reply("C", id), answer: `Answer C${id}.`, full: "All of it.", notes: [`Note C${id}.`] } as Reply];
      revisions.set("C", `note ${id}`);
      await run(2);
      broken = "";
      await background.readLatest();
      await run(1);
      background.stopReading();
      await run(6);
      background.stopReading();
      assert.equal(spoken.filter((s) => s.includes(`Note C${id}`)).length, times);
      await run(4);
      background.stopReading();
    }
    background.panelPulse(false, prefs);

    // The session is started over while a note waits: the note is not read.
    broken = "pulse";
    replies.C = [...replies.C, { ...reply("C", "8"), answer: "", done: false, notes: ["Note C8."] } as Reply];
    revisions.set("C", "note");
    await run(4);
    epoch = "e2";
    await run(6);
    broken = "";
    await run(6);
    assert.ok(!heard("Note C8"));

    // The person writes again while the reply is being looked up.
    duringPulse = () => (asked.C = 2);
    answer("C", "3");
    await run(6);
    assert.ok(!heard("Answer C3"));

    // Reading is turned off while the reply is being looked up.
    duringPulse = () => void background.setMuted(true);
    answer("C", "4");
    await run(6);
    assert.ok(!heard("Answer C4"));
    assert.equal(background.readingNow(), false);
    duringPulse = () => {};
    await background.setMuted(false);

    // A chat that stopped without a final answer is not looked up again until it changes.
    replies.D = [...replies.D, { ...reply("D", "2"), ready: false }];
    revisions.set("D", "stopped");
    await run(2);
    const before = looked.D;
    await run(5);
    assert.equal(looked.D, before);
  } finally {
    background.stop();
    mock.timers.reset();
  }
});

test("skipping stops only the reply being read, and the next one waiting is read", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 3_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const revisions = new Map([["E", "1"], ["F", "1"]]);
  const replies: Record<string, Reply[]> = { E: [], F: [] };
  const spoken: string[] = [];
  background.start({
    chats: async () => ["E", "F"].map((id) => ({ id: `chat:${id}`, epoch: "e", title: id })),
    revisions: async () => new Map(revisions),
    chatReplies: async (id) => replies[id],
    lastAsked: async () => 1,
    pulse: async () => ({ conversationId: null, fingerprint: "" }),
    replies: async () => [],
    speak: () => new Promise(() => {}),
    synth: (text) => (spoken.push(text), new Promise(() => {})),
    log: () => {},
  });
  background.panelPulse(false, prefs);
  try {
    await run(2);
    background.skip(); // nothing is being read: nothing happens
    assert.equal(background.readingNow(), false);
    for (const id of ["E", "F"]) (replies[id] = [reply(id, "1")]), revisions.set(id, "2");
    await run(6);
    assert.ok(spoken.some((text) => text.includes("Answer in E")));
    assert.ok(!spoken.some((text) => text.includes("Answer in F")));
    background.skip();
    assert.equal(background.readingNow(), false);
    await run(3);
    assert.ok(spoken.some((text) => text.includes("Answer in F")));
    assert.equal(background.isMuted(), false);
  } finally {
    background.stop();
    mock.timers.reset();
  }
});

test("the first answer of a new chat is read even when it came before the chat was seen", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 6_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const ids = ["K"];
  const replies: Record<string, Reply[]> = { K: [{ ...reply("K", "1"), at: 5_000_000 }] };
  const spoken: string[] = [];
  background.start({
    chats: async () => ids.map((id) => ({ id: `chat:${id}`, epoch: "e", title: id })),
    revisions: async () => new Map(ids.map((id) => [id, "1"])),
    chatReplies: async (id) => replies[id],
    lastAsked: async (id) => replies[id].at(-1)!.at,
    pulse: async () => ({ conversationId: null, fingerprint: "" }),
    replies: async () => [],
    speak: () => new Promise(() => {}),
    synth: (text) => (spoken.push(text), new Promise(() => {})),
    log: () => {},
  });
  background.panelPulse(false, prefs);
  try {
    await run(8);
    assert.equal(spoken.length, 0);
    // One new chat, already answered, and an older one that only now comes into the list.
    replies.L = [{ ...reply("L", "1"), at: Date.now() }];
    replies.M = [{ ...reply("M", "1"), at: 5_500_000 }];
    ids.push("L", "M");
    await run(12);
    assert.deepEqual(["K", "L", "M"].filter((id) => spoken.some((text) => text.includes(`Answer in ${id}`))), ["L"]);
  } finally {
    background.stop();
    mock.timers.reset();
  }
});

test("a word muted while a reply is being looked up keeps it silent", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 5_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const revisions = new Map([["J", "1"]]);
  let replies: Reply[] = [];
  let looked = false;
  const spoken: string[] = [];
  background.start({
    chats: async () => [{ id: "chat:J", epoch: "e", title: "J" }],
    revisions: async () => new Map(revisions),
    chatReplies: async () => replies,
    lastAsked: async () => 1,
    pulse: async () => {
      looked = true;
      background.panelPulse(false, { ...(prefs as object), mutedWords: ["answer"] } as never);
      return { conversationId: null, fingerprint: "" };
    },
    replies: async () => [],
    speak: () => new Promise(() => {}),
    synth: (text) => (spoken.push(text), new Promise(() => {})),
    log: () => {},
  });
  background.panelPulse(false, prefs);
  try {
    await run(2);
    replies = [reply("J", "1")];
    revisions.set("J", "2");
    await run(8);
    assert.ok(looked);
    assert.deepEqual(spoken, []);
  } finally {
    background.stop();
    mock.timers.reset();
  }
});

test("muted bots and words stay silent, and the others are still read", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 4_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const ids = ["G", "H", "I"];
  const revisions = new Map(ids.map((id) => [id, "1"]));
  const replies: Record<string, Reply[]> = { G: [], H: [], I: [] };
  const spoken: string[] = [];
  background.start({
    chats: async () => ids.map((id) => ({ id: `chat:${id}`, epoch: "e", title: id, home: id === "G" ? join(homedir(), ".orca", "bots", "quiet-bot") : undefined })),
    revisions: async () => new Map(revisions),
    chatReplies: async (id) => replies[id],
    lastAsked: async () => 1,
    pulse: async () => ({ conversationId: null, fingerprint: "" }),
    replies: async () => [],
    speak: () => new Promise(() => {}),
    synth: (text) => (spoken.push(text), new Promise(() => {})),
    log: () => {},
  });
  background.panelPulse(false, { ...(prefs as object), mutedBots: ["quiet-bot"], mutedWords: ["IN h"] } as never);
  try {
    await run(2);
    for (const id of ids) (replies[id] = [reply(id, "1")]), revisions.set(id, "2");
    await run(8);
    assert.deepEqual(ids.filter((id) => spoken.some((text) => text.includes(`Answer in ${id}`))), ["I"]);
    // Read aloud again later, what was silent before does not come back.
    background.skip();
    background.panelPulse(false, prefs);
    await run(8);
    assert.deepEqual(ids.filter((id) => spoken.some((text) => text.includes(`Answer in ${id}`))), ["I"]);
  } finally {
    background.stop();
    mock.timers.reset();
  }
});
