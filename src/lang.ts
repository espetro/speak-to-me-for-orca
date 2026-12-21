/**
 * Language tags for speech: what the person picked, what a voice implies, and what is safe to
 * put in SSML. Shared by the worker and the panel, so it must stay free of Node imports.
 */

/** The setting's "no choice" values: the voice's own language is used. */
export const LANG_AUTO = "auto";

const TAG = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,3}$/;

/**
 * A usable BCP-47-ish tag, or undefined for "no preference". Anything else is refused rather than
 * escaped, since the value ends up inside an SSML attribute.
 */
export function normalizeLang(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  const tag = input.trim();
  if (!tag || tag === LANG_AUTO || tag === "detect") return undefined;
  if (tag.length > 35 || !TAG.test(tag)) return undefined;
  return tag;
}

/**
 * The locale an Edge voice name implies: "en-US-AvaMultilingualNeural" -> "en-US". Voice names
 * never contain a hyphen, so the locale is everything before the last one. A fallback only: the
 * panel knows the real Locale from the voice list and sends it explicitly.
 */
export function edgeLocale(shortName: string): string | undefined {
  const name = shortName.replace(/Neural$/, "");
  const at = name.lastIndexOf("-");
  if (at <= 0) return undefined;
  const locale = name.slice(0, at);
  return TAG.test(locale) ? locale : undefined;
}

/** "en_US" (say, SAPI) -> "en-US". */
export function bcp47(tag: string | undefined): string | undefined {
  if (!tag) return undefined;
  const out = tag.replace(/_/g, "-");
  return TAG.test(out) ? out : undefined;
}
