/**
 * Reads new replies aloud when the panel cannot: Orca stops a panel's page (and its sound) when
 * another sidebar tab is in front. The panel reports every pulse whether it is visible and which
 * settings it uses; when no visible panel has reported for a few seconds, the worker takes over,
 * makes the speech itself and plays it with ffplay, without a window.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botFolder } from "./bots.ts";
import type { Reply } from "./replies.ts";
import { speakable, type SpeechRules } from "./speech.ts";
import { splitSentences } from "./text.ts";
import { isWindowsVoice, windowsSynthesize } from "./winvoice.ts";

export type Prefs = {
  autoRead: boolean;
  /** "current", or the id of the conversation picked in the panel. */
  wanted: string;
  include: "answer" | "full";
  /** Read the agent's notes as it writes them, before the answer. On unless turned off. */
  notes?: boolean;
  rules: SpeechRules;
  /** Folder names of bots that are not read aloud. */
  mutedBots?: string[];
  /** What is written with one of these in it is not read aloud, whatever the case. */
  mutedWords?: string[];
  voice: string;
  /** Bot folder name -> the voice its replies are read in instead of `voice`. */
  botVoices?: Record<string, string>;
  rate: string;
  pitch: string;
  volume: string;
  /** Characters of the bot name and of the chat title shown in the status bar while reading; 0 leaves it out. */
  barBot?: number;
  barTitle?: number;
  /** The shortcuts also work while another window is in front (Windows). On unless turned off. */
  anywhere?: boolean;
};

type Deps = {
  chats: () => Promise<{ id: string; epoch: string; title: string; home?: string }[]>;
  revisions: () => Promise<Map<string, string>>;
  chatReplies: (sessionId: string, epoch: string) => Promise<Reply[]>;
  lastAsked: (sessionId: string) => Promise<number>;
  pulse: (wanted: string) => Promise<{ conversationId: string | null; fingerprint: string }>;
  replies: (conversationId: string) => Promise<Reply[]>;
  speak: (input: unknown, signal?: AbortSignal) => Promise<{ audio: string; boundaries: { offset: number; duration: number }[] }>;
  log: (message: string) => void;
  /** Speech without the panel's one-at-a-time queue, so pieces can be made side by side. */
  synth: (text: string, prosody: { voice: string; rate: string; pitch: string; volume: string }) => Promise<{ audio: Uint8Array; boundaries: { offset: number; duration: number }[] }>;
};

const TICK_MS = 1_000;
/** The panel pulses every 2.5 s while it runs; this long without a visible one means it is gone. */
const PANEL_AWAY_MS = 7_000;
/** Sentences are joined into pieces up to this long: fewer requests, so fewer waits between them. */
const PIECE = 220;
/** The first piece is one short sentence, so speech starts as soon as possible. */
const FIRST_PIECE = 120;
/** The service makes speech about as fast as it plays, so this many pieces are made at once, ahead of the player. */
const AHEAD = 3;
/** Pause kept after a piece's last word. Clips end with about a second of silence. */
const TAIL = 0.2;
const HNS = 1e7;
/** How much of the bot name and the chat title the status bar shows unless the panel says otherwise. */
export const BAR_BOT = 2;
export const BAR_TITLE = 6;
const PREFS_FILE = join(tmpdir(), "speak-to-me-prefs.json");
/** A Mac plays files with its own afplay, so nothing needs installing there. */
const MAC = process.platform === "darwin";
const FFPLAY = ["ffplay", "C:\\ffmpeg\\bin\\ffplay.exe"];

let deps: Deps | undefined;
let prefs: Prefs | undefined = (() => {
  try {
    return existsSync(PREFS_FILE) ? (JSON.parse(readFileSync(PREFS_FILE, "utf8")) as Prefs) : undefined;
  } catch {
    return undefined;
  }
})();
const MUTE_FILE = join(tmpdir(), "speak-to-me-muted.json");
let muted = existsSync(MUTE_FILE);
let panelSeen = 0;
/** When the panel last pulsed, visible or not, and whether it is playing a reply itself. */
let panelPulsed = 0;
let panelSounding = false;
/** What the panel plays now, for the status bar: its chat id and the name last found for it. */
let panelShown: { chatId: string; label: string; chat?: Chat } | undefined;
/** Why the last reply was not read, until one is. */
let problem = "";
let ticking = false;
const settled = new Set<string>();
let reading: AbortController | undefined;
let player: ChildProcess | undefined;
let timer: ReturnType<typeof setInterval> | undefined;

