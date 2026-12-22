/**
 * The plugin's worker: finds agent replies and turns text into speech. The panel has no network
 * and no file access, so it asks for both with `plugin.request`.
 *
 *   conversations  -> chats and terminal sessions that have replies, newest first
 *   replies        -> the replies of one conversation
 *   pulse          -> a cheap fingerprint of one conversation, so the panel notices new replies
 *   speak, voices  -> Edge neural speech (src/tts.ts)
 */

import { unwatchFile, watchFile } from "node:fs";
import { stat } from "node:fs/promises";
import type { Activate } from "orca/worker";
import { close, listVoices, synthesize, type Prosody, type Voice } from "./tts.ts";
import * as chat from "./sources/chat.ts";
import { openChat } from "./openchat.ts";
import * as terminal from "./sources/transcripts.ts";
import type { Conversation, Reply } from "./replies.ts";
import { engine } from "./sqlite.ts";
import { focus } from "./sources/focus.ts";
import * as bg from "./background.ts";
import { botFolder, bots } from "./bots.ts";
import { FILE as KEYS_FILE, setShortcut, shortcuts } from "./shortcuts.ts";
import { label } from "./keys.ts";
import { fit, TEXT_MAX, TIP_MAX } from "./fit.ts";
import { stopAnywhere, watchAnywhere } from "./globalkeys.ts";
import { offlineSynthesize, offlineVoices } from "./engines.ts";
import { isApiVoice, isOfflineVoice, OFFLINE_ENGINES } from "./voices.ts";
import { serverSynthesize, serverVoice } from "./servervoice.ts";

// ---------- speech ----------

/** Tries per clip. The wait before each retry doubles, so a throttling service is not pushed harder. */
const ATTEMPTS = 4;
const RETRY_DELAY_MS = 500;
/** Matches the panel's longest piece with room to spare; anything bigger is not from our panel. */
const MAX_TEXT = 2000;
/** No retry starts after this long, so a request settles before the panel's 60 s timeout. */
const RETRY_BUDGET_MS = 20_000;

type SpeakInput = Prosody & { text: string; lang?: string };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The service queues clients that send bursts, delaying every answer by seconds. Requests
 * therefore go out one at a time, whatever the panel asks for. Offline voices share this line.
 * Server voices stay out of it: one request can take up to a minute while the server warms its
 * model, and in the line that would hold Edge, offline voices and later server requests until the
 * panel gave up on them.
 */
let queue: Promise<unknown> = Promise.resolve();
const serial = <T>(job: () => Promise<T>): Promise<T> => {
  const next = queue.then(job, job);
  queue = next.catch(() => {});
  return next;
};

function invalid(message: string): Error {
  return Object.assign(new Error(message), { code: "invalid_params" });
}

let lastPrefs: bg.Prefs | undefined;

export async function speak(input: unknown, signal?: AbortSignal) {
  const { text, voice, rate, pitch, volume, lang, server } = (input ?? {}) as Partial<SpeakInput>;
  if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT) throw invalid("text must be 1-2000 characters");
  if (![voice, rate, pitch, volume].every((v) => typeof v === "string")) throw invalid("voice, rate, pitch and volume are strings");
  if (lang !== undefined && typeof lang !== "string") throw invalid("lang is a string");
  const prosody = { voice, rate, pitch, volume, lang, server } as Prosody;
  if (isApiVoice(prosody.voice)) {
    // Not in the line: each server request runs as soon as it comes, with its own timeout.
    const clip = await serverSynthesize(text, prosody, signal);
    return { audio: Buffer.from(clip.audio).toString("base64"), boundaries: clip.boundaries, format: clip.format };
  }
  if (isOfflineVoice(prosody.voice)) {
    // Offline voice: a WAV the panel decodes like Edge's MP3, without word timings.
    return serial(async () => {
      const clip = await offlineSynthesize(text, prosody, signal);
      return { audio: Buffer.from(clip.audio).toString("base64"), boundaries: clip.boundaries, format: clip.format };
    });
  }
  return serial(async () => {
    const started = Date.now();
    for (let attempt = 1; ; attempt++) {
      if (signal?.aborted) throw Object.assign(new Error("cancelled"), { code: "cancelled" });
      try {
        const { audio, boundaries } = await synthesize(text, prosody);
        return { audio: Buffer.from(audio).toString("base64"), boundaries, format: "mp3" };
      } catch (error) {
        if (attempt >= ATTEMPTS || Date.now() - started > RETRY_BUDGET_MS || /Not a (voice|prosody)/.test(String(error))) throw error;
        await sleep(RETRY_DELAY_MS * 2 ** (attempt - 1));
      }
    }
  });
}

