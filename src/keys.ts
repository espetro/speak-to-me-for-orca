/** The plugin's shortcuts and the keys they can be changed to. No Node here: the panel uses it too. */
export const DEFAULTS = { toggleAutoRead: "Ctrl+M", skip: "DoubleTap+Ctrl", latest: "Ctrl+Alt+R" } as const;
export type Command = keyof typeof DEFAULTS;

type Groups = { group: string; keys: string[] }[];
const list = (modifier: string, keys: string[]) => keys.map((key) => `${modifier}+${key}`);
const fKeys = Array.from({ length: 12 }, (_, i) => `F${i + 1}`);
/** Free in Orca 1.4.307 on Windows; Alt+F4 and Alt+Space belong to Windows. */
const WINDOWS: Groups = [
  { group: "Press twice", keys: ["DoubleTap+Ctrl", "DoubleTap+Alt", "DoubleTap+Shift"] },
  { group: "Ctrl and a letter", keys: list("Ctrl", [..."DGIJMOQU"]) },
  { group: "Ctrl and an F key", keys: list("Ctrl", fKeys) },
  { group: "Ctrl and a symbol", keys: list("Ctrl", ["Comma", "Period", "Slash", "Semicolon", "Quote", "Backslash", "Backquote", "Space"]) },
  { group: "Alt and an F key", keys: list("Alt", fKeys.filter((key) => key !== "F4")) },
  { group: "Alt and a letter (not with Korean typing on)", keys: list("Alt", [..."ABCDEFGHIJKLMNOPQRSTUVWXY"]) },
  { group: "Alt and a symbol", keys: list("Alt", ["Comma", "Period", "Slash", "Semicolon", "Quote", "Backslash", "Backquote", "BracketLeft", "BracketRight", "Minus", "Equal", "0"]) },
];

/**
 * Free in Orca 1.4.310 on a Mac. Left out: Option with a letter or symbol (it types a character),
 * Control with the letters macOS text boxes and terminals use, and what macOS keeps for itself.
 * With Korean typing on, Control and a letter reaches Orca as the Korean letter, which it matches to no shortcut on a Mac.
 */
const MAC: Groups = [
  { group: "Press twice", keys: ["DoubleTap+Ctrl", "DoubleTap+Alt", "DoubleTap+Shift", "DoubleTap+Cmd"] },
  { group: "Control and a letter (not with Korean typing on)", keys: list("Ctrl", [..."GIJMQ"]) },
  { group: "Control and a symbol", keys: list("Ctrl", ["Comma", "Period", "Slash", "Semicolon", "Quote", "Backquote", "Equal"]) },
  { group: "Command", keys: list("Cmd", ["G", "O", "Period", "Slash", "Semicolon", "Quote", "Backslash"]) },
  { group: "Control, Option and a letter", keys: list("Ctrl+Alt", [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"]) },
];

/** None where the free keys were not checked. */
export const free = (platform: string): Groups => (platform === "win32" ? WINDOWS : platform === "darwin" ? MAC : []);

const MAC_NAMES: Record<string, string> = { Ctrl: "Control", Alt: "Option", Cmd: "Command" };
const SYMBOLS: Record<string, string> = {
  Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", Backslash: "\\", Backquote: "`",
  BracketLeft: "[", BracketRight: "]", Minus: "-", Equal: "=",
};
/** "DoubleTap+Ctrl" reads "Ctrl twice"; no key reads "None". */
export function label(key: string, platform = "win32"): string {
  if (!key) return "None";
  const name = (part: string) => SYMBOLS[part] ?? (platform === "darwin" ? MAC_NAMES[part] : undefined) ?? part;
  if (key.startsWith("DoubleTap+")) return `${name(key.slice("DoubleTap+".length))} twice`;
  return key.split("+").map(name).join("+");
}
