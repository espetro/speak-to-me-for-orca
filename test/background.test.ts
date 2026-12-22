import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { mock, test } from "node:test";
import type { Reply } from "../src/replies.ts";

// The module keeps its settings in the temp folder; point it at an empty one before loading it.
process.env.TEMP = process.env.TMP = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "speak-to-me-test-"));
const background = await import("../src/background.ts");

const reply = (chat: string, id: string): Reply => ({
  id: `chat:${chat}:${id}`, conversationId: `chat:${chat}`, at: 0, prompt: "Hi", fromAgent: false,
  answer: `Answer in ${chat}.`, full: `Answer in ${chat}.`, done: true, idle: true, ready: true,
} as Reply);

const prefs = { autoRead: true, wanted: "current", include: "answer", notes: true, rules: {}, voice: "en-US-AvaNeural", rate: "+0%", pitch: "+0Hz", volume: "+0%" } as never;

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

test("a bot's replies are read in its own voice, and nothing is said when only links are left", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 9_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const ids = ["J", "K", "L"];
  const homes: Record<string, string> = { J: join(homedir(), ".orca", "bots", "own"), K: join(homedir(), ".orca", "bots", "gone") };
  const revisions = new Map(ids.map((id) => [id, "1"]));
  const replies: Record<string, Reply[]> = { J: [], K: [], L: [] };
  const spoken: string[] = [];
  background.start({
    chats: async () => ids.map((id) => ({ id: `chat:${id}`, epoch: "e", title: id, home: homes[id] })),
    revisions: async () => new Map(revisions),
    chatReplies: async (id) => replies[id],
    lastAsked: async () => 1,
    pulse: async () => ({ conversationId: "chat:J", fingerprint: "" }),
    replies: async () => replies.J,
    speak: () => new Promise(() => {}),
    synth: (text, { voice }) => {
      spoken.push(`${voice}: ${text}`);
      return voice === "gone-voice" ? Promise.reject(new Error("no such voice")) : new Promise(() => {});
    },
    log: () => {},
  });
  background.panelPulse(false, { ...(prefs as object), rules: { links: "skip" }, botVoices: { own: "own-voice", gone: "gone-voice" } } as never);
  const say = async (id: string, answer: string) => {
    spoken.length = 0;
    background.stopReading();
    replies[id] = [{ ...reply(id, String(replies[id].length) + answer), answer, full: answer }];
    revisions.set(id, `${revisions.get(id)}+`);
    await run(8);
    return spoken;
  };
  try {
    await run(2);
    assert.deepEqual(await say("J", "Hello there."), ["own-voice: Hello there."]);
    // A voice the service no longer has: the usual one reads it instead.
    assert.equal((await say("K", "Hello there.")).at(-1), "en-US-AvaNeural: From K. Hello there.");
    assert.deepEqual(await say("L", "Hello there."), ["en-US-AvaNeural: From L. Hello there."]);
    assert.deepEqual(await say("L", "PC: [localhost](http://localhost:1/a)"), []);
    spoken.length = 0;
    await background.readLatest();
    assert.deepEqual(spoken, ["own-voice: Hello there."]);
  } finally {
    background.stop();
    mock.timers.reset();
  }
});

/** One chat whose reply, questions and voice service the test controls. */
async function oneChat(id: string, now: number, work: (chat: {
  run: (seconds: number) => Promise<void>;
  answer: (id: string | Reply) => void;
  ask: () => void;
  voice: (next: "works" | "fails" | "plays garbage" | "silence") => void;
  spoken: string[];
  prosodies: { pitch: string; rate: string }[];
  logs: string[];
  state: () => { muted: boolean; ready: boolean; problem: string; waiting?: string[]; waitingCount?: number };
}) => Promise<void>, overrides: Record<string, unknown> = {}) {
  mock.timers.enable({ apis: ["setInterval", "Date"], now });
  let revision = 1;
  let asked = 1;
  let replies: Reply[] = [];
  let voice = "works";
  const spoken: string[] = [];
  const prosodies: { pitch: string; rate: string }[] = [];
  const logs: string[] = [];
  let state = { muted: false, ready: false, problem: "" };
  background.watchState((next) => (state = next));
  background.start({
    chats: async () => [{ id: `chat:${id}`, epoch: "e", title: id }],
    revisions: async () => new Map([[id, String(revision)]]),
    chatReplies: async () => replies,
    lastAsked: async () => asked,
    pulse: async () => ({ conversationId: `chat:${id}`, fingerprint: "" }),
    replies: async () => replies,
    speak: () => new Promise(() => {}),
    synth: (text, prosody) => {
      spoken.push(text);
      prosodies.push({ pitch: prosody.pitch, rate: prosody.rate });
      if (voice === "fails") return Promise.reject(new Error("the voice service did not answer"));
      if (voice === "silence") return Promise.resolve({ audio: silentWav(), boundaries: [], format: "wav" as const });
      return voice === "works" ? new Promise(() => {}) : Promise.resolve({ audio: new Uint8Array([1, 2, 3]), boundaries: [] });
    },
    log: (message) => void logs.push(message),
  });
  background.panelPulse(false, Object.assign({}, prefs, overrides) as never);
  try {
    await work({
      run: async (seconds) => {
        for (let i = 0; i < seconds; i++) {
          mock.timers.tick(1_000);
          for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
        }
      },
      answer: (n) => {
        const next = typeof n === "string" ? reply(id, n) : n;
        replies = [...replies.filter((r) => r.id !== next.id), next];
        revision++;
      },
      ask: () => ((asked = Date.now()), revision++),
      voice: (next) => void (voice = next),
      spoken,
      prosodies,
      logs,
      state: () => state,
    });
  } finally {
    background.panelPlays(undefined);
    background.stop();
    mock.timers.reset();
  }
}

test("a reply played by hand and stopped is not read again by itself", () =>
  oneChat("M", 11_000_000, async ({ run, answer, spoken }) => {
    await run(2);
    answer("1");
    await background.readLatest();
    background.stopReading();
    await run(9);
    assert.equal(spoken.length, 1);
    // The same for one played in the panel, which also keeps the worker quiet while it plays.
    answer("2");
    background.panelPlays("chat:M:2");
    answer("3");
    for (let i = 0; i < 4; i++) background.panelPulse(true, undefined), await run(2);
    assert.equal(spoken.length, 1);
    background.panelPlays(undefined);
    await run(9);
    assert.equal(spoken.length, 2);
  }));

