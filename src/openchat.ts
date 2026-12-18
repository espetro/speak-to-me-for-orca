/**
 * Shows a chat in Orca. The plugin API has no call for that, so this runs Orca's own CLI,
 * the way the Ask Me plugin opens the chat a question came from.
 */
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

/** Where Orca keeps its CLI next to the app; on Linux `orca` is the screen reader, so Orca's is `orca-ide`. */
export function bundledClis(exe = process.execPath, platform = process.platform): string[] {
  if (platform === "win32") return ["orca.exe", "orca.cmd"].map((name) => join(dirname(exe), "resources", "bin", name));
  if (platform !== "darwin") return [join(dirname(exe), "resources", "bin", "orca-ide")];
  const found: string[] = []; // .../Orca.app/Contents/MacOS/Orca, or a helper app further in
  for (let up = dirname(exe); up !== dirname(up); up = dirname(up)) if (basename(up) === "Contents") found.push(join(up, "Resources", "bin", "orca"));
  return found;
}

/** The CLI to run: Orca's own first, then the one on PATH. Empty `path` means a bare name for the shell to find. */
async function cli(): Promise<string> {
  if (process.env.ORCA_CLI_COMMAND) return process.env.ORCA_CLI_COMMAND;
  for (const path of bundledClis()) if (await access(path).then(() => true, () => false)) return path;
  return process.platform === "linux" ? "orca-ide" : "orca";
}

/** Never an option and never a control character: enough when no shell reads the line. */
const PLAIN = /^(?!-)[^\u0000-\u001f\u007f]+$/u;
/**
 * When cmd.exe reads the line (a .cmd CLI on Windows) only these get through: letters, digits, spaces and . _ : @ -,
 * and, after --worktree, a workspace path without anything cmd.exe reads. Anything else is refused rather than escaped.
 */
const SAFE = /^(?!-)[\p{L}\p{N} ._:@-]+$/u;
/** The only options this file passes; a value never gets through as one. */
const FLAGS = new Set(["--bot", "--focus", "--terminal", "--worktree", "--json"]);
/** Options followed by a value. */
const TAKES_VALUE = new Set(["--bot", "--terminal", "--worktree"]);
/** "id:<workspace id>" as built by openChat. */
const WORKSPACE_ARG = /^id:(?!-)[^"%^&|<>!`$;\r\n]+$/;
const SAFE_PATH = /^[^"%^&|<>!\r\n]+$/;

/** A value from Orca (chat id, bot name, handle) checked before it goes next to an option; never an option itself. */
export function value(text: string): string {
  if (!PLAIN.test(text)) throw new Error(`unexpected characters in ${JSON.stringify(text)}`);
  return text;
}

/** A workspace id from Orca, such as "<repo id>::/Users/me/R&D" or "<repo id>::C:\\work": a path, never an option. */
export function workspace(text: string): string {
  return value(text);
}

/** How to run `exe`: a program directly, or (Windows only) a .cmd through cmd.exe, which needs a shell. */
export function invocation(exe: string, args: string[], platform = process.platform): { file: string; args: string[]; shell: boolean } {
  // An option is never taken as the value of the option before it.
  for (const [i, arg] of args.entries())
    if (!(FLAGS.has(arg) && !TAKES_VALUE.has(args[i - 1] ?? "")) && !PLAIN.test(arg)) throw new Error(`unexpected characters in ${JSON.stringify(arg)}`);
  const bare = !/[\\/]/.test(exe);
  const script = platform === "win32" && (bare || /\.(cmd|bat)$/i.test(exe));
  if (!script) return { file: exe, args, shell: false };
  if (!SAFE_PATH.test(exe)) throw new Error("Orca's CLI path has characters the shell would read");
  // cmd.exe reads this line: only plain names, and a workspace path only as the value of --worktree.
  for (const [i, arg] of args.entries())
    if (!FLAGS.has(arg) && !SAFE.test(arg) && !(args[i - 1] === "--worktree" && WORKSPACE_ARG.test(arg))) throw new Error(`unexpected characters in ${JSON.stringify(arg)}`);
  // Unquoted when found on PATH: a quoted bare name gives .cmd files a wrong %~dp0.
  const quote = (a: string) => (a.includes(" ") ? `"${a}"` : a);
  return { file: [bare ? exe : `"${exe}"`, ...args.map(quote)].join(" "), args: [], shell: true };
}

async function orca(args: string[]): Promise<Record<string, unknown>> {
  const run = invocation(await cli(), [...args, "--json"]);
  const { error, stdout } = await new Promise<{ error: Error | null; stdout: string }>((resolve) =>
    execFile(run.file, run.args, { shell: run.shell, windowsHide: true, timeout: 15_000, cwd: homedir() }, (error, out) =>
      resolve({ error, stdout: String(out ?? "") }),
    ),
  );
  let reply: { ok?: boolean; result?: Record<string, unknown>; error?: { message?: string } } | undefined;
  try {
    reply = JSON.parse(stdout);
  } catch {
    // no JSON: the exit says what happened
  }
  // A failed run is a failure even when it printed something; its own message is the best reason.
  if (error || !reply || reply.ok === false) throw new Error(reply?.error?.message ?? error?.message ?? `orca ${args[0]} printed no JSON`);
  return reply.result ?? {};
}

/** `id` is the plugin's "chat:<session id>"; `bot` the bot's name when the chat is a bot's, else "". */
export async function openChat(id: string, bot: string): Promise<void> {
  // Every value is checked on its own, so one that looks like an option is refused, not passed as one.
  const sid = value(id.replace(/^chat:/, ""));
  // A bot's home is a folder workspace, which "worktree activate" refuses; this also reopens a closed chat.
  if (bot) return void (await orca(["bot", "chats", "open", sid, "--bot", value(bot), "--focus"]));
  const places = (await orca(["agent", "show", `orca_session_id:${sid}`])).places as Record<string, unknown>[] | undefined;
  const place = places?.[0] ?? {};
  const terminal = place.terminalHandle ?? place.terminal ?? place.handle;
  if (terminal && place.kind === "terminal") return void (await orca(["terminal", "switch", "--terminal", value(String(terminal))]));
  if (String(place.worktreeId).startsWith("folder:") && place.workspace) return void (await orca(["bot", "chats", "open", sid, "--bot", value(String(place.workspace)), "--focus"]));
  if (place.worktreeId) return void (await orca(["worktree", "activate", "--worktree", `id:${workspace(String(place.worktreeId))}`]));
  throw new Error("Orca no longer has this chat.");
}