/**
 * Speech for the reader in the background, outside the line above. Stopping or skipping aborts
 * `signal`, which ends a server request or an offline engine with it. Edge's socket takes no signal.
 */
export const synth = (text: string, prosody: Prosody, signal?: AbortSignal) =>
  isApiVoice(prosody.voice)
    ? serverSynthesize(text, prosody as Prosody, signal)
    : isOfflineVoice(prosody.voice)
      ? offlineSynthesize(text, prosody as Prosody, signal)
      : synthesize(text, prosody as Prosody);

/**
 * Edge voices, then every offline engine this machine has ("win:", "say:", "pocket:", "sherpa:"), then the
 * server voice. Without a connection the offline ones still load. `failed` names the lists that did not
 * come this time ("edge", or an engine such as "win"), so the panel can tell a list that came only in
 * part from a whole one.
 */
export async function voices(): Promise<{ voices: Voice[]; failed: string[] }> {
  const [edge, offline] = await Promise.allSettled([listVoices(), offlineVoices()]);
  const installed = offline.status === "fulfilled" ? offline.value.voices : [];
  const failed = [...(edge.status === "rejected" ? ["edge"] : []), ...(offline.status === "fulfilled" ? offline.value.failed : OFFLINE_ENGINES)];
  const server = serverVoice(lastPrefs?.apiTts);
  if (edge.status === "fulfilled") return { voices: [...edge.value, ...installed, ...server], failed };
  if (installed.length || server.length) return { voices: [...installed, ...server], failed };
  throw edge.reason;
}

// ---------- replies ----------

type Known = chat.ChatConversation | terminal.TranscriptConversation;
/** The last listing, so `replies` and `pulse` know where a conversation lives without listing again. */
const known = new Map<string, Known>();
let listedAt = 0;
let listing: Promise<{ conversations: Conversation[]; problems: string[] }> | undefined;
/** Listing walks the transcript folders; the panel's pulse asks often, so answers are reused briefly. */
const LIST_TTL_MS = 8_000;

const publicShape = ({ id, source, agent, title, place, path, updatedAt, askedAt }: Known): Conversation => ({
  id,
  source,
  agent,
  title,
  place,
  path,
  updatedAt,
  askedAt,
});

async function list(force = false) {
  if (!force && listing && Date.now() - listedAt < LIST_TTL_MS) return listing;
  listedAt = Date.now();
  listing = (async () => {
    const problems: string[] = [];
    let chats: chat.ChatConversation[] = [];
    if (chat.available()) {
      try {
        chats = await chat.conversations();
      } catch (error) {
        problems.push(`Could not read Orca's chats: ${(error as Error).message}`);
      }
    }
    const nativeIds = new Set(chats.flatMap((c) => c.nativeIds));
    let terminals: terminal.TranscriptConversation[] = [];
    try {
      terminals = await terminal.conversations(nativeIds);
    } catch (error) {
      problems.push(`Could not read terminal transcripts: ${(error as Error).message}`);
    }
    known.clear();
    for (const c of [...chats, ...terminals]) known.set(c.id, c);
    const conversations = [...known.values()].sort((a, b) => b.updatedAt - a.updatedAt).map(publicShape);
    return { conversations, problems };
  })();
  listing.catch(() => (listing = undefined));
  return listing;
}

async function find(id: string): Promise<Known> {
  if (!known.has(id)) await list(true);
  const c = known.get(id);
  if (!c) throw Object.assign(new Error("That conversation is no longer listed."), { code: "action_failed" });
  return c;
}

export async function replies(input: unknown): Promise<Reply[]> {
  const { conversationId, limit = 30 } = (input ?? {}) as { conversationId?: string; limit?: number };
  if (typeof conversationId !== "string") throw invalid("conversationId is required");
  const c = await find(conversationId);
  if (c.source === "chat") {
    const chatConversation = c as chat.ChatConversation;
    return chat.replies(chatConversation.id.slice("chat:".length), chatConversation.epoch, limit);
  }
  return terminal.replies(c as terminal.TranscriptConversation, limit);
}