test("a reply the panel failed to play keeps its turn", () =>
  oneChat("Q", 15_000_000, async ({ run, answer, spoken }) => {
    await run(2);
    answer("1");
    background.panelPlays("chat:Q:1", true, false);
    for (let i = 0; i < 3; i++) background.panelPulse(true, undefined), await run(2);
    assert.equal(spoken.length, 0);
    background.panelPlays(undefined);
    await run(9);
    assert.equal(spoken.length, 1);
    // The worker was already reading it when the panel took over and failed.
    background.panelPlays("chat:Q:1", true, false);
    background.panelPlays(undefined);
    await run(9);
    assert.equal(spoken.length, 2);
    // The panel closed without a word before it made a sound.
    background.panelPlays("chat:Q:1", true, false);
    await run(20);
    assert.equal(spoken.length, 3);
    // Back from being away, it still plays: no second voice, and nothing new is read meanwhile.
    const loading = { id: "chat:Q:1", finished: true, sounded: false };
    background.panelPulse(true, undefined, loading);
    assert.equal(background.readingNow(), false);
    // Its message that it stopped was missed; the next pulse says it.
    background.panelPulse(true, undefined, {});
    await run(9);
    assert.equal(spoken.length, 4);
    // This time the panel did play it.
    background.panelPlays("chat:Q:1", true, false);
    background.panelPlays("chat:Q:1", true, true);
    background.panelPlays(undefined);
    await run(9);
    assert.equal(spoken.length, 4);
  }));

test("a reply is not read when the person asks again before its turn", () =>
  oneChat("N", 12_000_000, async ({ run, answer, ask, spoken }) => {
    await run(2);
    answer("1");
    await run(2);
    ask();
    await run(9);
    assert.deepEqual(spoken, []);
    answer("2");
    await run(6);
    assert.equal(spoken.length, 1);
  }));

test("a reply the voice service failed on is tried again, and the status says when it gave up", () =>
  oneChat("O", 13_000_000, async ({ run, answer, voice, spoken, state }) => {
    await run(2);
    voice("fails");
    answer("1");
    await run(6);
    const tries = spoken.length;
    assert.equal(tries, 2);
    voice("works");
    await run(6);
    assert.equal(spoken.length, tries + 1);
    assert.equal(state().problem, "");
    background.stopReading();
    voice("fails");
    answer("2");
    await run(50);
    assert.equal(spoken.length, tries + 1 + 6);
    assert.match(state().problem, /did not answer/);
  }));

// A stand-in for ffplay that ends at once: with an error, or as it does without a sound device, silent and without one.
for (const [name, exe, code, problem] of [
  ["a player that stops with an error is reported", "where.exe", 1, /stopped with an error/],
  ["a player that ends without a sound is reported", "doskey.exe", 0, /no sound came out/],
] as const) test(name, { skip: !code && process.platform === "darwin" && "a Mac plays with afplay" }, async () => {
  const folder = mkdtempSync(join(tmpdir(), "speak-to-me-player-"));
  if (process.platform === "win32") copyFileSync(join(process.env.SystemRoot!, "System32", exe), join(folder, "ffplay.exe"));
  else writeFileSync(join(folder, "ffplay"), `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${folder}${delimiter}${path}`;
  try {
    await oneChat(code ? "P" : "Silent", code ? 14_000_000 : 24_000_000, async ({ run, answer, voice, spoken, state }) => {
      await run(2);
      voice("plays garbage");
      answer("1");
      await run(5);
      const ended = async () => {
        for (let i = 0; i < 100 && background.readingNow(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
      };
      await ended();
      // It ended before any sound, so it is tried twice more.
      assert.doesNotMatch(state().problem, problem);
      for (const seconds of [6, 21]) await run(seconds), await ended();
      assert.equal(spoken.length, 3);
      assert.match(state().problem, problem);
    });
  } finally {
    process.env.PATH = path;
  }
});

test("before the panel was ever opened the status does not claim to read", async () => {
  const fresh = (await import(`../src/background.ts?${"fresh"}`)) as typeof background;
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "speak-to-me-test-"));
  const newcomer = (await import(`../src/background.ts?${"newcomer"}`)) as typeof background;
  const states: boolean[] = [];
  newcomer.watchState(({ ready }) => states.push(ready));
  newcomer.panelPulse(true, prefs);
  assert.deepEqual(states, [false, true]);
  fresh.watchState(({ ready }) => assert.equal(ready, true)); // and it is remembered
});

test("the status bar names the chat being read, by the worker or the panel, and only while it sounds", () =>
  oneChat("S", 19_000_000, async ({ run, answer, state }) => {
    const shown = () => state() as unknown as { speaking: string; sounding: boolean };
    await run(2);
    answer("1");
    await run(4);
    assert.deepEqual([shown().speaking, shown().sounding], ["S", true]);
    background.skip();
    assert.deepEqual([shown().speaking, shown().sounding], ["", false]);
    // The panel plays one: its pulses repeat the same, and the name stays.
    background.panelPlays("chat:S:1", true, true, "chat:S");
    for (let i = 0; i < 3; i++) background.panelPulse(true, undefined, { id: "chat:S:1", finished: true, sounded: true, chat: "chat:S" });
    assert.deepEqual([shown().speaking, shown().sounding], ["S", true]);
    // Pausing reading aloud does not take away what the panel plays.
    await background.setMuted(true);
    assert.deepEqual([shown().speaking, shown().sounding], ["S", true]);
    await background.setMuted(false);
    background.panelPulse(true, undefined, {});
    assert.deepEqual([shown().speaking, shown().sounding], ["", false]);
    // A chat not looked at here has no name, but the stop button still shows.
    background.panelPlays("chat:T:1", true, true, "chat:T");
    assert.deepEqual([shown().speaking, shown().sounding], ["", true]);
    background.panelPlays(undefined);
    assert.deepEqual([shown().speaking, shown().sounding], ["", false]);
  }));

test("muted words stay muted in every script, and only whole words match", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 6_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const revisions = new Map([["K", "1"]]);
  let replies: Reply[] = [];
  const spoken: string[] = [];
  background.start({
    chats: async () => [{ id: "chat:K", epoch: "e", title: "K" }],
    revisions: async () => new Map(revisions),
    chatReplies: async () => replies,
    lastAsked: async () => 1,
    pulse: async () => ({ conversationId: null, fingerprint: "" }),
    replies: async () => [],
    speak: () => new Promise(() => {}),
    synth: (text) => (spoken.push(text), new Promise(() => {})),
    log: () => {},
  });
  const muted = ["ok", "UI", "c++", "no", "sí", "да", "ИИ", "確認", "東京", "검수", "서울", "测试", "北京", "the", "test"];
  background.panelPulse(false, { ...(prefs as object), mutedWords: muted } as never);
  const say = (id: string, answer: string) => ({ ...reply("K", id), answer, full: answer });
  try {
    await run(2);
    // Every one of these carries a muted word, short ones and symbol ones included.
    const silenced = [
      say("1", "ok then"), say("2", "the UI is ready"), say("3", "written in c++"), say("4", "no sé"), say("5", "el sí de las niñas"),
      say("6", "да, конечно"), say("7", "ИИ отвечает"), say("8", "確認します"), say("9", "東京に行く"), say("10", "검수 중입니다"),
      say("11", "서울에서"), say("12", "测试一下"), say("13", "北京欢迎你"), say("14", "the answer"), say("15", "test this"),
    ];
    replies = silenced;
    revisions.set("K", "2");
    await run(8);
    assert.deepEqual(spoken, []);

    // "another" is not "the", "testing" is not "test": neither matches inside a longer word.
    replies = [say("16", "another testing session")];
    revisions.set("K", "3");
    background.panelPulse(false, { ...(prefs as object), mutedWords: ["the", "test"] } as never);
    await run(8);
    assert.ok(spoken.join("\n").includes("another testing session"), `spoken: ${JSON.stringify(spoken)}`);
  } finally {
    background.stop();
    mock.timers.reset();
  }
});