/** Called on every panel pulse. */
/** What the panel is playing; undefined for nothing. */
/** `chat` is the conversation the panel plays from, for the status bar. */
export type Playing = { id?: string; finished?: boolean; sounded?: boolean; chat?: string };

let onPrefs: ((prefs: Prefs | undefined) => void) | undefined;
/** Calls `show` with the settings now and each time the panel changes them. */
export function watchPrefs(show: (prefs: Prefs | undefined) => void) {
  onPrefs = show;
  show(prefs);
}

export function panelPulse(visible: boolean, next: Prefs | undefined, playing?: Playing) {
  panelPulsed = Date.now();
  if (visible) panelSeen = Date.now();
  // The same as its own message said, in case that one was missed or the panel was given up on.
  if (playing) panelPlays(playing.id, playing.finished, playing.sounded, playing.chat);
  if (next && JSON.stringify(next) !== JSON.stringify(prefs)) {
    const first = !prefs;
    prefs = next;
    if (first) showState();
    // The letters shown for the bot and chat may have changed: the reply sounding now follows at once.
    if (workerShown?.chat) workerShown = { ...workerShown, label: chatLabel(workerShown.chat) };
    if (panelShown?.chat) panelShown = { ...panelShown, label: chatLabel(panelShown.chat) };
    showSpeaking();
    onPrefs?.(prefs);
    try {
      writeFileSync(PREFS_FILE, JSON.stringify(prefs));
    } catch {
      // only matters after a restart
    }
  }
}

export const readingNow = () => reading !== undefined;
export const isMuted = () => muted;

/**
 * The panel started or stopped playing a reply: two voices at once help nobody. `sounded` is false while its
 * speech is still being made: if that fails, nothing was heard and the reply keeps its turn here.
 */
export function panelPlays(id: string | undefined, finished = true, sounded = true, chatId = "") {
  panelSounding = id !== undefined;
  if (id === undefined) {
    // Only what the panel showed leaves the status bar; a reply read here keeps its own.
    panelShown = undefined;
    showSpeaking();
    // The panel ended without a sound: what it interrupted here is read after all.
    return void (interrupted && queue.unshift(interrupted), (interrupted = undefined));
  }
  if (reading && readingItem?.reply.id === id) interrupted = readingItem;
  else if (interrupted?.reply.id !== id) interrupted = undefined;
  // The panel repeats this with every pulse: only a reply read here is stopped, and only once.
  if (reading) stopReading();
  const chat = chats.find((c) => c.id === chatId);
  // Not among the chats looked at here (a terminal, or an old chat): the name found before stays, else none.
  const label = chat ? chatLabel(chat) : panelShown?.chatId === chatId ? panelShown.label : "";
  const known = chat ?? (panelShown?.chatId === chatId ? panelShown.chat : undefined);
  panelShown = { chatId, label, chat: known };
  showSpeaking();
  if (sounded) interrupted = undefined;
  if (finished && sounded) heard(id); // one still being written is read when it is done
}
/** A panel closed while it played says nothing more; its missing pulses do. */
export const panelPlaying = () => panelSounding && Date.now() - panelPulsed < PANEL_AWAY_MS;

/** The person played this reply, so it is not read again by itself. */
function heard(id: string) {
  settled.add(id);
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].reply.id === id) queue.splice(i, 1);
}

