/**
 * Replies from Orca's chat view, for every agent it runs there (Claude, Codex, Antigravity, …).
 *
 * Orca keeps each chat as a journal of items in `agent-session-domain.db`: the person's messages,
 * the agent's text blocks, tool calls and a `turn` item per turn. The plugin API gives no access to
 * the conversation, so this reads that file directly, read-only. It is Orca's private format and
 * can change in any release; everything here fails soft and the panel says so.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { query, type Row } from "../sqlite.ts";
import { isSilent, oneLine, pathOf, placeOf, summarize, type Conversation, type Reply, type Step } from "../replies.ts";

/** Orca's data folder. On Windows it is %APPDATA%\\orca, not ~/.config/orca. */
export const orcaDir = () =>
  process.env.ORCA_USER_DATA_PATH ?? // the profile this Orca runs from
  process.env.ORCA_USER_DATA ??
  (process.platform === "win32" ? join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "orca") : join(homedir(), ".config", "orca"));
export const chatDb = () => join(orcaDir(), "agent-session-domain.db");

export const available = () => existsSync(chatDb());

type Record = {
  provider?: string;
  conversationName?: string;
  location?: { workspaceId?: string };
  lastTurn?: { prompt?: string };
  providerHandleChain?: { handle?: { sessionId?: string; threadId?: string; nativeId?: string } }[];
};

const parse = <T>(json: unknown): T | undefined => {
  try {
    return JSON.parse(String(json)) as T;
  } catch {
    return undefined;
  }
};

export type ChatConversation = Conversation & { epoch: string; nativeIds: string[]; home?: string };

/** Chats that have at least one reply, most recently active first. */
export async function conversations(limit = 40): Promise<ChatConversation[]> {
  const rows = await query(
    chatDb(),
    `SELECT r.session_id, r.record_json, s.epoch, s.last_activity_at,
            (SELECT MAX(json_extract(u.payload_json, '$.observedAt')) FROM journal_items u
              WHERE u.session_id = r.session_id AND u.epoch = s.epoch AND u.hidden = 0 AND u.prompt = 1
                AND json_extract(u.payload_json, '$.body.from') IS NULL) AS asked_at
       FROM agent_session_records r JOIN journal_chat_state s USING (session_id)
      WHERE s.epoch IS NOT NULL
        AND EXISTS (SELECT 1 FROM journal_items i
                     WHERE i.session_id = r.session_id AND i.epoch = s.epoch
                       AND i.hidden = 0 AND i.message_role = 'assistant' AND i.assistant_prose = 1)
      ORDER BY s.last_activity_at DESC LIMIT ?`,
    [limit],
  );
  return rows.map((row) => {
    const record = parse<Record>(row.record_json) ?? {};
    const nativeIds = (record.providerHandleChain ?? [])
      .map((link) => link.handle?.sessionId ?? link.handle?.threadId ?? link.handle?.nativeId)
      .filter((id): id is string => typeof id === "string");
    return {
      id: `chat:${row.session_id}`,
      source: "chat" as const,
      agent: record.provider ?? "agent",
      title: record.conversationName || oneLine(record.lastTurn?.prompt ?? "", 80) || "Chat",
      place: placeOf(record.location?.workspaceId),
      path: pathOf(record.location?.workspaceId),
      updatedAt: Number(row.last_activity_at) || 0,
      askedAt: Number(row.asked_at) || 0,
      epoch: String(row.epoch),
      nativeIds,
      home: typeof (record as { launchDirectory?: unknown }).launchDirectory === "string" ? (record as { launchDirectory: string }).launchDirectory : undefined,
    };
  });
}

type Payload = {
  body?: {
    kind?: string;
    role?: string;
    state?: string;
    blocks?: { type?: string; text?: string }[];
    from?: unknown;
    question?: string;
    questions?: { question?: string }[];
  };
  turnScope?: { turnItemId?: string };
  observedAt?: number;
};

/** What a `question` item asks, as one line per question; empty for malformed payloads. */
export function questionText(payload: Payload | undefined): string {
  const list = payload?.body?.questions;
  const questions = (Array.isArray(list) ? list : [])
    .map((q) => (typeof q?.question === "string" ? q.question.trim() : ""))
    .filter((q): q is string => !!q);
  if (questions.length) return questions.join("\n");
  const single = payload?.body?.question;
  return typeof single === "string" ? single.trim() : "";
}

/** The states Orca gives a question nobody waits on any more. */
const CLOSED_QUESTION = new Set(["resolved", "cancelled"]);

const textOf = (payload: Payload | undefined) =>
  (payload?.body?.blocks ?? []).flatMap((b) => (b.type === "text" && b.text ? [b.text] : [])).join("\n");

/**
 * The newest `limit` replies of one chat, oldest first. A reply runs from one of the person's
 * messages to the next; its `turn` item says whether the agent has finished.
 */