test("the language setting reaches the global voice but not a bot's own voice", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 40_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const ids = ["LG", "OG"];
  const revisions = new Map(ids.map((id) => [id, "1"]));
  const replies: Record<string, Reply[]> = { N: [], O: [] };
  const prosodies: { voice: string; lang?: string }[] = [];
  const logs: string[] = [];
  background.start({
    chats: async () => ids.map((id) => ({ id: `chat:${id}`, epoch: "e", title: id, home: id === "LG" ? join(homedir(), ".orca", "bots", "lang-bot") : undefined })),
    revisions: async () => new Map(revisions),
    chatReplies: async (id) => replies[id.replace("chat:", "")],
    lastAsked: async () => 1,
    pulse: async () => ({ conversationId: null, fingerprint: "" }),
    replies: async () => [],
    speak: () => new Promise(() => {}),
    synth: (text, prosody) => (prosodies.push(prosody), new Promise(() => {})),
    log: (m) => logs.push(m),
  });
  background.panelPulse(false, { ...(prefs as object), lang: "en-US", botVoices: { "lang-bot": "es-ES-ElviraNeural" } } as never);
  try {
    await background.setMuted(false); // a switch flipped in another test would keep everything silent
    await run(2);
    replies.LG = [reply("LG", "1")];
    revisions.set("LG", "2");
    await run(8);
    const bot = prosodies.find((p) => p.voice === "es-ES-ElviraNeural");
    assert.ok(bot, `the bot voice was used: ${JSON.stringify(prosodies)} logs: ${JSON.stringify(logs)}`);
    assert.equal(bot!.lang, undefined);
    background.stopReading(); // the mock speech never ends; let the next chat start
    replies.OG = [reply("OG", "1")];
    revisions.set("OG", "2");
    await run(8);
    const usual = prosodies.find((p) => p.voice === "en-US-AvaNeural");
    assert.equal(usual?.lang, "en-US");
  } finally {
    background.stop();
    mock.timers.reset();
  }
});

test("a question the agent asks is read once, even with notes off", () =>
  oneChat("Q2", 16_000_000, async ({ run, answer, spoken }) => {
    background.panelPulse(false, { ...(prefs as object), notes: false } as never);
    await run(2);
    const asking = { ...reply("Q2", "1"), done: false, ready: false, idle: false, answer: "", full: "", interrupts: ["Which approach should I take?"] } as Reply;
    answer(asking);
    await run(8);
    assert.equal(spoken.filter((s) => s.includes("Which approach")).length, 1);
    // The same question seen again on a later revision is not read twice.
    answer(asking);
    await run(8);
    assert.equal(spoken.filter((s) => s.includes("Which approach")).length, 1);
    // Once the agent finishes, its answer is read as usual.
    background.stopReading();
    answer({ ...reply("Q2", "2"), answer: "The answer is blue.", full: "The answer is blue." } as Reply);
    await run(8);
    assert.ok(spoken.some((s) => s.includes("The answer is blue")));
  }));

test("a question waiting in the queue survives its answer becoming ready", () =>
  oneChat("QA", 31_000_000, async ({ run, answer, spoken }) => {
    background.panelPulse(false, { ...(prefs as object), notes: false } as never);
    await run(2);
    // The question arrives first, then the finished answer before the question's turn came.
    answer({ ...reply("QA", "1"), done: false, ready: false, idle: false, answer: "", full: "", interrupts: ["Which approach should I take?"] } as Reply);
    await run(1);
    answer({ ...reply("QA", "1"), answer: "I will wait for you.", full: "I will wait for you.", interrupts: ["Which approach should I take?"] } as Reply);
    await run(9);
    assert.equal(spoken.filter((s) => s.includes("Which approach")).length, 1);
    background.stopReading(); // the mock speech never ends; let the answer's turn come
    await run(4);
    assert.ok(spoken.some((s) => s.includes("I will wait for you")));
  }));