/** `ready` is false until the panel has been opened once: it holds the voice and the other settings. */
/** `speaking` names the chat being read aloud now ("bot · chat title"), empty in silence. */
export type State = { muted: boolean; ready: boolean; problem: string; speaking: string; sounding: boolean };
let onState: ((state: State) => void) | undefined;
/** A reply this worker reads aloud now (not a spoken note), with its chat's name for the status bar. */
let workerShown: { label: string; chat?: Chat } | undefined;
let speaking = "";
let sounding = false;
/** The chat being read aloud now, for the status bar item that opens it. */
let speakingChat: { id: string; bot: string } | undefined;
export const readingChat = () => speakingChat;
const showState = () => onState?.({ muted, ready: prefs !== undefined, problem, speaking, sounding });
/** The worker's own reply first, else what the panel plays; the stop button shows while either sounds. */
function showSpeaking() {
  const shown = workerShown ?? (panelSounding ? panelShown : undefined);
  const chat = shown?.chat;
  speakingChat = shown?.label && chat ? { id: chat.id, bot: botNames.get(chat.home ?? "") ?? "" } : undefined;
  const next = shown?.label ?? "";
  const nowSounding = Boolean(workerShown) || panelSounding;
  if (next === speaking && nowSounding === sounding) return;
  speaking = next;
  sounding = nowSounding;
  showState();
}
/** Ends a reading this controller started; a newer one keeps its place. */
function endReading(controller: AbortController) {
  if (reading !== controller) return;
  reading = undefined;
  workerShown = undefined;
  showSpeaking();
}
/** The worker shows this in Orca's status bar. */
/** Draws the status bar again, as after a shortcut was changed. */
export const refreshState = () => showState();
export function watchState(show: (state: State) => void) {
  onState = show;
  showState();
}
function setProblem(next: string) {
  if (next === problem) return;
  problem = next;
  showState();
}

/** Turns reading new replies aloud off or on (the shortcut and status bar); says which, briefly. */
export async function toggleMuted() {
  await setMuted(!muted, true);
}

export async function setMuted(next: boolean, announce = false) {
  if (next === muted) return;
  muted = next;
  try {
    if (muted) writeFileSync(MUTE_FILE, "true");
    else await unlink(MUTE_FILE);
  } catch {
    // only matters after a restart
  }
  stopReading();
  showState();
  deps?.log(`Speak to Me: auto-read ${muted ? "off" : "on"}`);
  if (announce) await say(muted ? "Speak to Me off." : "Speak to Me on.");
}

async function say(text: string) {
  if (!deps || !prefs) return;
  const controller = new AbortController();
  reading = controller;
  try {
    const { voice, rate, pitch, volume } = prefs;
    const clip = await deps.speak({ text, voice, rate, pitch, volume }, controller.signal);
    const last = clip.boundaries.at(-1);
    await play(Buffer.from(clip.audio, "base64"), last ? (last.offset + last.duration) / HNS + TAIL : undefined, controller.signal, isWindowsVoice(voice) ? "wav" : "mp3");
  } catch {
    // the spoken note is only a courtesy
  } finally {
    if (reading === controller) reading = undefined;
  }
}

export function stopReading() {
  reading?.abort();
  reading = undefined;
  readingFrom = undefined;
  if (workerShown) (workerShown = undefined), showSpeaking();
  player?.kill();
  player = undefined;
}

/** Stops only what is being read now; whatever waits in the queue is read next. Does nothing in silence. */
export function skip() {
  if (!reading) return;
  deps?.log("Speak to Me: skipped");
  stopReading();
}

export const panelAway = () => Date.now() - panelSeen > PANEL_AWAY_MS;

export function start(d: Deps) {
  deps = d;
  startedAt = chatsAt = 0;
  d.log(`Speak to Me: started, settings ${prefs ? "loaded" : "not yet known"}`);
  timer ??= setInterval(() => void tick(), TICK_MS);
}

export function stop() {
  if (timer) clearInterval(timer);
  timer = undefined;
  stopReading();
}

const isReady = (r: Reply) => r.ready ?? r.done;

type Chat = { id: string; epoch: string; title: string; home?: string };
/** Chat id -> its revision when last read. */
const seen = new Map<string, string>();
/** Chats whose newest reply is not ready yet: looked at every tick until it is. */
const pending = new Set<string>();
/** Chats whose replies could not be read last time, so the log says it once. */
const unreadable = new Set<string>();
let chats: Chat[] = [];
let chatsAt = 0;
/** When the first check ran; what was asked before it counts as heard in a chat seen for the first time. */
let startedAt = 0;
const CHATS_MS = 5_000;
/** Replies waiting to be read, oldest first; one per chat (a newer one replaces it). */
type Queued = {
  reply: Reply;
  chat: Chat;
  at: number;
  /** When it was finished: a message the person writes after this makes it old news. */
  since: number;
  note?: string;
  asked?: number;
  /** How often the voice service failed on it. */
  failed?: number;
};
const queue: Queued[] = [];
/** The queued reply being read, and the one a play in the panel took over before the panel made a sound. */
let readingItem: Queued | undefined;
let interrupted: Queued | undefined;
/** Chat id -> when to look again, after a lookup for its waiting reply failed; meanwhile other chats are read. */
const retryAt = new Map<string, number>();
const RETRY_MS = 3_000;
/** Waits before a reply the voice service could not make is tried again; after the last one the status bar says so. */
const VOICE_RETRY_MS = [5_000, 20_000];
/** Reply id -> how many of its notes were queued, so each note is read once. */
const notesQueued = new Map<string, number>();
/** Replies already introduced with "From <bot>.", so their later parts don't repeat it. */
const introduced = new Set<string>();
/**
 * A reply that looks finished waits this long, then is checked again before it is read: an agent can be
 * woken straight back up (a hook, a queued message) and carry on, and then this was not its last word.
 */