/** Changes whenever the conversation may have a new or longer reply. Costs one lookup or one stat. */
async function fingerprint(c: Known): Promise<string> {
  if (c.source === "chat") return `${c.id}|${await chat.revision(c.id.slice("chat:".length))}`;
  const s = await stat((c as terminal.TranscriptConversation).file);
  return `${c.id}|${s.size}|${s.mtimeMs}`;
}

export function latestAsked(conversations: Conversation[]): Conversation | undefined {
  return conversations.reduce<Conversation | undefined>((best, c) => (!best || c.askedAt > best.askedAt ? c : best), undefined);
}

/**
 * The conversation on screen in Orca: the focused chat tab; else, for a terminal or other tab, the
 * conversation last typed into in that workspace's folder; else the one last typed into anywhere.
 * `how` says which, so the panel can be honest about a guess.
 */
export async function current(conversations: Conversation[]): Promise<{ id: string | null; how: "tab" | "folder" | "latest" | "empty-chat" }> {
  const f = await focus();
  if (f?.chatSessionId) {
    const id = `chat:${f.chatSessionId}`;
    if (conversations.some((c) => c.id === id)) return { id, how: "tab" };
    // A chat with no reply yet is not listed; show it as empty rather than another chat.
    return { id: null, how: "empty-chat" };
  }
  if (f?.path) {
    const here = latestAsked(conversations.filter((c) => c.path === f.path));
    if (here) return { id: here.id, how: "folder" };
  }
  return { id: latestAsked(conversations)?.id ?? null, how: "latest" };
}

/** `current` follows the conversation on screen; any other value is a conversation id to stay on. */
export async function pulse(input: unknown) {
  const { conversationId = "current" } = (input ?? {}) as { conversationId?: string };
  const { conversations } = await list();
  let id: string | null = conversationId;
  let how: string = "picked";
  if (conversationId === "current") ({ id, how } = await current(conversations));
  if (!id) return { conversationId: null, fingerprint: "", how };
  const c = await find(id).catch(() => undefined);
  if (!c) return { conversationId: null, fingerprint: "", how };
  return { conversationId: c.id, fingerprint: await fingerprint(c), how, bot: botFolder((c as { home?: string }).home) ?? null };
}

/**
 * Speech sockets and file reads can fail after the request that started them has answered. Such a
 * stray error must cost one log line, never the worker: Orca stops a plugin that keeps crashing.
 */
let guarded = false;
function guard() {
  if (guarded) return;
  guarded = true;
  process.on("unhandledRejection", (reason) => console.error("Speak to Me: unhandled rejection:", reason));
  process.on("uncaughtException", (error) => console.error("Speak to Me: uncaught exception:", error));
}

