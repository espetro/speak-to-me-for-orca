/**
 * Voice ids and which engine makes them. Shared by the worker and the panel, so it must stay free
 * of Node imports. An id is "<engine>:<name>" for every offline engine; Edge voices have no prefix.
 */

export const OFFLINE_ENGINES = ["win", "say", "pocket", "sherpa", "espeak", "flite", "custom"] as const;
export type OfflineEngine = (typeof OFFLINE_ENGINES)[number];

/** Edge Read Aloud voice names end in "Neural"; everything else is one of ours. */
export const isOfflineVoice = (shortName: string) => OFFLINE_ENGINES.some((engine) => shortName.startsWith(`${engine}:`));

/** Which engine a voice id belongs to; undefined for the online Edge service. */
export function engineOf(shortName: string): OfflineEngine | undefined {
  return OFFLINE_ENGINES.find((engine) => shortName.startsWith(`${engine}:`));
}

/**
 * The panel's server-voice settings, carried in prefs so the worker can synthesize with them. `oldModels`
 * are the models set before: with the voice box empty a voice was listed and saved under the model's name.
 */
export type ServerConfig = { url?: string; key?: string; model?: string; voice?: string; oldModels?: string[] };

/** The settings with another model; the one it replaces joins `oldModels`, so a voice saved under it is never sent as a voice. */
export function withModel<T extends ServerConfig>(config: T, model: string): T {
  const old = config.model?.trim() ?? "";
  const oldModels = config.oldModels ?? [];
  return { ...config, model, oldModels: old && old !== model && !oldModels.includes(old) ? [...oldModels, old] : oldModels };
}

/** A TTS server voice ("api:fastspeech"): any OpenAI-compatible endpoint the person points at. */
export const API_VOICE = "api:";
export const isApiVoice = (shortName: string) => shortName.startsWith(API_VOICE);

/** "say:Alex" -> "Alex"; an Edge name comes back unchanged. */
export const localName = (shortName: string) => {
  if (isApiVoice(shortName)) return shortName.slice(API_VOICE.length);
  const engine = engineOf(shortName);
  return engine ? shortName.slice(engine.length + 1) : shortName;
};

/** Where text goes when read with a voice: Microsoft, this computer, or the person's own server. */
export type VoiceClass = "edge" | "offline" | "server";
export const voiceClass = (shortName: string): VoiceClass => (isApiVoice(shortName) ? "server" : isOfflineVoice(shortName) ? "offline" : "edge");

/** How far the text travels with each class: this computer, the person's own server, Microsoft. */
const EXPOSURE: Record<VoiceClass, number> = { offline: 0, server: 1, edge: 2 };
/**
 * Whether the usual voice may read what a failed voice (a bot's own) could not. Never onto a more
 * exposed service: text meant for this computer or the person's server is never sent to Microsoft
 * instead, and offline text never leaves the computer. The panel and the worker both ask this.
 */
export const mayFallBack = (failed: string, usual: string) => EXPOSURE[voiceClass(usual)] <= EXPOSURE[voiceClass(failed)];

/** The primary language subtag decides the match: picking "English (US)" keeps en-GB voices too. */
export const sameLanguage = (locale: string, lang: string) => locale.split("-")[0]?.toLowerCase() === lang.split("-")[0]?.toLowerCase();

/**
 * The voices offered for a language filter: matches, plus voices with no known locale (flite,
 * sherpa, custom — they cannot be ruled out), plus the current voice whatever its language.
 * Filtering narrows what is offered; it never hides or replaces what the person already picked.
 */
export function offeredVoices<T extends { ShortName: string; Locale: string }>(voices: T[], lang: string, current: string): T[] {
  if (!lang) return voices;
  return voices.filter((v) => !v.Locale || sameLanguage(v.Locale, lang) || v.ShortName === current);
}

/**
 * The voice list after asking the worker, with the copy saved before. Without Microsoft's list (no
 * connection) only offline and server voices come back: a server voice is no sign that the online
 * list came, so the saved online voices are kept with them and `complete` is false, to ask again next
 * time. The same for an engine of this computer whose list failed (`failed`, from the worker: "edge"
 * or an engine such as "win"): its saved voices are kept, since a failed list is not an empty one.
 * `warn` says the panel tells the person a list could not be loaded, and `missing` which one, only for the
 * voice in use: an online voice whose list did not come this time (it reads from the saved copy), a voice
 * of this computer whose engine's list failed, or a voice with none of its kind in the list. A server
 * voice is never told about the other lists: it is made from the panel's settings, not asked for.
 */