const SETTLE_MS = 2_500;
type ReadingFrom = { sid: string; rev: string | undefined; asked: number };
/** The chat whose reply is playing, to stop when the person writes there again. */
let readingFrom: ReadingFrom | undefined;
const botNames = new Map<string, string>();

/** The bot a chat belongs to, from bot.json in its home folder (Orca bots live in ~/.orca/bots/<folder>). */
function botName(chat: Chat): string {
  const home = chat.home ?? "";
  if (!botNames.has(home)) {
    let name = "";
    try {
      name = (JSON.parse(readFileSync(join(home, "bot.json"), "utf8")) as { name?: string }).name ?? "";
    } catch {
      // not a bot's folder
    }
    botNames.set(home, name);
  }
  return botNames.get(home) || chat.title;
}

/** What the status bar shows while a chat is read: "bot · chat title", or the title alone outside a bot. */
function chatLabel(chat: Chat): string {
  const name = botName(chat);
  const cut = (text: string, max: number) => (max <= 0 ? "" : [...text].length > max ? `${[...text].slice(0, max).join("")}…` : text);
  // Saved settings are checked again here: a bad value falls back to the default.
  const size = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? Math.min(64, Math.max(0, Math.round(value))) : fallback);
  const parts = [name === chat.title ? "" : cut(name, size(prefs?.barBot, BAR_BOT)), cut(chat.title, size(prefs?.barTitle, BAR_TITLE))];
  return parts.filter(Boolean).join(" · ");
}

/** Muted in the settings: the bot, or a word in what would be read. */
function unwanted({ chat, reply, note }: Queued): boolean {
  const folder = botFolder(chat.home);
  if (folder && prefs?.mutedBots?.includes(folder)) return true;
  const text = (note ?? (prefs?.include === "full" ? reply.full : reply.answer)).toLowerCase();
  return (prefs?.mutedWords ?? []).some((word) => word && text.includes(word.toLowerCase()));
}

const voiceOf = (chat: Chat | undefined) => prefs?.botVoices?.[botFolder(chat?.home) ?? ""];

