/**
 * Which conversation the person is looking at in Orca right now.
 *
 * Orca saves its window layout in the active profile's `profile-state.db`: the active workspace
 * (`activeWorktreeId`), each workspace's active tab group, and each group's active tab. A chat tab's
 * id is `structured-agent-session-<chat session id>` (older ones are mapped in
 * `agent_session_tabs`). Like the chat journal this is Orca's private format, so every step
 * returns null rather than throwing, and the caller falls back to the conversation the person
 * last typed into.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { query } from "../sqlite.ts";
import { chatDb, orcaDir } from "./chat.ts";
function profileDb() {
    try {
        const index = JSON.parse(readFileSync(join(orcaDir(), "orca-profile-index.json"), "utf8"));
        const path = join(orcaDir(), "profiles", index.activeProfileId ?? "local-default", "profile-state.db");
        return existsSync(path) ? path : null;
    }
    catch {
        const fallback = join(orcaDir(), "profiles", "local-default", "profile-state.db");
        return existsSync(fallback) ? fallback : null;
    }
}
const TAB_PREFIX = "structured-agent-session-";
async function part(db, key) {
    const [row] = await query(db, "SELECT payload FROM profile_state_document_parts WHERE domain = 'workspaceSession' AND part_key = ?", [
        JSON.stringify(key),
    ]);
    return row ? JSON.parse(String(row.payload)) : undefined;
}
export async function focus() {
    const db = profileDb();
    if (!db)
        return null;
    try {
        const workspaceId = (await part(db, ["activeWorktreeId"]));
        if (!workspaceId)
            return null;
        const path = workspaceId.includes("::") ? workspaceId.split("::").pop() : null;
        const groupId = (await part(db, ["activeGroupIdByWorktree", workspaceId]));
        const groups = ((await part(db, ["tabGroups", workspaceId])) ?? []);
        const group = groups.find((g) => g.id === groupId) ?? groups[0];
        const tabId = group?.activeTabId ?? (await part(db, ["activeTabIdByWorktree", workspaceId]));
        if (!tabId)
            return { workspaceId, chatSessionId: null, path };
        if (tabId.startsWith(TAB_PREFIX))
            return { workspaceId, chatSessionId: tabId.slice(TAB_PREFIX.length), path };
        const [mapped] = await query(chatDb(), "SELECT session_id FROM agent_session_tabs WHERE tab_id = ?", [tabId]);
        return { workspaceId, chatSessionId: mapped ? String(mapped.session_id) : null, path };
    }
    catch {
        return null;
    }
}