export function freshVoices<T extends { ShortName: string; Offline?: boolean }>(fetched: T[], saved: T[], current: string, failed: readonly string[] = []): { voices: T[]; complete: boolean; warn: boolean; missing?: "edge" | "offline" } {
  const offline = (v: T) => v.Offline === true || isOfflineVoice(v.ShortName);
  const online = (v: T) => !offline(v) && !isApiVoice(v.ShortName);
  const onlineCame = !failed.includes("edge") && (!fetched.length || fetched.some(online));
  const failedEngine = (v: T) => offline(v) && failed.some((engine) => engine === engineOf(v.ShortName));
  const listed = new Set(fetched.map((v) => v.ShortName));
  const keep = (test: (v: T) => boolean) => saved.filter((v) => test(v) && !listed.has(v.ShortName));
  const complete = onlineCame && !failed.some((list) => list !== "edge");
  const voices = [...(onlineCame ? [] : keep(online)), ...fetched, ...keep(failedEngine)];
  const kind = voiceClass(current);
  const missing =
    kind === "edge" && (!onlineCame || !voices.some(online))
      ? "edge"
      : kind === "offline" && (failed.includes(engineOf(current) ?? "") || !voices.some(offline))
        ? "offline"
        : undefined;
  return { voices, complete, warn: missing !== undefined, missing };
}

/** What the panel says when a list in `missing` above did not come. */
export const VOICES_WARNING: Record<"edge" | "offline", string> = {
  edge: "Could not load the online voices. The offline ones work without a connection.",
  offline: "Could not load the voices on this computer. They are asked for again next time.",
};

/**
 * The voice put in place of the saved one when it is gone from the list (a Windows or say voice that
 * was removed, an Edge voice Microsoft dropped), else undefined. Only a voice of the same class, so the
 * text keeps going where it went: this computer's stays on this computer, an online one stays online,
 * and a server voice is never swapped. With none of its class listed (no connection, so no Edge list)
 * nothing changes. `voices` is the whole list: a language filter alone never swaps a voice.
 *
 * Only a voice of the gone one's language: its region first (en-US), then its language (en), the same
 * engine first within each. The language is the start of an Edge name, else the voice's locale in
 * `saved`, the list saved before; when neither tells, the language filter stands in for it. With no
 * language to go by, or none of it listed, nothing changes: the panel shows the saved id and reading
 * with it fails plainly, rather than the first voice of the list (Afrikaans for Edge) being saved.
 *
 * `failed` names the lists that did not come this time ("edge", or an engine such as "win"): a voice of
 * one of them is hidden by the failure, not gone, so it is kept.
 */
export function replacementVoice<T extends { ShortName: string; Locale: string; Offline?: boolean }>(voices: T[], current: string, lang = "", saved: T[] = [], failed: readonly string[] = []): string | undefined {
  if (voices.some((v) => v.ShortName === current)) return undefined;
  const wanted = voiceClass(current);
  if (wanted === "server") return undefined;
  if (failed.includes(wanted === "edge" ? "edge" : (engineOf(current) ?? ""))) return undefined;
  const classOf = (v: T): VoiceClass => (isApiVoice(v.ShortName) ? "server" : v.Offline === true || isOfflineVoice(v.ShortName) ? "offline" : "edge");
  const same = voices.filter((v) => classOf(v) === wanted);
  const engine = engineOf(current);
  // "en-US-JennyNeural" -> "en-US": an Edge name is its locale and a name.
  const own = wanted === "edge" ? current.split("-").slice(0, -1).join("-") : saved.find((v) => v.ShortName === current)?.Locale ?? "";
  const locale = own || lang;
  if (!locale) return undefined;
  const region = (v: T) => !!v.Locale && v.Locale.toLowerCase() === locale.toLowerCase();
  const language = (v: T) => !!v.Locale && sameLanguage(v.Locale, locale);
  const pick = (test: (v: T) => boolean) => same.find(test)?.ShortName;
  const ownEngine = (v: T) => engineOf(v.ShortName) === engine;
  return pick((v) => region(v) && ownEngine(v)) ?? pick(region) ?? pick((v) => language(v) && ownEngine(v)) ?? pick(language);
}