async function tick() {
  if (ticking || !deps || !prefs) return;
  ticking = true;
  startedAt ||= Date.now();
  // The panel went away without a word: what it took over and never played is read here.
  if (panelSounding && !panelPlaying()) panelPlays(undefined);
  let trying: string | undefined;
  try {
    if (Date.now() - chatsAt > CHATS_MS) {
      // "Look around" runs write suggestions, not replies to the person.
      chats = (await deps.chats()).filter((c) => c.title !== "Look around");
      chatsAt = Date.now();
    }
    const revs = await deps.revisions();
    // The person wrote again in the chat being read: the reply is old news, stop reading it.
    const playing = readingFrom;
    if (playing && reading && revs.get(playing.sid) !== playing.rev) {
      playing.rev = revs.get(playing.sid);
      // Something else may have started playing during the lookup; that one goes on.
      if ((await deps.lastAsked(playing.sid)) > playing.asked && readingFrom === playing) {
        deps.log("Speak to Me: stopped, the person replied");
        stopReading();
      }
    }
    for (const chat of chats) {
      const sid = chat.id.slice("chat:".length);
      const rev = revs.get(sid) ?? "";
      const first = !seen.has(chat.id);
      if (!first && seen.get(chat.id) === rev && !pending.has(chat.id)) continue;
      let list: Reply[];
      try {
        list = await deps.chatReplies(sid, chat.epoch);
      } catch (error) {
        // Its revision stays unseen, so the next tick tries again; the other chats go on.
        if (!unreadable.has(chat.id)) deps.log(`Speak to Me: could not read a chat: ${(error as Error).message}`);
        unreadable.add(chat.id);
        continue;
      }
      unreadable.delete(chat.id);
      seen.set(chat.id, rev);
      const newest = list.at(-1);
      // A stopped chat without a final answer is looked at again when its revision changes.
      if (newest && !isReady(newest) && !newest.idle) pending.add(chat.id);
      else pending.delete(chat.id);
      for (const r of list) {
        // A chat made since then can have its first answer before it is first seen here: that one is new.
        const old = first && r.at <= startedAt;
        // Notes the agent finished while still working are read straight away, in order.
        const had = notesQueued.get(r.id) ?? 0;
        const notes = r.notes ?? [];
        if (notes.length > had) {
          notesQueued.set(r.id, notes.length);
          if (!old && !r.fromAgent && !settled.has(r.id) && (prefs.notes ?? true))
            for (const note of notes.slice(had)) queue.push({ reply: r, chat, at: 0, since: Date.now(), note });
        }
        if (!isReady(r) || settled.has(r.id)) continue;
        settled.add(r.id);
        // Only replies to the person: a bot answering another agent's mail is not read out.
        if (old || r.fromAgent) continue;
        const at = queue.findIndex((q) => q.chat.id === chat.id && !q.note);
        if (at >= 0) queue.splice(at, 1);
        queue.push({ reply: r, chat, at: Date.now(), since: Date.now() });
      }
    }
    if (reading || panelPlaying() || !queue.length) return;
    // One on/off switch: the shortcut, the status bar item and the panel's switch all set `muted`.
    if (muted) return void (queue.length = 0);
    for (let i = queue.length - 1; i >= 0; i--) if (unwanted(queue[i])) queue.splice(i, 1);
    const next = queue.find((q) => (retryAt.get(q.chat.id) ?? 0) <= Date.now());
    if (!next || (!next.note && Date.now() - next.at < SETTLE_MS)) return;
    trying = next.chat.id;
    const { reply: queued, chat, note } = next;
    // It stays in the queue until every lookup has worked, so a failed one is tried again.
    const remove = () => {
      if (queue.includes(next)) queue.splice(queue.indexOf(next), 1);
    };
    // The session was started over or is gone: what it said before is not read.
    if (!chats.some((c) => c.id === chat.id && c.epoch === chat.epoch)) return void remove();
    const sid = chat.id.slice("chat:".length);
    // Taken before the first lookup and kept for a retry: a message written since then is newer, and stops this reading.
    const asked = (next.asked ??= await deps.lastAsked(sid));
    if (asked > next.since) return void remove(); // asked again while it waited
    let reply = queued;
    if (!note) {
      const now = (await deps.chatReplies(sid, chat.epoch)).find((r) => r.id === queued.id);
      if (!now || !isReady(now)) {
        // The agent carried on: forget it for now, it comes back when it is ready again.
        remove();
        settled.delete(queued.id);
        pending.add(chat.id);
        return;
      }
      if (now.answer !== queued.answer) return void Object.assign(next, { reply: now, at: Date.now() });
      reply = now;
    }
    const { conversationId } = await deps.pulse(prefs.wanted);
    const wroteAgain = (await deps.lastAsked(sid)) > asked;
    // Turned off, or something else started playing, during the lookups.
    if (muted) return void (queue.length = 0);
    if (reading || panelPlaying() || !queue.includes(next)) return;
    remove();
    // Asked again: the bot or a word may have been muted during the lookups.
    if (wroteAgain || unwanted({ ...next, reply })) return;
    // Replies from a chat other than the one on screen say whose they are first.
    const from = conversationId === chat.id || introduced.has(reply.id) ? "" : `From ${botName(chat)}. `;
    deps.log(`Speak to Me: reading ${note ? "a note from " : ""}${reply.id}`);
    // When its notes were already read, only the answer is left to read.
    const only = note ?? ((notesQueued.get(reply.id) ?? 0) > 0 && (prefs.notes ?? true) ? reply.answer : undefined);
    void read(reply, { from, only, source: { sid, rev: revs.get(sid), asked }, voice: voiceOf(chat), label: chatLabel(chat), chat, again: () => readAgain(next) });
    readingItem = next;
  } catch (error) {
    if (trying) retryAt.set(trying, Date.now() + RETRY_MS);
    chatsAt = 0; // the session may have been started over meanwhile
    deps.log(`Speak to Me: ${(error as Error).message}`);
  } finally {
    ticking = false;
  }
}