const activate: Activate = (orca) => {
  guard();
  orca.panels.handle("speak", (input, { signal }) => speak(input, signal));
  orca.panels.handle("voices", () => voices());
  orca.panels.handle("conversations", async (input) => {
    const { force = false } = (input ?? {}) as { force?: boolean };
    return { ...(await list(force)), engine: await engine() };
  });
  orca.panels.handle("replies", (input) => replies(input));
  orca.panels.handle("setMuted", (input) => bg.setMuted(Boolean((input as { muted?: boolean } | undefined)?.muted)));
  orca.panels.handle("playing", (input) => {
    const { id, finished, sounded, chat } = (input ?? {}) as bg.Playing;
    bg.panelPlays(id, finished, sounded, chat);
  });
  orca.panels.handle("bots", () => bots());
  orca.panels.handle("shortcuts", () => shortcuts());
  orca.panels.handle("setShortcut", (input) => {
    const { command = "", key = "" } = (input ?? {}) as { command?: string; key?: string };
    const result = setShortcut(command, key);
    bg.refreshState(); // the tooltips name the keys
    anywhere(); // and the keys outside Orca follow
    return result;
  });
  orca.panels.handle("pulse", async (input) => {
    const { visible = true, prefs, playing } = (input ?? {}) as { visible?: boolean; prefs?: bg.Prefs; playing?: bg.Playing };
    bg.panelPulse(visible, prefs, playing);
    return { ...(await pulse(input)), muted: bg.isMuted(), waiting: bg.waitingUp() };
  });
  bg.start({
    chats: () => chat.conversations(),
    revisions: () => chat.revisions(),
    chatReplies: (sessionId, epoch) => chat.replies(sessionId, epoch),
    lastAsked: (sessionId) => chat.lastAsked(sessionId),
    pulse: (wanted) => pulse({ conversationId: wanted }),
    replies: (conversationId) => replies({ conversationId }),
    speak,
    log: (message) => orca.log(message),
    synth,
  });
  // The panel owns playback (audio needs its page), so the shortcut only tells it to act.
  const latest = () => {
    // The worker reads aloud, so the shortcut works with the sidebar closed.
    if (bg.readingNow()) return bg.stopReading();
    if (bg.panelPlaying()) return orca.panels.post("skip");
    void bg.readLatest();
  };
  orca.commands.register("speakToMe.latest", latest);
  const skip = () => {
    bg.skip();
    orca.panels.post("skip"); // a reply played from the panel stops there
  };
  orca.commands.register("speakToMe.skip", skip);
  // The same keys while another window is in front (Windows), unless turned off in the panel.
  // Nothing is watched until the panel's settings are known, so a lost setting never turns it back on.
  let anywhereOn = false;
  const anywhere = () => {
    let keys: Record<string, string> = {};
    try {
      keys = anywhereOn ? shortcuts().current : {};
    } catch {
      // unreadable shortcut file: nothing is watched
    }
    const actions: Record<string, () => void> = { skip, toggleAutoRead: () => void bg.toggleMuted(), latest };
    watchAnywhere(keys, (command) => actions[command]?.(), (line) => orca.log(line));
  };
  bg.watchPrefs((prefs) => {
    lastPrefs = prefs;
    anywhereOn = prefs ? (prefs.anywhere ?? true) : false;
    anywhere();
  });
  // Keys changed in Orca's own keybindings file (and reloaded there) are followed outside Orca too.
  if (process.platform === "win32") watchFile(KEYS_FILE, { interval: 2000 }, () => (anywhere(), bg.refreshState()));

  orca.commands.register("speakToMe.toggleAutoRead", () => void bg.toggleMuted());
  orca.commands.register("speakToMe.openReading", () => {
    const chat = bg.readingChat();
    if (!chat) return;
    openChat(chat.id, chat.bot).catch((error) => orca.log(`Speak to Me: could not open the chat: ${(error as Error).message}`));
  });
  // The status bar item shows on/off; having one also keeps this worker running, so replies are read
  // after a restart and Orca does not stop it when idle.
  bg.watchState(({ muted, ready, problem, speaking, sounding, waiting, waitingCount }) => {
    // The keys in use now, as the person set them in the panel; none set, none named.
    let keys: Record<string, string> = {};
    try {
      keys = shortcuts().current;
    } catch {
      // the tooltips just leave the key out
    }
    const hint = (command: "toggleAutoRead" | "skip") => (keys[command] ? ` (${label(keys[command], process.platform)})` : "");
    const named = fit(speaking, TEXT_MAX);
    // With several sessions talking at once the depth says how much is still waiting, and the tooltip
    // names what is next, so nothing arrives out of nowhere.
    const depth = waitingCount > 0 ? ` +${waitingCount}` : "";
    const nextUp = waiting.length ? ` Next: ${waiting.join("; ")}.` : "";
    void orca.host
      .call("statusBar.update", named ? { id: "reading", visible: true, text: `${named}${depth}`, tone: "warning", tooltip: fit(`Reading ${named}. Click to open the chat.${nextUp}`, TIP_MAX) } : { id: "reading", visible: false })
      .catch(() => {});
    // Shown while a reply sounds, whether or not its chat has a name to show.
    void orca.host
      .call("statusBar.update", { id: "stop", visible: sounding, tooltip: `Stop this reply and go on to the next one waiting${hint("skip")}.` })
      .catch(() => {});
    void orca.host
      .call("statusBar.update", {
        id: "autoread",
        // Always the same text, so the item keeps its width; the icon and colour say the state.
        text: "Speak to Me",
        icon: muted ? "pause" : !ready ? "info" : problem ? "warning" : "play",
        tone: muted || !ready ? "neutral" : problem ? "warning" : "accent",
        tooltip: muted
          ? `Paused: not reading replies aloud. Click to turn on${hint("toggleAutoRead")}.`
          : !ready
            ? "Open the Speak to Me panel once to start reading replies aloud."
            : problem
              ? fit(`The last reply was not read: ${problem}. Press the shortcut for the latest reply to try again.`, TIP_MAX)
              : `Reading new replies aloud. Click to pause${hint("toggleAutoRead")}.`,
      })
      .catch(() => {});
  });
};

export default activate;
export const deactivate = () => (unwatchFile(KEYS_FILE), stopAnywhere(), bg.stop(), close());
