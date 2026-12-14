/** The plugin's shortcuts and the keys they can be changed to. No Node here: the panel uses it too. */
export const DEFAULTS = { toggleAutoRead: "Ctrl+M", skip: "DoubleTap+Ctrl", latest: "Ctrl+Alt+R" } as const;
export type Command = keyof typeof DEFAULTS;

const list = (modifier: string, keys: string[]) => keys.map((key) => `${modifier}+${key}`);
const fKeys = Array.from({ length: 12 }, (_, i) => `F${i + 1}`);
/** Free in Orca 1.4.307 on Windows; Alt+F4 and Alt+Space belong to Windows. */
export const FREE: { group: string; keys: string[] }[] = [
  { group: "Press twice", keys: ["DoubleTap+Ctrl", "DoubleTap+Alt", "DoubleTap+Shift"] },
  { group: "Ctrl and a letter", keys: list("Ctrl", [..."DGIJMOQU"]) },
  { group: "Ctrl and an F key", keys: list("Ctrl", fKeys) },
  { group: "Ctrl and a symbol", keys: list("Ctrl", ["Comma", "Period", "Slash", "Semicolon", "Quote", "Backslash", "Backquote", "Space"]) },
  { group: "Alt and an F key", keys: list("Alt", fKeys.filter((key) => key !== "F4")) },
  { group: "Alt and a letter (not with Korean typing on)", keys: list("Alt", [..."ABCDEFGHIJKLMNOPQRSTUVWXY"]) },
  { group: "Alt and a symbol", keys: list("Alt", ["Comma", "Period", "Slash", "Semicolon", "Quote", "Backslash", "Backquote", "BracketLeft", "BracketRight", "Minus", "Equal", "0"]) },
];

const SYMBOLS: Record<string, string> = {
  Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", Backslash: "\\", Backquote: "`",
  BracketLeft: "[", BracketRight: "]", Minus: "-", Equal: "=",
};
/** "DoubleTap+Ctrl" reads "Ctrl twice"; no key reads "None". */
export function label(key: string): string {
  if (!key) return "None";
  if (key.startsWith("DoubleTap+")) return `${key.slice("DoubleTap+".length)} twice`;
  return key.split("+").map((part) => SYMBOLS[part] ?? part).join("+");
}
