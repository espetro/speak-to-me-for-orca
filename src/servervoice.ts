/**
 * Speech from an OpenAI-compatible TTS server: audio.cpp, openedai-speech, LocalAI, a piper
 * wrapper, or OpenAI itself — anything answering POST /v1/audio/speech with audio bytes. The
 * person configures it in the panel (address, key, model, voice) and the voice appears as
 * "api:<voice>". Text leaves this computer for that server, so these voices are their own
 * class: a server voice never falls back to Edge. A failed Edge voice (a bot's own) may fall back onto
 * one when it is the usual voice, since that text was leaving this computer anyway (mayFallBack in
 * src/voices.ts).
 */

import type { Clip, Prosody, Voice } from "./tts.ts";
import { API_VOICE, isApiVoice, type ServerConfig } from "./voices.ts";

/** One request takes this long before it counts as hung; servers warm their models slowly. */
const TIMEOUT_MS = 60_000;

/**
 * The voice on offer when the configuration can speak at all; the list changes with the settings.
 * Without a voice it is named after the model, but no voice is then sent (see serverSynthesize).
 */
export function serverVoice(config: ServerConfig | undefined): Voice[] {
  const voice = config?.voice?.trim() || config?.model?.trim();
  if (!config?.url?.trim() || !voice) return [];
  return [{ ShortName: API_VOICE + voice, Locale: "", Gender: "", FriendlyName: `${voice} (server)` }];
}

/** ".../audio/speech" is used as given; ".../v1" and bare hosts get the endpoint appended. */
export function speechUrl(url: string): string {
  const clean = url.trim().replace(/\/+$/, "");
  if (/\/audio\/speech$/.test(clean)) return clean;
  if (/\/v1$/.test(clean)) return `${clean}/audio/speech`;
  return `${clean}/v1/audio/speech`;
}

/** What the server actually sent: a RIFF is WAV, everything else is fed to the player as MP3. */
const sniffFormat = (bytes: Uint8Array): "wav" | "mp3" => (bytes.length > 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 ? "wav" : "mp3");

export async function serverSynthesize(text: string, prosody: Prosody, signal?: AbortSignal): Promise<Clip> {
  // Dropped before it was sent (the panel moved on): the server never hears of it.
  if (signal?.aborted) throw new Error("cancelled");
  const config = prosody.server;
  if (!config?.url?.trim()) throw new Error("No TTS server configured: set its address in the panel");
  if (!isApiVoice(prosody.voice)) throw new Error(`Not a server voice: ${prosody.voice}`);
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), TIMEOUT_MS);
  const onAbort = () => timer.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const name = prosody.voice.slice(API_VOICE.length);
    // With only a model set, the listed voice carries the model's name ("api:tts-1"): that is not a
    // voice the server knows, so none is asked for and the server uses its own. The same for a voice
    // saved under a model set before (`oldModels`): changing the model never sends the old one as a voice.
    const modelOnly = !config.voice?.trim() && (name === config.model?.trim() || !!config.oldModels?.includes(name));
    const rate = Number(String(prosody.rate).replace(/[^0-9.+-]/g, "")) || 0;
    const speed = Math.min(4, Math.max(0.25, 1 + rate / 100));
    const response = await fetch(speechUrl(config.url), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(config.key?.trim() ? { authorization: `Bearer ${config.key.trim()}` } : {}),
      },
      body: JSON.stringify({
        model: config.model?.trim() || "tts-1",
        ...(modelOnly ? {} : { voice: name }),
        input: text,
        response_format: "wav",
        speed,
      }),
      signal: timer.signal,
    });
    if (!response.ok) throw new Error(`TTS server answered HTTP ${response.status}: ${(await response.text().catch(() => "")).slice(0, 200)}`);
    const audio = new Uint8Array(await response.arrayBuffer());
    if (!audio.length) throw new Error("TTS server sent no audio");
    return { audio, boundaries: [], format: sniffFormat(audio) };
  } catch (error) {
    if (signal?.aborted) throw new Error("cancelled");
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", onAbort);
  }
}