export async function replies(sessionId: string, epoch: string, limit = 30): Promise<Reply[]> {
  // Only rows that matter for reading, newest first, so a long chat costs the same as a short one.
  const rows: Row[] = await query(
    chatDb(),
    // Tool calls only mark where narration ends, so their (large) payloads are not loaded.
    `SELECT item_id, kind, message_role, assistant_prose, lifecycle_state,
            CASE WHEN kind IN ('tool-call', 'diff') THEN NULL ELSE payload_json END AS payload_json
       FROM journal_items
      WHERE session_id = ? AND epoch = ? AND hidden = 0 AND root = 1
        AND (kind IN ('turn', 'tool-call', 'diff', 'question') OR (kind = 'message' AND message_role IN ('user', 'assistant')))
      ORDER BY sequence DESC, sequence_index DESC, ordinal DESC
      LIMIT 3000`,
    [sessionId, epoch],
  );
  rows.reverse();

  type Draft = { id: string; at: number; prompt: string; fromAgent: boolean; steps: Step[]; turnState?: string; interrupts: string[]; interruptIds: string[] };
  const drafts: Draft[] = [];
  let draft: Draft | undefined;
  for (const row of rows) {
    const payload = parse<Payload>(row.payload_json);
    if (row.kind === "message" && row.message_role === "user") {
      const fromAgent = payload?.body?.from != null;
      draft = { id: String(row.item_id), at: payload?.observedAt ?? 0, prompt: oneLine(textOf(payload)), fromAgent, steps: [], interrupts: [], interruptIds: [] };
      drafts.push(draft);
      continue;
    }
    if (!draft) {
      // The window starts mid-turn: keep its replies under an unnamed prompt.
      draft = { id: `${sessionId}:head`, at: payload?.observedAt ?? 0, prompt: "", fromAgent: false, steps: [], interrupts: [], interruptIds: [] };
      drafts.push(draft);
    }
    if (row.kind === "turn") draft.turnState = payload?.body?.state ?? String(row.lifecycle_state ?? "");
    else if (row.kind === "question") {
      const asked = questionText(payload);
      // Answered (a choice picked) or cancelled: nothing is left to ask. Read where a turn's state is read.
      const state = payload?.body?.state ?? String(row.lifecycle_state ?? "");
      if (asked && !CLOSED_QUESTION.has(state)) draft.interrupts.push(asked), draft.interruptIds.push(String(row.item_id));
    } else if (row.kind === "message" && Number(row.assistant_prose) === 1) draft.steps.push({ kind: "text", text: textOf(payload) });
    else if (row.kind === "tool-call" || row.kind === "diff") draft.steps.push({ kind: "tool" });
  }

  // Orca folds messages sent mid-turn into the running turn, and a new turn's item can land before its
  // prompt, so per-reply turn items can say done too early. The chat's newest turn item says whether
  // the agent is still working at all; auto-read waits for that.
  const newestTurn = rows.findLast((r) => r.kind === "turn");
  const idle = newestTurn ? (parse<Payload>(newestTurn.payload_json)?.body?.state ?? String(newestTurn.lifecycle_state ?? "")) !== "running" : true;
  return drafts
    // A turn that is only a question still has something the person must answer.
    .filter((d) => d.steps.some((s) => s.kind === "text") || d.interrupts.length)
    .slice(-limit)
    .map((d, i, all) => {
      const { answer, full } = summarize(d.steps);
      // Ready to read aloud: it ends with the agent's text (not a progress note followed by tool calls that
      // moved under a message sent mid-turn), and the agent stopped or the person has written again since.
      const ready = d.steps.at(-1)?.kind === "text" && (idle || d !== drafts.at(-1));
      // A turn with no turn item yet is done once a later prompt exists.
      // When the agent has stopped, every reply is finished, even one whose turn item landed under an earlier prompt.
      const done = idle || (d.turnState ? d.turnState !== "running" : i < all.length - 1);
      // Notes written while working: text that a tool call came after, so it won't grow any more.
      const lastTool = d.steps.findLastIndex((s) => s.kind === "tool");
      const notes = d.steps.slice(0, Math.max(0, lastTool)).flatMap((s) => (s.kind === "text" && s.text.trim() ? [s.text.trim()] : []));
      return { id: `chat:${sessionId}:${d.id}`, conversationId: `chat:${sessionId}`, at: d.at, prompt: d.prompt, fromAgent: d.fromAgent, answer, full, done, idle, ready, notes, interrupts: d.interrupts.length ? d.interrupts : undefined, interruptIds: d.interrupts.length ? d.interruptIds : undefined };
    })
    .filter((r) => !isSilent(r.answer));
}

/** When the person last wrote in a chat (agent mail excluded), in ms; 0 if never. */
export async function lastAsked(sessionId: string): Promise<number> {
  const [row] = await query(
    chatDb(),
    `SELECT MAX(json_extract(payload_json, '$.observedAt')) AS at FROM journal_items
      WHERE session_id = ? AND hidden = 0 AND kind = 'message' AND message_role = 'user'
        AND json_extract(payload_json, '$.body.from') IS NULL`,
    [sessionId],
  );
  return Number(row?.at) || 0;
}

/** Every chat's revision in one lookup: session id -> "epoch:last_sequence". */
export async function revisions(): Promise<Map<string, string>> {
  const rows = await query(chatDb(), `SELECT session_id, epoch, last_sequence FROM journal_chat_state`);
  return new Map(rows.map((r) => [String(r.session_id), `${r.epoch}:${r.last_sequence}`]));
}

/** Grows with every change to one chat, so polling it costs one indexed lookup. */
export async function revision(sessionId: string): Promise<string> {
  const [row] = await query(chatDb(), `SELECT last_sequence, epoch FROM journal_chat_state WHERE session_id = ?`, [sessionId]);
  return row ? `${row.epoch}:${row.last_sequence}` : "";
}
