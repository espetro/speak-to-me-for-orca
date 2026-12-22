/**
 * Reads new replies aloud when the panel cannot: Orca stops a panel's page (and its sound) when
 * another sidebar tab is in front. The panel reports every pulse whether it is visible and which
 * settings it uses; when no visible panel has reported for a few seconds, the worker takes over,
 * makes the speech itself and plays it with ffplay, without a window.
 */
import { closeSync, constants, existsSync, fchmodSync, fstatSync, ftruncateSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { botFolder } from "./bots.ts";
import { createPlayer, playOnce, PlayerError, type AudioFormat, type Player } from "./player.ts";
import type { Reply } from "./replies.ts";
import { speakable, type SpeechRules } from "./speech.ts";
import { splitSentences } from "./text.ts";
import { isOfflineVoice, mayFallBack, type ServerConfig } from "./voices.ts";

export type Prefs = {
  autoRead: boolean;
  /** "current", or the id of the conversation picked in the panel. */
  wanted: string;
  include: "answer" | "full";
  /** Read the agent's notes as it writes them, before the answer. On unless turned off. */
  notes?: boolean;
  /** The TTS server the "api:" voices speak with, set in the panel. */
  apiTts?: ServerConfig;
  /** Advanced, off unless turned on: a question the agent waits on is read before older replies. */
  questionsFirst?: boolean;
  /** Advanced, off unless turned on: a reply that waited over ninety seconds says how long in its intro. */
  sayWaited?: boolean;
  /** Advanced, off unless turned on: questions read a little higher, notes a little faster. */
  toneByKind?: boolean;
  /** Log one timing line per reply (first audio, synthesis per piece, total). Off unless turned on. */
  metrics?: boolean;
  rules: SpeechRules;
  /** Folder names of bots that are not read aloud. */
  mutedBots?: string[];
  /** What is written with one of these in it is not read aloud, whatever the case. */
  mutedWords?: string[];
  voice: string;
  /** Bot folder name -> the voice its replies are read in instead of `voice`. */
  botVoices?: Record<string, string>;
  /** Language tag for the speech service ("auto" or unset lets the voice's own locale decide). */
  lang?: string;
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
  speak: (input: unknown, signal?: AbortSignal) => Promise<{ audio: string; boundaries: { offset: number; duration: number }[]; format?: string }>;
  log: (message: string) => void;
  /** Speech without the panel's one-at-a-time queue, so pieces can be made side by side. `signal` ends it with the reading. */
  synth: (text: string, prosody: { voice: string; rate: string; pitch: string; volume: string; lang?: string }, signal?: AbortSignal) => Promise<{ audio: Uint8Array; boundaries: { offset: number; duration: number }[]; format?: AudioFormat }>;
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

/**
 * The settings carry the TTS server's API key, and on Linux the temp folder is shared by every user.
 * The file is kept to its owner (0600, also when an older copy was readable by all), and a file someone
 * else put there, or a link, is neither read nor written. Windows has no such modes and its temp
 * folder is per user, so there the file is read and written as before.
 */
const OWNER_ONLY = process.platform !== "win32";
function openOwn(file: string, flags: number): number {
  // No links followed, and no waiting on a pipe left in its place.
  const fd = openSync(file, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile() || (process.getuid && stats.uid !== process.getuid())) throw new Error(`${file} is not this user's own file`);
    // A second name for one of this user's files (a hard link someone else made in the temp folder): not ours to overwrite.
    if (stats.nlink !== 1) throw new Error(`${file} has other links`);
    if (stats.mode & 0o077) fchmodSync(fd, 0o600);
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}
/** The file's text, or undefined when it is missing or not this user's own. */
export function readPrivate(file: string): string | undefined {
  if (!OWNER_ONLY) return existsSync(file) ? readFileSync(file, "utf8") : undefined;
  let fd: number;
  try {
    fd = openOwn(file, constants.O_RDONLY);
  } catch {
    return undefined;
  }
  try {
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}
/** Writes the file for its owner alone; throws rather than write into someone else's file. */
export function writePrivate(file: string, text: string) {
  if (!OWNER_ONLY) return writeFileSync(file, text);
  const fd = openOwn(file, constants.O_WRONLY | constants.O_CREAT);
  try {
    ftruncateSync(fd, 0);
    writeFileSync(fd, text);
  } finally {
    closeSync(fd);
  }
}

let deps: Deps | undefined;
let prefs: Prefs | undefined = (() => {
  try {
    const text = readPrivate(PREFS_FILE);
    return text === undefined ? undefined : (JSON.parse(text) as Prefs);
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
      writePrivate(PREFS_FILE, JSON.stringify(prefs));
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
    return void queue.unshift(...interrupted.splice(0));
  }
  // A question read here is kept whichever reply the panel plays; anything else only for its own reply.
  const cut = reading && (readingItem?.interrupt || readingItem?.reply.id === id) ? readingItem : undefined;
  // Questions cut off here wait for the panel to finish, each of them, whichever replies it plays meanwhile.
  interrupted = interrupted.filter((q) => q.interrupt || (!cut && q.reply.id === id));
  if (cut) interrupted.push(cut);
  // The panel repeats this with every pulse: only a reply read here is stopped, and only once.
  if (reading) stopReading();
  const chat = chats.find((c) => c.id === chatId);
  // Not among the chats looked at here (a terminal, or an old chat): the name found before stays, else none.
  const label = chat ? chatLabel(chat) : panelShown?.chatId === chatId ? panelShown.label : "";
  const known = chat ?? (panelShown?.chatId === chatId ? panelShown.chat : undefined);
  panelShown = { chatId, label, chat: known };
  showSpeaking();
  // The panel plays the reply, not its question: a question cut off here is read again once the panel is done.
  if (sounded) interrupted = interrupted.filter((q) => q.interrupt);
  if (finished && sounded) heard(id); // one still being written is read when it is done
}
/** A panel closed while it played says nothing more; its missing pulses do. */
export const panelPlaying = () => panelSounding && Date.now() - panelPulsed < PANEL_AWAY_MS;

/** The person played this reply, so it is not read again by itself. */
function heard(id: string) {
  settled.add(id);
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].reply.id === id && !queue[i].interrupt) queue.splice(i, 1);
}

/** What waits to be read, fullest first: bot and chat title, for the panel's up-next line. */
export const waitingUp = () =>
  queue.slice(0, 5).map((q) => {
    const bot = botNames.get(q.chat.home ?? "")?.name ?? "";
    const kind = q.interrupt ? " (a question)" : q.note ? " (a note)" : "";
    return `${bot && bot !== q.chat.title ? `${bot} · ` : ""}${q.chat.title}${kind}`;
  });

/** `ready` is false until the panel has been opened once: it holds the voice and the other settings. */
/** `speaking` names the chat being read aloud now ("bot · chat title"), empty in silence. */
export type State = { muted: boolean; ready: boolean; problem: string; speaking: string; sounding: boolean; waiting: string[]; waitingCount: number };
let onState: ((state: State) => void) | undefined;
/** A reply this worker reads aloud now (not a spoken note), with its chat's name for the status bar. */
let workerShown: { label: string; chat?: Chat } | undefined;
let speaking = "";
let sounding = false;
/** The chat being read aloud now, for the status bar item that opens it. */
let speakingChat: { id: string; bot: string } | undefined;
export const readingChat = () => speakingChat;
const showState = () =>
  onState?.({
    muted,
    ready: prefs !== undefined,
    problem,
    speaking,
    sounding,
    // The panel and the status bar show what is next: up to three waiting items, and how many there are in all.
    waiting: queue.slice(0, 3).map((q) => chatLabel(q.chat) || q.chat.title),
    waitingCount: queue.length,
  });
/** The last waiting list the state carried: the worker is only told when it changes. */
let waitingSig = "";
function showWaiting() {
  const sig = queue.map((q) => q.chat.id + (q.note ? "n" : q.interrupt ? "q" : "")).join(",");
  if (sig === waitingSig) return;
  waitingSig = sig;
  showState();
}
/** The worker's own reply first, else what the panel plays; the stop button shows while either sounds. */
function showSpeaking() {
  const shown = workerShown ?? (panelSounding ? panelShown : undefined);
  const chat = shown?.chat;
  speakingChat = shown?.label && chat ? { id: chat.id, bot: botNames.get(chat.home ?? "")?.name ?? "" } : undefined;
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
  readingItem = undefined;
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
    const { voice, rate, pitch, volume, lang } = prefs;
    const clip = await deps.speak({ text, voice, rate, pitch, volume, lang }, controller.signal);
    const last = clip.boundaries.at(-1);
    await playOnce(Buffer.from(clip.audio, "base64"), last ? (last.offset + last.duration) / HNS + TAIL : undefined, controller.signal, (clip.format as AudioFormat) ?? "mp3");
  } catch {
    // the spoken note is only a courtesy
  } finally {
    if (reading === controller) reading = undefined;
  }
}

export function stopReading() {
  // Aborting reaches every player: the stream and each one-shot clip listen on this signal.
  reading?.abort();
  reading = undefined;
  // Read or cut off, it is not being read any more: a play in the panel later finds nothing to take over.
  readingItem = undefined;
  readingFrom = undefined;
  if (workerShown) (workerShown = undefined), showSpeaking();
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
  /** A question the agent is waiting on: read once, even after the reply itself was. */
  interrupt?: string;
  /** Which of the reply's questions it is (see questionKeys). */
  interruptKey?: string;
  asked?: number;
  /** How often the voice service failed on it. */
  failed?: number;
};
const queue: Queued[] = [];
/** The queued reply being read, and the ones a play in the panel took over before the panel made a sound. */
let readingItem: Queued | undefined;
let interrupted: Queued[] = [];
/** Chat id -> when to look again, after a lookup for its waiting reply failed; meanwhile other chats are read. */
const retryAt = new Map<string, number>();
const RETRY_MS = 3_000;
/** Waits before a reply the voice service could not make is tried again; after the last one the status bar says so. */
const VOICE_RETRY_MS = [5_000, 20_000];
/** Reply id -> how many of its notes were queued, so each note is read once. */
const notesQueued = new Map<string, number>();
/**
 * Reply id -> the questions of it already queued, so each is read once. Not a count: an answered
 * question leaves the reply's list, so the list can shrink while new questions are still to come.
 */
const interruptsQueued = new Map<string, Set<string>>();
/**
 * One key per open question of a reply, in order: its item id, else its words and how many times the
 * same words came before it, so the same question asked twice is still read twice.
 */
function questionKeys(r: Reply): string[] {
  const times = new Map<string, number>();
  return (r.interrupts ?? []).map((text, i) => {
    const id = r.interruptIds?.[i];
    if (id) return `id:${id}`;
    const n = times.get(text) ?? 0;
    times.set(text, n + 1);
    return `text:${n}:${text}`;
  });
}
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
const botNames = new Map<string, { name: string; at: number }>();

/** History maps grow with every reply ever seen; past this they forget their oldest entries. */
const HISTORY_CAP = 4_000;
/**
 * Every reply the history knows, the one seen last at the end. Past the cap the replies seen longest ago
 * are forgotten everywhere at once, and their chat keeps the start time of the newest one it forgot: a
 * reply of that chat no newer than that was already dealt with, so a later change in an old chat does not
 * read its past answers, notes and questions again, and the history still stays this size.
 */
const history = new Map<string, { chat: string; at: number }>();
const forgottenUpTo = new Map<string, number>();
function remember(r: Reply) {
  history.delete(r.id);
  history.set(r.id, { chat: r.conversationId, at: r.at });
  if (history.size <= HISTORY_CAP) return;
  for (const [id, { chat, at }] of history) {
    history.delete(id);
    settled.delete(id);
    notesQueued.delete(id);
    interruptsQueued.delete(id);
    introduced.delete(id);
    forgottenUpTo.set(chat, Math.max(forgottenUpTo.get(chat) ?? at, at));
    if (history.size <= HISTORY_CAP - 1_000) break;
  }
}
/** Seen before and forgotten since: nothing of it is new. */
const forgotten = (r: Reply) => !history.has(r.id) && r.at <= (forgottenUpTo.get(r.conversationId) ?? -Infinity);
const capMap = <K, V>(map: Map<K, V>) => {
  if (map.size <= HISTORY_CAP) return;
  for (const k of map.keys()) {
    map.delete(k);
    if (map.size <= HISTORY_CAP - 1_000) break;
  }
};

/** The bot a chat belongs to, from bot.json in its home folder (Orca bots live in ~/.orca/bots/<folder>). */
const BOT_NAME_TTL_MS = 60_000;
function botName(chat: Chat): string {
  const home = chat.home ?? "";
  const cached = botNames.get(home);
  if (cached && Date.now() - cached.at < BOT_NAME_TTL_MS) return cached.name || chat.title;
  let name = "";
  try {
    name = (JSON.parse(readFileSync(join(home, "bot.json"), "utf8")) as { name?: string }).name ?? "";
  } catch {
    // not a bot's folder
  }
  botNames.set(home, { name, at: Date.now() });
  capMap(botNames);
  return name || chat.title;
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
function unwanted({ chat, reply, note, interrupt }: Queued): boolean {
  const folder = botFolder(chat.home);
  if (folder && prefs?.mutedBots?.includes(folder)) return true;
  const text = (note ?? interrupt ?? (prefs?.include === "full" ? reply.full : reply.answer)).toLowerCase();
  return (prefs?.mutedWords ?? []).some((word) => {
    const w = word.trim().toLowerCase();
    if (!w) return false;
    // Han, kana and Hangul text has no spaces: a word there is a substring, or it never matches.
    // Everything else matches on letter boundaries, so "the" does not match "other" but short
    // words ("no", "sí", "да", "ok") still do; `\b` would fail after symbols and CJK letters.
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(w)) return text.includes(w);
    return new RegExp(`(?<![\\p{L}\\p{N}])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(text);
  });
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
        if (forgotten(r)) continue;
        remember(r);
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
        // A question is the agent waiting on the person: it is read even when the reply already was,
        // and even with notes off — unless the answer already says it.
        const interrupts = r.interrupts ?? [];
        const keys = questionKeys(r);
        const hadI = interruptsQueued.get(r.id) ?? new Set<string>();
        if (keys.some((key) => !hadI.has(key))) {
          interruptsQueued.set(r.id, hadI);
          keys.forEach((key, i) => {
            if (hadI.has(key)) return;
            hadI.add(key);
            const interrupt = interrupts[i];
            if (!old && !r.fromAgent && !r.answer.includes(interrupt)) queue.push({ reply: r, chat, at: 0, since: Date.now(), interrupt, interruptKey: key });
          });
        }
        if (!isReady(r) || settled.has(r.id)) continue;
        settled.add(r.id);
        // Only replies to the person: a bot answering another agent's mail is not read out.
        if (old || r.fromAgent) continue;
        const at = queue.findIndex((q) => q.chat.id === chat.id && !q.note && !q.interrupt);
        if (at >= 0) queue.splice(at, 1);
        queue.push({ reply: r, chat, at: Date.now(), since: Date.now() });
      }
    }
    showWaiting();
    if (reading || panelPlaying() || !queue.length) return;
    // One on/off switch: the shortcut, the status bar item and the panel's switch all set `muted`.
    if (muted) return void (queue.length = 0);
    for (let i = queue.length - 1; i >= 0; i--) if (unwanted(queue[i])) queue.splice(i, 1);
    // With "Questions first" on, questions jump the queue: the agent is parked waiting on the person,
    // so its interrupt is read before older answers. Everything else keeps first-in-first-out order.
    const readyToRead = (q: Queued) => (retryAt.get(q.chat.id) ?? 0) <= Date.now();
    const next = (prefs.questionsFirst ? queue.find((q) => q.interrupt && readyToRead(q)) : undefined) ?? queue.find(readyToRead);
    if (!next || (!(next.note || next.interrupt) && Date.now() - next.at < SETTLE_MS)) return;
    trying = next.chat.id;
    const { reply: queued, chat, note, interrupt, interruptKey } = next;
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
    if (!note && !interrupt) {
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
    } else if (interrupt) {
      // Answered or cancelled while it waited (a choice picked in Orca): looked at again right before it is read.
      const now = (await deps.chatReplies(sid, chat.epoch)).find((r) => r.id === queued.id);
      if (!now || !questionKeys(now).includes(interruptKey ?? "")) return void remove();
    }
    const { conversationId } = await deps.pulse(prefs.wanted);
    const wroteAgain = (await deps.lastAsked(sid)) > asked;
    // Turned off, or something else started playing, during the lookups.
    if (muted) return void (queue.length = 0);
    if (reading || panelPlaying() || !queue.includes(next)) return;
    remove();
    // Asked again: the bot or a word may have been muted during the lookups.
    if (wroteAgain || unwanted({ ...next, reply })) return;
    // Replies from a chat other than the one on screen say whose they are first, and, with "Say how
    // long it waited" on, how long they waited when it has been a while: with several sessions
    // running, "From charly, three minutes ago" is what ties the voice back to the agent.
    const waited = Date.now() - next.since;
    const ago = prefs.sayWaited && waited >= 90_000 ? `, ${timeAgo(waited)}` : "";
    const from = conversationId === chat.id || introduced.has(reply.id) ? "" : `From ${botName(chat)}${ago}. `;
    deps.log(`Speak to Me: reading ${note ? "a note from " : interrupt ? "a question from " : ""}${reply.id}`);
    // When its notes were already read, only the answer is left to read.
    const only = note ?? interrupt ?? ((notesQueued.get(reply.id) ?? 0) > 0 && (prefs.notes ?? true) ? reply.answer : undefined);
    void read(reply, { from, only, tone: interrupt ? "question" : note ? "note" : undefined, source: { sid, rev: revs.get(sid), asked }, voice: voiceOf(chat), label: chatLabel(chat), chat, again: () => readAgain(next), item: next });
  } catch (error) {
    if (trying) retryAt.set(trying, Date.now() + RETRY_MS);
    chatsAt = 0; // the session may have been started over meanwhile
    deps.log(`Speak to Me: ${(error as Error).message}`);
  } finally {
    ticking = false;
  }
}

/** Adds to a signed prosody value ("+10%", "-2Hz"), keeping its sign and unit. */
function shifted(value: string, delta: number, unit: string): string {
  const sum = (Number(String(value).replace(/[^0-9.+-]/g, "")) || 0) + delta;
  return `${sum >= 0 ? "+" : ""}${sum}${unit}`;
}

/** "a minute ago", "three minutes ago", hours past sixty: for the spoken intro of a waiting reply. */
function timeAgo(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return m <= 1 ? "a minute ago" : `${m} minutes ago`;
  const h = Math.round(m / 60);
  return h <= 1 ? "an hour ago" : `${h} hours ago`;
}

/** The voice service failed before a word was heard: the reply waits and is tried again. False when it was tried enough. */
function readAgain(item: Queued): boolean {
  const wait = VOICE_RETRY_MS[item.failed ?? 0];
  if (wait === undefined) return false;
  // A newer reply of that chat is already waiting; the old one is not worth a second try.
  if (!item.note && !item.interrupt && queue.some((q) => q.chat.id === item.chat.id && !q.note && !q.interrupt)) return true;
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
    const { reply, note, interrupt } = queue[i];
    if (reply.id === latest.id && !interrupt && (note ? full : reply.answer === latest.answer)) queue.splice(i, 1);
  }
  remember(latest);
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

/** `item`: the queued entry being read, for a play in the panel to take over; none for a reply read with the shortcut. */
type ReadOptions = { from?: string; only?: string; tone?: "question" | "note"; source?: ReadingFrom; voice?: string; label?: string; chat?: Chat; again?: () => boolean; item?: Queued };

async function read(reply: Reply, options: ReadOptions = {}): Promise<void> {
  if (!deps || !prefs) return;
  const { from = "", only, source } = options;
  const body = speakable(only ?? (prefs.include === "full" ? reply.full : reply.answer), prefs.rules);
  // Only links, or only lines that are left out: "From Iris." alone would say nothing.
  if (!/[\p{L}\p{N}]/u.test(body)) return;
  const introducedNow = !introduced.has(reply.id);
  introduced.add(reply.id);
  remember(reply);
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
  // Set with the reading it belongs to, so the end of an older one never clears it.
  readingItem = options.item;
  workerShown = { label: options.label ?? "", chat: options.chat };
  showSpeaking();
  const { signal } = controller;
  const { rate, pitch, volume, lang } = prefs;
  const voice = options.voice ?? prefs.voice;
  const parts = pieces(from + body);
  // The language overrides the global voice's language; a bot's own voice keeps its own.
  // With "Questions higher, notes faster" on, questions rise a little in pitch and notes run a little
  // faster: with several sessions read one after another, the delivery itself says what kind of
  // thing is being read before the words land.
  const tone = prefs.toneByKind ? options.tone : undefined;
  const prosody = {
    voice,
    rate: tone === "note" ? shifted(rate, 15, "%") : rate,
    pitch: tone === "question" ? shifted(pitch, 15, "Hz") : pitch,
    volume,
    lang: voice === prefs.voice ? lang : undefined,
    server: prefs.apiTts,
  };
  // One timing line per reply, only when the panel asked for it: enough to tell a voice that cannot
  // keep up from one that can, without growing the log for everyone else.
  const t0 = Date.now();
  const synthMs: number[] = [];
  let firstAudioMs = 0;
  const make = async (t: string) => {
    const started = Date.now();
    try {
      return await deps!.synth(t, prosody, signal);
    } catch {
      if (signal.aborted) throw new Error("cancelled");
      return deps!.synth(t, prosody, signal); // one retry
    } finally {
      synthMs.push(Date.now() - started);
    }
  };
  const made: Promise<Awaited<ReturnType<typeof make>>>[] = [];
  const ensure = (upTo: number) => {
    for (let k = made.length; k <= upTo && k < parts.length; k++) {
      made.push(make(parts[k]));
      made[k].catch(() => {});
    }
  };
  let stream: Player | undefined;
  let format: AudioFormat | undefined;
  try {
    for (let i = 0; i < parts.length; i++) {
      ensure(i + AHEAD - 1);
      const clip = await made[i];
      if (signal.aborted) return;
      // The voice decides the container: Edge MP3, every offline engine WAV. One player for the
      // whole reply, so no player starts between pieces.
      format ??= clip.format ?? "mp3";
      stream ??= createPlayer(format, signal);
      if (!firstAudioMs) firstAudioMs = Date.now() - t0;
      stream.write(format === "mp3" ? trimmed(clip) : Buffer.from(clip.audio));
    }
    await stream?.end();
    if (!signal.aborted) setProblem("");
    if (prefs.metrics && !signal.aborted && synthMs.length) {
      const avg = Math.round(synthMs.reduce((a, b) => a + b, 0) / synthMs.length);
      deps.log(`Speak to Me: read ${reply.id}: ${parts.length} piece(s), first audio in ${firstAudioMs} ms, synthesis avg ${avg} ms (max ${Math.max(...synthMs)}), read in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    }
  } catch (error) {
    if (!signal.aborted) deps.log(`Speak to Me: could not read aloud: ${(error as Error).message}`);
    // The bot's own voice may be gone; nothing was heard yet, so the usual one reads it — but never
    // on a more exposed service: text meant for this computer or the person's server is never sent
    // to Microsoft instead.
    if (!signal.aborted && !stream && voice !== prefs.voice && mayFallBack(voice, prefs.voice)) {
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