/** The voice service failed before a word was heard: the reply waits and is tried again. False when it was tried enough. */
function readAgain(item: Queued): boolean {
  const wait = VOICE_RETRY_MS[item.failed ?? 0];
  if (wait === undefined) return false;
  // A newer reply of that chat is already waiting; the old one is not worth a second try.
  if (!item.note && queue.some((q) => q.chat.id === item.chat.id && !q.note)) return true;
  item.failed = (item.failed ?? 0) + 1;
  retryAt.set(item.chat.id, Date.now() + wait);
  queue.unshift(item);
  return true;
}

/** Reads the newest reply now (the shortcut, when no panel is on screen). */
export async function readLatest() {
  if (!deps || !prefs) return;
  const { conversationId } = await deps.pulse(prefs.wanted);
  if (!conversationId) return;
  const all = await deps.replies(conversationId);
  const latest = all.findLast(isReady) ?? all.at(-1);
  if (!latest) return;
  // Read here, so it is not read again when its turn in the queue comes. Its notes are part of the full text only.
  const full = prefs.include === "full";
  for (let i = queue.length - 1; i >= 0; i--) {
    const { reply, note } = queue[i];
    if (reply.id === latest.id && (note ? full : reply.answer === latest.answer)) queue.splice(i, 1);
  }
  if (isReady(latest)) settled.add(latest.id); // finished but not queued yet: it would be read a second time
  readingItem = undefined;
  const chat = chats.find((c) => c.id === conversationId);
  void read(latest, { voice: voiceOf(chat), label: chat ? chatLabel(chat) : "", chat });
}

function pieces(text: string): string[] {
  const out: string[] = [];
  let piece = "";
  for (const { text: sentence } of splitSentences(text)) {
    const s = /[.!?:;]$/.test(sentence) ? sentence : `${sentence}.`;
    const limit = out.length ? PIECE : FIRST_PIECE;
    if (piece && piece.length + s.length + 1 > limit) (out.push(piece), (piece = ""));
    piece = piece ? `${piece} ${s}` : s;
  }
  if (piece) out.push(piece);
  return out;
}

type ReadOptions = { from?: string; only?: string; source?: ReadingFrom; voice?: string; label?: string; chat?: Chat; again?: () => boolean };

async function read(reply: Reply, options: ReadOptions = {}): Promise<void> {
  if (!deps || !prefs) return;
  const { from = "", only, source } = options;
  const body = speakable(only ?? (prefs.include === "full" ? reply.full : reply.answer), prefs.rules);
  // Only links, or only lines that are left out: "From Iris." alone would say nothing.
  if (!/[\p{L}\p{N}]/u.test(body)) return;
  const introducedNow = !introduced.has(reply.id);
  introduced.add(reply.id);
  /** Nothing was heard: try later if there are tries left, else say so in the status bar. */
  const unread = (error: Error) => {
    if (introducedNow) introduced.delete(reply.id);
    if (error instanceof PlayerError && error.missing) return setProblem(error.message); // trying again would not install it
    if (!options.again?.()) setProblem(error.message);
  };
  stopReading();
  readingFrom = source;
  const controller = new AbortController();
  reading = controller;
  workerShown = { label: options.label ?? "", chat: options.chat };
  showSpeaking();
  const { signal } = controller;
  const { rate, pitch, volume } = prefs;
  const voice = options.voice ?? prefs.voice;
  const parts = pieces(from + body);
  if (isWindowsVoice(voice)) return readWindows(parts, { voice, rate, volume }, controller, (error) => {
    // Only to another voice on this computer: an online one would send the text out.
    if (voice === prefs?.voice || !isWindowsVoice(prefs?.voice ?? "")) return unread(error);
    if (introducedNow) introduced.delete(reply.id);
    void read(reply, { ...options, voice: undefined });
  });
  const prosody = { voice, rate, pitch, volume };
  const make = async (t: string) => {
    try {
      return await deps!.synth(t, prosody);
    } catch {
      if (signal.aborted) throw new Error("cancelled");
      return deps!.synth(t, prosody); // one retry
    }
  };
  const made: Promise<Awaited<ReturnType<typeof make>>>[] = [];
  const ensure = (upTo: number) => {
    for (let k = made.length; k <= upTo && k < parts.length; k++) {
      made.push(make(parts[k]));
      made[k].catch(() => {});
    }
  };
  let stream: { write(b: Buffer): void; end(): Promise<void> } | undefined;
  try {
    for (let i = 0; i < parts.length; i++) {
      ensure(i + AHEAD - 1);
      const clip = await made[i];
      if (signal.aborted) return;
      stream ??= MAC ? openFiles(signal) : openStream(signal);
      // One player for the whole reply: pieces stream into it, so no player starts between them.
      stream.write(trimmed(clip));
    }
    await stream?.end();
    if (!signal.aborted) setProblem("");
  } catch (error) {
    if (!signal.aborted) deps.log(`Speak to Me: could not read aloud: ${(error as Error).message}`);
    // The bot's own voice may be gone from the service; nothing was heard yet, so the usual one reads it.
    if (!signal.aborted && !stream && voice !== prefs.voice) {
      if (introducedNow) introduced.delete(reply.id);
      return read(reply, { ...options, voice: undefined });
    }
    if (!signal.aborted) stream && !(error instanceof PlayerError && !error.heard) ? setProblem((error as Error).message) : unread(error as Error);
    // Let the player finish what it already has and close; left open, it would wait for more forever.
    await stream?.end().catch(() => {});
  } finally {
    endReading(controller);
  }
}