test("a question survives the panel finishing the reply it belongs to", () =>
  oneChat("QB", 32_000_000, async ({ run, answer, spoken }) => {
    background.panelPulse(false, { ...(prefs as object), notes: false } as never);
    await run(2);
    answer({ ...reply("QB", "1"), answer: "Here is the plan.", full: "Here is the plan.", interrupts: ["Does this look right?"] } as Reply);
    await run(2);
    // The person plays the reply in the panel and it ends before the question's turn.
    background.panelPlays("chat:QB:1", true, true, "chat:QB");
    background.stopReading();
    for (let i = 0; i < 4; i++) background.panelPulse(true, undefined), await run(2);
    assert.equal(spoken.filter((s) => s.includes("Does this look right")).length, 1);
    assert.equal(spoken.filter((s) => s.includes("Here is the plan")).length, 0);
  }));

/** A small valid WAV afplay accepts: 24 kHz, 16-bit mono, 60 ms of silence. */
function silentWav(): Uint8Array {
  const samples = 1440;
  const data = samples * 2;
  const wav = Buffer.alloc(44 + data);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + data, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(24_000, 24);
  wav.writeUInt32LE(48_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(data, 40);
  return wav;
}

test("a question jumps ahead of answers that have waited longer, and the waiting list knows it", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 40_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  let revision = 1;
  const asked: Record<string, number> = { PX: 1, RX: 1 };
  const replies: Record<string, Reply[]> = { PX: [], RX: [] };
  const spoken: string[] = [];
  const states: { waiting: string[]; waitingCount: number }[] = [];
  background.watchState((next) => states.push({ waiting: next.waiting, waitingCount: next.waitingCount }));
  background.start({
    chats: async () => ["PX", "RX"].map((id) => ({ id: `chat:${id}`, epoch: "e", title: id })),
    revisions: async () => new Map([["PX", String(revision)], ["RX", String(revision)]]),
    chatReplies: async (id) => replies[id],
    lastAsked: async (id) => asked[id],
    pulse: async () => ({ conversationId: "chat:PX", fingerprint: "" }),
    replies: async () => replies.PX,
    speak: () => new Promise(() => {}),
    synth: (text) => {
      spoken.push(text);
      return new Promise(() => {});
    },
    log: () => {},
  });
  background.panelPulse(false, { ...(prefs as object), questionsFirst: true } as never);
  try {
    await run(2);
    // P's answer is read first and hangs; R's answer waits behind it.
    replies.PX = [reply("PX", "1")];
    revision++;
    await run(5);
    replies.RX = [reply("RX", "1")];
    revision++;
    await run(3);
    // The same reply in R gains a question the agent is parked on.
    replies.RX = [{ ...reply("RX", "1"), interrupts: ["Continue?"] } as Reply];
    revision++;
    await run(2);
    background.stopReading();
    await run(3);
    const first = spoken.findIndex((t) => t.includes("Answer in PX"));
    const question = spoken.findIndex((t) => t.includes("Continue?"));
    const answerR = spoken.findIndex((t) => t.includes("Answer in RX"));
    assert.ok(first >= 0 && question > first, `question after P's read stops: ${JSON.stringify(spoken)}`);
    assert.ok(answerR === -1 || question < answerR, "the question jumps ahead of the older waiting answer");
    // While P was read and R waited, the state said what was next.
    assert.ok(states.some((s) => s.waitingCount > 0 && s.waiting.some((w) => w.includes("RX"))), "the waiting list named RX");
  } finally {
    background.stop();
    mock.timers.reset();
  }
});

test("a reply that waited long is introduced with its age", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 42_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  let revision = 1;
  const replies: Record<string, Reply[]> = { PA: [], RA: [] };
  const spoken: string[] = [];
  background.start({
    chats: async () => ["PA", "RA"].map((id) => ({ id: `chat:${id}`, epoch: "e", title: id })),
    revisions: async () => new Map([["PA", String(revision)], ["RA", String(revision)]]),
    chatReplies: async (id) => replies[id],
    lastAsked: async () => 1,
    pulse: async () => ({ conversationId: "chat:PA", fingerprint: "" }),
    replies: async () => replies.PA,
    speak: () => new Promise(() => {}),
    synth: (text) => {
      spoken.push(text);
      return new Promise(() => {});
    },
    log: () => {},
  });
  background.panelPulse(false, { ...(prefs as object), sayWaited: true } as never);
  try {
    await run(2);
    replies.PA = [reply("PA", "1")];
    revision++;
    await run(5);
    // R's answer waits behind P's hanging read for over ninety seconds.
    replies.RA = [reply("RA", "1")];
    revision++;
    await run(95);
    background.stopReading();
    await run(3);
    const aged = spoken.find((t) => t.includes("Answer in RA"));
    assert.ok(aged, "R was read");
    assert.match(aged, /^From RA, \d+ minutes ago\. /, `the intro carries the wait: ${aged}`);
  } finally {
    background.stop();
    mock.timers.reset();
  }
});

test("questions rise in pitch and notes run faster", async () => {
  await oneChat("QT", 44_000_000, async ({ run, answer, spoken, prosodies }) => {
    await run(2);
    answer({ ...reply("QT", "1"), interrupts: ["Continue?"], answer: "Working on it." } as Reply);
    await run(4);
    const qi = spoken.findIndex((t) => t.includes("Continue?"));
    assert.ok(qi >= 0, `the question was read: ${JSON.stringify(spoken)}`);
    assert.equal(prosodies[qi].pitch, "+15Hz");
    // The answer follows once the question is stopped, at the person's own pitch.
    background.stopReading();
    await run(3);
    const ai = spoken.findIndex((t) => t.includes("Working on it"));
    assert.ok(ai >= 0, `the answer was read: ${JSON.stringify(spoken)}`);
    assert.equal(prosodies[ai].pitch, "+0Hz", "answers keep the person's pitch");
    // A mid-work note runs faster than the answer rate.
    background.stopReading();
    answer({ ...reply("QT", "2"), ready: false, done: false, idle: false, notes: ["halfway there"], answer: "" } as unknown as Reply);
    await run(4);
    const ni = spoken.findIndex((t) => t.includes("halfway there"));
    assert.ok(ni >= 0, `the note was read: ${JSON.stringify(spoken)}`);
    assert.equal(prosodies[ni].rate, "+15%");
  }, { toneByKind: true });
});

