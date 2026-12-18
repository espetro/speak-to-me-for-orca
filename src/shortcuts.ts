/**
 * Lets the panel pick this plugin's shortcuts from the keys Orca leaves free. A plugin cannot set a
 * shortcut through Orca's API, so the choice goes where Orca's own Shortcuts page puts it:
 * ~/.orca/keybindings.json. Orca reads that file when it starts, or on "Reload from disk".
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULTS, free, label, type Command } from "./keys.ts";

export const FILE = join(homedir(), ".orca", "keybindings.json");
const PLUGIN = "impinethanku.speak-to-me";
const COMMANDS = Object.keys(DEFAULTS) as Command[];

type Json = Record<string, unknown>;
const object = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const id = (command: Command) => `plugin:${PLUGIN}/speakToMe.${command}`;
const platform = () => (process.platform === "win32" || process.platform === "darwin" ? process.platform : "linux");
const canonical = (key: string) => key.replace(/\bMod\b/, process.platform === "darwin" ? "Cmd" : "Ctrl");
const keysOf = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === "string").map(canonical);

function read(file: string): Json {
  if (!existsSync(file)) return {};
  const text = readFileSync(file, "utf8").replace(/^﻿/, "");
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not a JSON object");
  return parsed as Json;
}

/** Every shortcut set by hand, this computer's over the shared ones. */
const chosen = (document: Json): Json => ({ ...object(document.keybindings), ...object(object(document.platforms)[platform()]) });

const inUse = (set: Json, command: Command) => (id(command) in set ? (keysOf(set[id(command)])[0] ?? "") : DEFAULTS[command]);

export function shortcuts(file = FILE) {
  let set: Json = {};
  try {
    set = chosen(read(file));
  } catch {
    // An unreadable file: Orca uses the defaults too.
  }
  const current = Object.fromEntries(COMMANDS.map((c) => [c, inUse(set, c)])) as Record<Command, string>;
  // Keys given to anything else, and any beyond the first of this plugin's own commands (the first is in `current`).
  const own = new Set(COMMANDS.map(id));
  const taken = new Set(Object.entries(set).flatMap(([action, value]) => keysOf(value).slice(own.has(action) ? 1 : 0)));
  return {
    current,
    /** The default keys that can be picked again. */
    defaults: Object.values(DEFAULTS).filter((key) => !taken.has(key)) as string[],
    groups: free(process.platform).map(({ group, keys }) => ({ group, keys: keys.filter((key) => !taken.has(key)) })),
    /** The panel names the keys the way this computer does. */
    platform: process.platform as string,
  };
}

/** Saves `key` ("" for none) for `command` and leaves everything else in the file as it was. */
export function setShortcut(command: string, key: string, file = FILE) {
  if (!COMMANDS.includes(command as Command)) throw new Error("Unknown shortcut.");
  const mine = command as Command;
  const { current, defaults, groups } = shortcuts(file);
  const allowed = !key || (key === DEFAULTS[mine] && defaults.includes(key)) || groups.some((g) => g.keys.includes(key));
  if (!allowed || (key && COMMANDS.some((c) => c !== mine && current[c] === key))) throw new Error(`${label(key, process.platform)} is already used.`);
  let document: Json;
  try {
    document = read(file);
  } catch {
    throw new Error(`Orca's shortcut file could not be read, so nothing was changed: ${file}`);
  }
  const platforms = object(document.platforms);
  const here = { ...object(platforms[platform()]), [id(mine)]: key ? [key] : [] };
  const next = { version: 1, ...document, keybindings: object(document.keybindings), platforms: { darwin: {}, linux: {}, win32: {}, ...platforms, [platform()]: here } };
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.speak-to-me.tmp`;
  writeFileSync(temporary, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(temporary, file);
  return shortcuts(file);
}