/** afplay says nothing about its progress; ending sooner than this after it started, it had not begun to sound. */
const SILENT_MS = 400;
/** Whether a player has begun to sound. ffplay prints its clock: "nan" until then, then the seconds played. */
function soundOf(child: ChildProcess): () => boolean {
  const since = performance.now();
  let sounded = false;
  child.stderr?.on("data", (chunk) => (sounded ||= /(?:^|[\r\n])\s*\d+\.\d+ /.test(String(chunk))));
  return () => (child.stderr ? sounded : performance.now() - since > SILENT_MS);
}
/** `heard`: some of it may have been heard, so it is not said again by itself. */
class PlayerError extends Error {
  heard: boolean;
  missing: boolean;
  constructor(message: string, heard: boolean, missing = false) {
    super(message);
    this.heard = heard;
    this.missing = missing;
  }
}
/** Why a player that ended by itself failed, if it did. Without a sound device ffplay ends as if all went well, its clock never started. */
function failure(child: ChildProcess, code: number | null, sounded: boolean, heardBefore = false): PlayerError | undefined {
  if (code) return new PlayerError(`the player stopped with an error (${code})`, heardBefore || sounded);
  if (child.stderr && !sounded) return new PlayerError("no sound came out, check the sound device", heardBefore);
}

/** Edge sends constant-bitrate MP3 (24 kHz, 48 kbit/s) ending in about a second of silence; cut it at whole frames. */
const FRAME_BYTES = 144;
const FRAME_SECONDS = 0.024;
function trimmed(clip: { audio: Uint8Array; boundaries: { offset: number; duration: number }[] }): Buffer {
  const audio = Buffer.from(clip.audio);
  const last = clip.boundaries.at(-1);
  const sync = audio.length > 2 && audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0;
  if (!last || !sync) return audio;
  const frames = Math.ceil(((last.offset + last.duration) / HNS + TAIL) / FRAME_SECONDS);
  return audio.subarray(0, Math.min(audio.length, frames * FRAME_BYTES));
}

/** For afplay, which reads no stream: what came in during one file plays together as the next. */
function openFiles(signal: AbortSignal) {
  const waiting: Buffer[] = [];
  let heardSome = false;
  let played = Promise.resolve();
  return {
    write(b: Buffer) {
      waiting.push(b);
      played = played.then(async () => {
        if (signal.aborted || !waiting.length) return;
        await play(Buffer.concat(waiting.splice(0)), undefined, signal, "mp3", heardSome);
        heardSome = true;
      });
      played.catch(() => {}); // reported by end()
    },
    end: () => played,
  };
}

