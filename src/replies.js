/**
 * The shapes every reply source produces, and the one rule they share for turning an agent's turn
 * into something worth listening to.
 */
/** Agents coordinating through Orca answer each other with this when there is nothing to say. */
export const isSilent = (answer) => /^\s*NO_REPLY\s*$/.test(answer);
/**
 * Agents narrate while they work ("Let me check the config…") and then answer. The answer is the
 * text after the last tool call; when a turn ends on a tool call, the last text is the best guess.
 */
export function summarize(steps) {
    const texts = steps.flatMap((s) => (s.kind === "text" && s.text.trim() ? [s.text.trim()] : []));
    const lastTool = steps.findLastIndex((s) => s.kind === "tool");
    const tail = steps.slice(lastTool + 1).flatMap((s) => (s.kind === "text" && s.text.trim() ? [s.text.trim()] : []));
    const answer = (tail.length ? tail : texts.slice(-1)).join("\n\n");
    return { answer, full: texts.join("\n\n") };
}
/** A prompt shown as one short line. */
export function oneLine(text, max = 140) {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
/** Orca workspace ids look like "<uuid>::<path>"; folder workspaces have no path. */
export function pathOf(workspaceOrPath) {
    if (!workspaceOrPath || workspaceOrPath.startsWith("folder:"))
        return "";
    return (workspaceOrPath.includes("::") ? workspaceOrPath.split("::").pop() : workspaceOrPath).replace(/\/+$/, "");
}
/** "/workspace/sample" -> "sample"; Orca workspace ids look like "<uuid>::<path>". */
export function placeOf(workspaceOrPath) {
    if (!workspaceOrPath)
        return "";
    const path = workspaceOrPath.includes("::") ? workspaceOrPath.split("::").pop() : workspaceOrPath;
    if (path.startsWith("folder:"))
        return "";
    return path.replace(/\/+$/, "").split("/").pop() ?? "";
}