test("voice timings are logged once per reply, only when the setting is on", { skip: process.platform !== "darwin" }, async () => {
  // afplay is a real process and needs real time even for silence, so the fake clock is ticked
  // in a loop bounded by the real one instead of a fixed number of seconds.
  await oneChat("MT", 46_000_000, async ({ run, answer, voice, logs }) => {
    voice("silence");
    await run(2);
    answer("1");
    const t0 = performance.now(); // not mocked: afplay is real even when the clock is not
    while (!logs.some((l) => l.includes("piece(s)")) && performance.now() - t0 < 10_000) await run(1);
    const line = logs.find((l) => l.includes("piece(s)"));
    assert.ok(line, `a timing line was logged: ${JSON.stringify(logs)}`);
    assert.match(line, /first audio in \d+ ms/);
    assert.match(line, /synthesis avg \d+ ms/);
  }, { metrics: true });
  await oneChat("MU", 48_000_000, async ({ run, answer, voice, logs }) => {
    voice("silence");
    await run(2);
    answer("1");
    await run(6);
    assert.equal(logs.filter((l) => l.includes("piece(s)")).length, 0, "nothing is logged unless asked");
  });
});

test("notes are read when the saved settings do not say either way", () =>
  oneChat("NU", 50_000_000, async ({ run, answer, spoken }) => {
    await run(2);
    answer({ ...reply("NU", "1"), ready: false, done: false, idle: false, notes: ["Checking the logs now."], answer: "" } as unknown as Reply);
    await run(4);
    assert.ok(spoken.some((s) => s.includes("Checking the logs now")), `the note was read: ${JSON.stringify(spoken)}`);
  }, { notes: undefined }));

/** Two chats: P's answer hangs while R's answer waits `seconds`, then R gains a question if asked; what is read, in order. */
async function waitingBehind(now: number, overrides: Record<string, unknown>, seconds: number, question: boolean) {
  mock.timers.enable({ apis: ["setInterval", "Date"], now });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  let revision = 1;
  const replies: Record<string, Reply[]> = { P: [], R: [] };
  const spoken: string[] = [];
  const ids = [`P${now}`, `R${now}`];
  background.start({
    chats: async () => ids.map((id) => ({ id: `chat:${id}`, epoch: "e", title: id })),
    revisions: async () => new Map(ids.map((id) => [id, String(revision)])),
    chatReplies: async (id) => replies[id[0]],
    lastAsked: async () => 1,
    pulse: async () => ({ conversationId: `chat:${ids[0]}`, fingerprint: "" }),
    replies: async () => replies.P,
    speak: () => new Promise(() => {}),
    synth: (text) => {
      spoken.push(text);
      return new Promise(() => {});
    },
    log: () => {},
  });
  background.panelPulse(false, { ...(prefs as object), ...overrides } as never);
  try {
    await run(2);
    replies.P = [{ ...reply(ids[0], "1"), answer: "Answer in P.", full: "Answer in P." }];
    revision++;
    await run(5);
    replies.R = [{ ...reply(ids[1], "1"), answer: "Answer in R.", full: "Answer in R." }];
    revision++;
    await run(seconds);
    if (question) {
      replies.R = [{ ...reply(ids[1], "1"), answer: "Answer in R.", full: "Answer in R.", interrupts: ["Continue?"] } as Reply];
      revision++;
      await run(2);
    }
    background.stopReading();
    await run(3);
    return spoken;
  } finally {
    background.stop();
    mock.timers.reset();
  }
}

test("with questions first off, a question waits its turn behind older answers", async () => {
  const spoken = await waitingBehind(54_000_000, {}, 3, true);
  const question = spoken.findIndex((t) => t.includes("Continue?"));
  const answerR = spoken.findIndex((t) => t.includes("Answer in R"));
  assert.ok(answerR > 0, `R's answer was read after P's: ${JSON.stringify(spoken)}`);
  assert.ok(question === -1 || answerR < question, `the older answer comes first: ${JSON.stringify(spoken)}`);
});

test("with questions first on, the question is read before the older answer", async () => {
  const spoken = await waitingBehind(56_000_000, { questionsFirst: true }, 3, true);
  const question = spoken.findIndex((t) => t.includes("Continue?"));
  const answerR = spoken.findIndex((t) => t.includes("Answer in R"));
  assert.ok(question > 0, `the question was read after P's: ${JSON.stringify(spoken)}`);
  assert.ok(answerR === -1 || question < answerR, `the question comes first: ${JSON.stringify(spoken)}`);
});

test("with saying the wait off, a reply that waited long is introduced by name only", async () => {
  const spoken = await waitingBehind(58_000_000, {}, 95, false);
  const answerR = spoken.find((t) => t.includes("Answer in R"));
  assert.ok(answerR, `R was read: ${JSON.stringify(spoken)}`);
  assert.match(answerR, /^From R58000000\. Answer in R\./);
});

test("with saying the wait on, a reply that waited long says how long", async () => {
  const spoken = await waitingBehind(60_000_000, { sayWaited: true }, 95, false);
  const answerR = spoken.find((t) => t.includes("Answer in R"));
  assert.ok(answerR, `R was read: ${JSON.stringify(spoken)}`);
  assert.match(answerR, /^From R60000000, \d+ minutes ago\. Answer in R\./);
});

test("with the tone by kind off, questions and notes keep the person's pitch and speed", () =>
  oneChat("QO", 62_000_000, async ({ run, answer, spoken, prosodies }) => {
    await run(2);
    answer({ ...reply("QO", "1"), interrupts: ["Continue?"], answer: "Working on it." } as Reply);
    await run(4);
    const qi = spoken.findIndex((t) => t.includes("Continue?"));
    assert.ok(qi >= 0, `the question was read: ${JSON.stringify(spoken)}`);
    assert.deepEqual(prosodies[qi], { pitch: "+0Hz", rate: "+0%" });
    background.stopReading();
    await run(3);
    background.stopReading();
    answer({ ...reply("QO", "2"), ready: false, done: false, idle: false, notes: ["halfway there"], answer: "" } as unknown as Reply);
    await run(4);
    const ni = spoken.findIndex((t) => t.includes("halfway there"));
    assert.ok(ni >= 0, `the note was read: ${JSON.stringify(spoken)}`);
    assert.deepEqual(prosodies[ni], { pitch: "+0Hz", rate: "+0%" });
  }));

