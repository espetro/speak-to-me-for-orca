import { test } from "node:test";
import assert from "node:assert/strict";
import { isSilent, placeOf, summarize } from "../src/replies.ts";
import { testing } from "../src/sources/transcripts.ts";
test("the answer is the text after the last tool call", () => {
    const { answer, full } = summarize([
        { kind: "text", text: "Let me check." },
        { kind: "tool" },
        { kind: "text", text: "Found it." },
        { kind: "text", text: "Here is the fix." },
    ]);
    assert.equal(answer, "Found it.\n\nHere is the fix.");
    assert.equal(full, "Let me check.\n\nFound it.\n\nHere is the fix.");
});
test("a turn ending on a tool call falls back to its last text", () => {
    assert.equal(summarize([{ kind: "text", text: "Working on it." }, { kind: "tool" }]).answer, "Working on it.");
});
test("workspace ids and paths become a folder name", () => {
    assert.equal(placeOf("fec9ff6b::/workspace/sample"), "sample");
    assert.equal(placeOf("folder:09110ec1"), "");
    assert.equal(placeOf(undefined), "");
});
test("NO_REPLY is silent", () => {
    assert.ok(isSilent(" NO_REPLY\n"));
    assert.ok(!isSilent("No reply needed, all done."));
});
const claude = (lines) => testing.claudeReplies(lines, Date.now(), "claude:x");
test("Claude transcripts: one reply per typed prompt; tool results and commands are not prompts", () => {
    const replies = claude([
        { type: "user", timestamp: "2026-11-23T10:00:00Z", message: { content: "Fix the bug" } },
        { type: "assistant", message: { content: [{ type: "text", text: "Looking." }, { type: "tool_use" }] } },
        { type: "user", message: { content: [{ type: "tool_result" }] } },
        { type: "assistant", message: { content: [{ type: "text", text: "Fixed it." }] } },
        { type: "system", subtype: "turn_duration" },
        { type: "user", message: { content: "<command-name>/clear</command-name>" } },
        { type: "user", timestamp: "2026-11-23T10:05:00Z", message: { content: [{ type: "text", text: "Thanks" }] } },
        { type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "subagent chatter" }] } },
        { type: "assistant", message: { content: [{ type: "text", text: "Any time." }] } },
    ]);
    assert.equal(replies.length, 2);
    assert.deepEqual(replies.map((r) => [r.prompt, r.answer, r.done]), [
        ["Fix the bug", "Fixed it.", true],
        ["Thanks", "Any time.", false],
    ]);
});
test("Codex transcripts: agent messages, tool calls and task_complete", () => {
    const replies = testing.codexReplies([
        { type: "event_msg", timestamp: "2026-11-23T10:00:00Z", payload: { type: "user_message", message: "Review this" } },
        { type: "event_msg", payload: { type: "agent_message", message: "Reading files." } },
        { type: "response_item", payload: { type: "function_call" } },
        { type: "event_msg", payload: { type: "agent_message", message: "Looks good." } },
        { type: "event_msg", payload: { type: "task_complete" } },
    ], Date.now(), "codex:y");
    assert.deepEqual(replies.map((r) => [r.prompt, r.answer, r.done]), [["Review this", "Looks good.", true]]);
});
