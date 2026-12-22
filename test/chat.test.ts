import assert from "node:assert/strict";
import { test } from "node:test";
import { questionText } from "../src/sources/chat.ts";

test("questionText reads one or several questions", () => {
  assert.equal(questionText({ body: { question: "  Which one?  " } }), "Which one?");
  assert.equal(questionText({ body: { questions: [{ question: "First?" }, { question: "Second?" }] } }), "First?\nSecond?");
  assert.equal(questionText(undefined), "");
});

test("questionText comes back empty on malformed payloads instead of throwing", () => {
  assert.equal(questionText({ body: { questions: "oops" as never } }), "");
  assert.equal(questionText({ body: { question: 42 as never } }), "");
  assert.equal(questionText({ body: { questions: [null] as never } }), "");
  assert.equal(questionText({ body: { questions: [{}] } }), "");
  assert.equal(questionText({}), "");
});

test("a question already answered or cancelled is not among the reply's questions", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { DatabaseSync } = (await import("node:sqlite" as string)) as typeof import("node:sqlite");
  const dir = mkdtempSync(join(tmpdir(), "speak-to-me-chat-"));
  const db = new DatabaseSync(join(dir, "agent-session-domain.db"));
  db.exec(`CREATE TABLE journal_items (session_id TEXT, epoch TEXT, item_id TEXT, kind TEXT, message_role TEXT, assistant_prose INTEGER,
    lifecycle_state TEXT, payload_json TEXT, hidden INTEGER, root INTEGER, sequence INTEGER, sequence_index INTEGER, ordinal INTEGER)`);
  const add = db.prepare("INSERT INTO journal_items VALUES ('S', 'e', ?, ?, ?, ?, ?, ?, 0, 1, ?, 0, 0)");
  let n = 0;
  const row = (kind: string, role: string | null, prose: number, state: string | null, payload: object) => add.run(`i${++n}`, kind, role, prose, state, JSON.stringify(payload), n);
  row("message", "user", 0, null, { observedAt: 1_000, body: { blocks: [{ type: "text", text: "Go" }] } });
  row("question", null, 0, null, { body: { question: "Answered by a choice?", state: "resolved" } });
  row("question", null, 0, "cancelled", { body: { question: "Cancelled?" } });
  row("question", null, 0, null, { body: { question: "Still open?" } });
  row("message", "assistant", 1, null, { body: { blocks: [{ type: "text", text: "Here it is." }] } });
  row("turn", null, 0, null, { body: { state: "completed" } });
  db.close();
  const before = process.env.ORCA_USER_DATA_PATH;
  process.env.ORCA_USER_DATA_PATH = dir;
  try {
    const { replies } = await import("../src/sources/chat.ts");
    const [only] = await replies("S", "e");
    assert.deepEqual(only.interrupts, ["Still open?"]);
    // Each question keeps its own item id, so the same words asked twice are still two questions.
    assert.deepEqual(only.interruptIds, ["i4"]);
  } finally {
    if (before === undefined) delete process.env.ORCA_USER_DATA_PATH;
    else process.env.ORCA_USER_DATA_PATH = before;
  }
});
