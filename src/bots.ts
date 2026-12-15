/** Orca's bots live in ~/.orca/bots/<folder>, each with its name in bot.json. */
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

const BOTS = join(homedir(), ".orca", "bots");

export function bots(root = BOTS): { folder: string; name: string }[] {
  let folders: string[] = [];
  try {
    folders = readdirSync(root);
  } catch {
    return []; // no bots yet
  }
  return folders
    .flatMap((folder) => {
      try {
        const { name } = JSON.parse(readFileSync(join(root, folder, "bot.json"), "utf8")) as { name?: string };
        return name ? [{ folder, name }] : [];
      } catch {
        return []; // not a bot's folder
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The folder name of the bot whose home (or a folder in it) `home` is. */
export function botFolder(home: string | undefined, root = BOTS): string | undefined {
  if (!home) return undefined;
  const same = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);
  const path = resolve(home);
  const prefix = resolve(root) + sep;
  return same(path).startsWith(same(prefix)) ? path.slice(prefix.length).split(sep)[0] : undefined;
}