test("past the history cap, a change in an old chat does not read its past answer, note and question again", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 70_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const revisions = new Map([["OLD", "1"], ["BIG", "1"]]);
  const replies: Record<string, Reply[]> = { OLD: [], BIG: [] };
  let listed = ["OLD"];
  const spoken: string[] = [];
  background.start({
    chats: async () => listed.map((id) => ({ id: `chat:${id}`, epoch: "e", title: id })),
    revisions: async () => new Map(revisions),
    chatReplies: async (id) => replies[id],
    lastAsked: async () => 1,
    pulse: async () => ({ conversationId: "chat:OLD", fingerprint: "" }),
    replies: async () => [],
    speak: () => new Promise(() => {}),
    synth: (text) => (spoken.push(text), new Promise(() => {})),
    log: () => {},
  });
  background.panelPulse(false, prefs);
  const heardOld = () => spoken.filter((t) => /Old note|Old question|Old answer/.test(t)).length;
  try {
    await run(2);
    replies.OLD = [{ ...reply("OLD", "1"), at: 70_001_000, notes: ["Old note."], interrupts: ["Old question?"], answer: "Old answer.", full: "Old answer." } as Reply];
    revisions.set("OLD", "2");
    for (let i = 0; i < 4; i++) await run(4), background.stopReading();
    assert.equal(heardOld(), 3, `the note, the question and the answer were each read once: ${JSON.stringify(spoken)}`);
    // A chat with more replies than the history keeps; every one has a note and a question too.
    replies.BIG = Array.from({ length: 4_100 }, (_, i) => ({ ...reply("BIG", String(i)), notes: ["n"], interrupts: ["q?"] }) as Reply);
    listed = ["OLD", "BIG"];
    await run(7);
    // Something changes in the old chat: nothing it said before is read again.
    revisions.set("OLD", "3");
    for (let i = 0; i < 4; i++) await run(4), background.stopReading();
    assert.equal(heardOld(), 3, JSON.stringify(spoken.slice(-5)));
  } finally {
    background.stop();
    mock.timers.reset();
  }
});

test("a question cut off by the panel playing its reply is read again once the panel is done", () =>
  oneChat("QP", 72_000_000, async ({ run, answer, spoken }) => {
    background.panelPulse(false, { ...(prefs as object), notes: false } as never);
    await run(2);
    answer({ ...reply("QP", "1"), answer: "Done here.", full: "Done here.", interrupts: ["Shall I go on?"] } as Reply);
    await run(2);
    assert.equal(spoken.filter((s) => s.includes("Shall I go on")).length, 1);
    // The person plays that reply in the panel while its question is read; the panel plays the answer, not the question.
    background.panelPlays("chat:QP:1", true, true, "chat:QP");
    await run(2);
    background.panelPlays(undefined);
    await run(3);
    assert.equal(spoken.filter((s) => s.includes("Shall I go on")).length, 2, JSON.stringify(spoken));
    assert.equal(spoken.filter((s) => s.includes("Done here")).length, 0, "the answer was heard in the panel");
  }));

test("a question cut off by the panel is kept when the panel goes on to another reply", () =>
  oneChat("QN", 72_500_000, async ({ run, answer, spoken }) => {
    background.panelPulse(false, { ...(prefs as object), notes: false } as never);
    await run(2);
    answer({ ...reply("QN", "1"), answer: "Done here.", full: "Done here.", interrupts: ["Shall I go on?"] } as Reply);
    await run(2);
    assert.equal(spoken.filter((s) => s.includes("Shall I go on")).length, 1);
    // The panel plays that reply, then goes straight on to the next one without stopping in between.
    background.panelPlays("chat:QN:1", true, true, "chat:QN");
    await run(2);
    background.panelPlays("chat:QN:2", true, true, "chat:QN");
    await run(2);
    background.panelPlays(undefined);
    await run(3);
    assert.equal(spoken.filter((s) => s.includes("Shall I go on")).length, 2, JSON.stringify(spoken));
  }));

test("a question cut off by the panel and answered while it played is not read again", () =>
  oneChat("QZ", 73_000_000, async ({ run, answer, spoken }) => {
    background.panelPulse(false, { ...(prefs as object), notes: false } as never);
    await run(2);
    answer({ ...reply("QZ", "1"), answer: "Done here.", full: "Done here.", interrupts: ["Shall I go on?"] } as Reply);
    await run(2);
    assert.equal(spoken.filter((s) => s.includes("Shall I go on")).length, 1);
    background.panelPlays("chat:QZ:1", true, true, "chat:QZ");
    await run(2);
    background.panelPlays("chat:QZ:2", true, true, "chat:QZ");
    // A choice picked in Orca meanwhile: the question is gone from the reply.
    answer({ ...reply("QZ", "1"), answer: "Done here.", full: "Done here." } as Reply);
    await run(2);
    background.panelPlays(undefined);
    await run(3);
    assert.equal(spoken.filter((s) => s.includes("Shall I go on")).length, 1, JSON.stringify(spoken));
  }));

test("a question being read is kept when the panel starts another reply", () =>
  oneChat("QY", 73_500_000, async ({ run, answer, spoken }) => {
    background.panelPulse(false, { ...(prefs as object), notes: false } as never);
    await run(2);
    answer({ ...reply("QY", "1"), answer: "Done here.", full: "Done here.", interrupts: ["Shall I go on?"] } as Reply);
    await run(2);
    assert.equal(spoken.filter((s) => s.includes("Shall I go on")).length, 1);
    background.panelPlays("chat:QY:9", true, true, "chat:QY");
    await run(2);
    background.panelPlays(undefined);
    await run(3);
    assert.equal(spoken.filter((s) => s.includes("Shall I go on")).length, 2, JSON.stringify(spoken));
  }));