function openStream(signal: AbortSignal) {
  const args = ["-nodisp", "-autoexit", "-loglevel", "quiet", "-stats", "-probesize", "32", "-analyzeduration", "0", "-f", "mp3", "-i", "pipe:0"];
  const pending: Buffer[] = [];
  let exe = 0;
  let ended = false;
  let p: ChildProcess;
  let finished!: () => void;
  let failed!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => ((finished = resolve), (failed = reject)));
  done.catch(() => {}); // reported by end()
  const start = () => {
    const child = spawn(FFPLAY[exe], args, { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
    p = player = child;
    const sounded = soundOf(child);
    child.stdin?.on("error", () => {});
    // "close", not "exit": by then everything it printed has been read.
    child.on("close", (code) => {
      if (child.pid === undefined) return; // it never started: see "error"
      const error = signal.aborted ? undefined : failure(child, code, sounded());
      error ? failed(error) : finished();
    });
    child.on("error", () => {
      if (child.pid !== undefined) return; // it did start
      if (signal.aborted) return finished();
      if (++exe >= FFPLAY.length) return failed(new PlayerError("ffplay was not found", false, true));
      // "ffplay" not on PATH: try the full path once, with what was written so far.
      start();
      for (const b of pending) p.stdin?.write(b);
      if (ended) p.stdin?.end();
    });
  };
  start();
  const onAbort = () => p.kill();
  signal.addEventListener("abort", onAbort, { once: true });
  return {
    write(b: Buffer) {
      pending.push(b);
      p.stdin?.write(b);
    },
    end: () => {
      ended = true;
      p.stdin?.end();
      return done.finally(() => {
        signal.removeEventListener("abort", onAbort);
        if (player === p) player = undefined;
      });
    },
  };
}

/** Windows voices are made locally and fast: the first piece alone so speech starts at once, then the rest. */
async function readWindows(parts: string[], prosody: { voice: string; rate: string; volume: string }, controller: AbortController, unread: (error: Error) => void) {
  const { signal } = controller;
  let heardSome = false;
  try {
    const halves = [parts.slice(0, 1), parts.slice(1)].filter((h) => h.length).map((h) => windowsSynthesize(h.join(" "), prosody));
    for (const half of halves) half.catch(() => {});
    for (const half of halves) {
      const wav = await half;
      if (signal.aborted) return;
      await play(wav, undefined, signal, "wav", heardSome);
      if (signal.aborted) return;
      heardSome = true;
    }
    setProblem("");
  } catch (error) {
    if (signal.aborted) return;
    deps?.log(`Speak to Me: Windows voice failed: ${(error as Error).message}`);
    if (heardSome || (error instanceof PlayerError && error.heard)) setProblem((error as Error).message);
    else unread(error as Error);
  } finally {
    endReading(controller);
  }
}

async function play(audio: Buffer, seconds: number | undefined, signal: AbortSignal, ext = "mp3", heardBefore = false) {
  const file = join(tmpdir(), `speak-to-me-${randomUUID()}.${ext}`);
  const args = [...(MAC ? [] : ["-nodisp", "-autoexit", "-loglevel", "quiet", "-stats"]), ...(seconds ? ["-t", seconds.toFixed(2)] : []), file];
  try {
    await writeFile(file, audio, { mode: 0o600, flag: "wx" }); // only its owner can read it
    for (const exe of MAC ? ["/usr/bin/afplay"] : FFPLAY) {
      if (signal.aborted) return; // stopped while the file was written
      const ok = await new Promise<boolean>((resolve, reject) => {
        const p = spawn(exe, args, { windowsHide: true, stdio: ["ignore", "ignore", MAC ? "ignore" : "pipe"] });
        player = p;
        const sounded = soundOf(p);
        const onAbort = () => p.kill();
        signal.addEventListener("abort", onAbort, { once: true });
        p.on("error", () => resolve(false));
        p.on("close", (code) => {
          signal.removeEventListener("abort", onAbort);
          const error = signal.aborted ? undefined : failure(p, code, sounded(), heardBefore);
          error ? reject(error) : resolve(true);
        });
      });
      if (ok) return;
    }
    throw new PlayerError(`${MAC ? "afplay" : "ffplay"} was not found`, heardBefore, true);
  } finally {
    player = undefined;
    unlink(file).catch(() => {});
  }
}