test("a question being read when the panel starts another reply, and answered meanwhile, is not read again", () =>
  oneChat("QX", 73_750_000, async ({ run, answer, spoken }) => {
    background.panelPulse(false, { ...(prefs as object), notes: false } as never);
    await run(2);
    answer({ ...reply("QX", "1"), answer: "Done here.", full: "Done here.", interrupts: ["Shall I go on?"] } as Reply);
    await run(2);
    assert.equal(spoken.filter((s) => s.includes("Shall I go on")).length, 1);
    // The panel plays another reply straight away, and a choice is picked in Orca while it plays.
    background.panelPlays("chat:QX:9", true, true, "chat:QX");
    answer({ ...reply("QX", "1"), answer: "Done here.", full: "Done here." } as Reply);
    await run(2);
    background.panelPlays(undefined);
    await run(3);
    assert.equal(spoken.filter((s) => s.includes("Shall I go on")).length, 1, JSON.stringify(spoken));
  }));

test("two questions cut off while the panel plays are both read once it is done", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 73_900_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  let revision = 1;
  let replies: Reply[] = [];
  let duringLookup = () => {};
  const spoken: string[] = [];
  background.start({
    chats: async () => [{ id: "chat:QW", epoch: "e", title: "QW" }],
    revisions: async () => new Map([["QW", String(revision)]]),
    chatReplies: async () => (duringLookup(), replies),
    lastAsked: async () => 1,
    pulse: async () => ({ conversationId: "chat:QW", fingerprint: "" }),
    replies: async () => replies,
    speak: () => new Promise(() => {}),
    synth: (text) => (spoken.push(text), new Promise(() => {})),
    log: () => {},
  });
  const quiet = { ...(prefs as object), notes: false } as never;
  const playing = { id: "chat:QW:9", finished: true, sounded: true, chat: "chat:QW" };
  const heard = (text: string) => spoken.filter((s) => s.includes(text)).length;
  background.panelPulse(false, quiet);
  try {
    await run(2);
    replies = [{ ...reply("QW", "1"), answer: "Done here.", full: "Done here.", interrupts: ["First question?", "Second question?"] } as Reply];
    revision++;
    await run(2);
    assert.equal(heard("First question"), 1);
    // The panel plays another reply: the first question is cut off and kept.
    background.panelPulse(false, quiet, playing);
    await run(1);
    // Its pulses stop for a while during a lookup here, so the second question starts...
    duringLookup = () => ((duringLookup = () => {}), mock.timers.tick(8_000));
    revision++;
    await run(1);
    assert.equal(heard("Second question"), 1, JSON.stringify(spoken));
    // ...and the panel's next pulse cuts that one off too.
    background.panelPulse(false, quiet, playing);
    await run(1);
    background.panelPlays(undefined);
    await run(2);
    background.stopReading();
    await run(2);
    background.stopReading();
    await run(2);
    assert.equal(heard("First question"), 2, JSON.stringify(spoken));
    assert.equal(heard("Second question"), 2, JSON.stringify(spoken));
  } finally {
    background.panelPlays(undefined);
    background.stop();
    mock.timers.reset();
  }
});

test("a question answered while it waited is looked at again and not read", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 74_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  let revision = "1";
  const asking = { ...reply("QR", "1"), done: false, ready: false, idle: false, answer: "", full: "", interrupts: ["Which colour?"] } as Reply;
  let lists: Reply[][] = [[]];
  const spoken: string[] = [];
  background.start({
    chats: async () => [{ id: "chat:QR", epoch: "e", title: "QR" }],
    revisions: async () => new Map([["QR", revision]]),
    // The first lookup still shows the question; by the next one the person picked an answer in Orca.
    chatReplies: async () => (lists.length > 1 ? lists.shift()! : lists[0]),
    lastAsked: async () => 1,
    pulse: async () => ({ conversationId: "chat:QR", fingerprint: "" }),
    replies: async () => [],
    speak: () => new Promise(() => {}),
    synth: (text) => (spoken.push(text), new Promise(() => {})),
    log: () => {},
  });
  background.panelPulse(false, prefs);
  try {
    await run(2);
    lists = [[asking], [{ ...asking, interrupts: undefined }]];
    revision = "2";
    await run(4);
    assert.equal(spoken.filter((s) => s.includes("Which colour")).length, 0, JSON.stringify(spoken));
  } finally {
    background.stop();
    mock.timers.reset();
  }
});

/** A reply still waiting on the person, with these open questions (item id -> text), in order. */
const asking = (chat: string, open: [string, string][]) =>
  ({ ...reply(chat, "1"), done: false, ready: false, idle: false, answer: "", full: "", interrupts: open.map(([, text]) => text), interruptIds: open.map(([id]) => id) }) as Reply;

test("a second question asked after the first was answered is read", () =>
  oneChat("QC", 78_000_000, async ({ run, answer, spoken }) => {
    background.panelPulse(false, { ...(prefs as object), notes: false } as never);
    await run(2);
    answer(asking("QC", [["q1", "First question?"]]));
    await run(4);
    assert.equal(spoken.filter((s) => s.includes("First question")).length, 1);
    background.stopReading();
    // The person answers it; within the same reply the agent asks the next one.
    answer(asking("QC", [["q2", "Second question?"]]));
    await run(4);
    assert.equal(spoken.filter((s) => s.includes("Second question")).length, 1, JSON.stringify(spoken));
    assert.equal(spoken.filter((s) => s.includes("First question")).length, 1);
  }));

test("with the first question answered and two open, neither open one is skipped", () =>
  oneChat("QD", 80_000_000, async ({ run, answer, spoken }) => {
    background.panelPulse(false, { ...(prefs as object), notes: false } as never);
    await run(2);
    answer(asking("QD", [["q1", "Question one?"]]));
    await run(4);
    background.stopReading();
    answer(asking("QD", [["q2", "Question two?"], ["q3", "Question three?"]]));
    await run(4);
    background.stopReading();
    await run(4);
    assert.equal(spoken.filter((s) => s.includes("Question one")).length, 1);
    assert.equal(spoken.filter((s) => s.includes("Question two")).length, 1, JSON.stringify(spoken));
    assert.equal(spoken.filter((s) => s.includes("Question three")).length, 1, JSON.stringify(spoken));
  }));

test("the same question asked twice is read twice", () =>
  oneChat("QE", 82_000_000, async ({ run, answer, spoken }) => {
    background.panelPulse(false, { ...(prefs as object), notes: false } as never);
    await run(2);
    answer(asking("QE", [["q1", "Shall I go on?"]]));
    await run(4);
    background.stopReading();
    // Answered, then asked again in the same words.
    answer(asking("QE", [["q2", "Shall I go on?"]]));
    await run(4);
    background.stopReading();
    assert.equal(spoken.filter((s) => s.includes("Shall I go on")).length, 2, JSON.stringify(spoken));
    // Two open at once in the same words: both are read.
    answer(asking("QE", [["q2", "Shall I go on?"], ["q3", "Shall I go on?"]]));
    await run(4);
    background.stopReading();
    await run(4);
    assert.equal(spoken.filter((s) => s.includes("Shall I go on")).length, 3, JSON.stringify(spoken));
  }));

test("a question already read is not read again while it stays open", () =>
  oneChat("QF", 84_000_000, async ({ run, answer, spoken }) => {
    background.panelPulse(false, { ...(prefs as object), notes: false } as never);
    await run(2);
    answer(asking("QF", [["q1", "Alpha?"], ["q2", "Beta?"]]));
    await run(4);
    background.stopReading();
    await run(4);
    background.stopReading();
    assert.equal(spoken.filter((s) => s.includes("Alpha")).length, 1);
    assert.equal(spoken.filter((s) => s.includes("Beta")).length, 1);
    // Seen again open on later revisions, also once the first is answered: nothing more is read.
    answer(asking("QF", [["q1", "Alpha?"], ["q2", "Beta?"]]));
    await run(4);
    answer(asking("QF", [["q2", "Beta?"]]));
    await run(4);
    assert.equal(spoken.filter((s) => s.includes("Alpha")).length, 1, JSON.stringify(spoken));
    assert.equal(spoken.filter((s) => s.includes("Beta")).length, 1, JSON.stringify(spoken));
  }));

test("questions from Orca's chat file: the next one is read after the first is answered", async () => {
  const { DatabaseSync } = (await import("node:sqlite" as string)) as typeof import("node:sqlite");
  const dir = mkdtempSync(join(tmpdir(), "speak-to-me-chat-"));
  const db = new DatabaseSync(join(dir, "agent-session-domain.db"));
  db.exec(`CREATE TABLE journal_items (session_id TEXT, epoch TEXT, item_id TEXT, kind TEXT, message_role TEXT, assistant_prose INTEGER,
    lifecycle_state TEXT, payload_json TEXT, hidden INTEGER, root INTEGER, sequence INTEGER, sequence_index INTEGER, ordinal INTEGER)`);
  const add = db.prepare("INSERT INTO journal_items VALUES ('QS', 'e', ?, ?, ?, ?, ?, ?, 0, 1, ?, 0, 0)");
  let n = 0;
  const row = (id: string, kind: string, role: string | null, payload: object) => add.run(id, kind, role, 0, null, JSON.stringify(payload), ++n);
  row("m1", "message", "user", { observedAt: 86_003_000, body: { blocks: [{ type: "text", text: "Go" }] } });
  row("t1", "turn", null, { body: { state: "running" } });
  const before = process.env.ORCA_USER_DATA_PATH;
  process.env.ORCA_USER_DATA_PATH = dir;
  const { replies: chatReplies } = await import("../src/sources/chat.ts");
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 86_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  const spoken: string[] = [];
  background.start({
    chats: async () => [{ id: "chat:QS", epoch: "e", title: "QS" }],
    revisions: async () => new Map([["QS", String(n)]]),
    chatReplies: (sid, epoch) => chatReplies(sid, epoch),
    lastAsked: async () => 1,
    pulse: async () => ({ conversationId: "chat:QS", fingerprint: "" }),
    replies: async () => [],
    speak: () => new Promise(() => {}),
    synth: (text) => (spoken.push(text), new Promise(() => {})),
    log: () => {},
  });
  background.panelPulse(false, { ...(prefs as object), notes: false } as never);
  try {
    await run(2);
    // Asked after the chat was first looked at, so it is new.
    row("q1", "question", null, { body: { question: "Which colour?" } });
    await run(4);
    assert.equal(spoken.filter((s) => s.includes("Which colour")).length, 1, JSON.stringify(spoken));
    background.stopReading();
    // A choice is picked in Orca and the agent asks the next question in the same turn.
    db.prepare("UPDATE journal_items SET payload_json = ? WHERE item_id = 'q1'").run(JSON.stringify({ body: { question: "Which colour?", state: "resolved" } }));
    row("q2", "question", null, { body: { question: "Which size?" } });
    await run(4);
    assert.equal(spoken.filter((s) => s.includes("Which size")).length, 1, JSON.stringify(spoken));
    assert.equal(spoken.filter((s) => s.includes("Which colour")).length, 1);
  } finally {
    background.stop();
    mock.timers.reset();
    db.close();
    if (before === undefined) delete process.env.ORCA_USER_DATA_PATH;
    else process.env.ORCA_USER_DATA_PATH = before;
  }
});

test("skipping a reply also ends the speech still being made for it", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 76_000_000 });
  const run = async (seconds: number) => {
    for (let i = 0; i < seconds; i++) {
      mock.timers.tick(1_000);
      for (let k = 0; k < 50; k++) await new Promise((resolve) => setImmediate(resolve));
    }
  };
  let revision = "1";
  let replies: Reply[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  background.start({
    chats: async () => [{ id: "chat:SK", epoch: "e", title: "SK" }],
    revisions: async () => new Map([["SK", revision]]),
    chatReplies: async () => replies,
    lastAsked: async () => 1,
    pulse: async () => ({ conversationId: "chat:SK", fingerprint: "" }),
    replies: async () => [],
    speak: () => new Promise(() => {}),
    synth: (_text, _prosody, signal) => (signals.push(signal), new Promise(() => {})),
    log: () => {},
  });
  background.panelPulse(false, prefs);
  try {
    await run(2);
    const long = Array.from({ length: 12 }, (_, i) => `Sentence number ${i} is here to make several pieces.`).join(" ");
    replies = [{ ...reply("SK", "1"), answer: long, full: long } as Reply];
    revision = "2";
    await run(5);
    assert.ok(signals.length > 1, "several pieces were being made");
    background.skip();
    assert.ok(signals.every((s) => s?.aborted), "every piece's speech was told to stop");
  } finally {
    background.stop();
    mock.timers.reset();
  }
});
