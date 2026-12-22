/**
 * The panel: every agent reply with its own play button, and the settings. The frame has no network and no files, so replies and audio both come from
 * the plugin's worker through `orca.plugin.request`.
 *
 * Playback is the Read Aloud plugin's player (MIT, github.com/shu-vro/orca-read-aloud): one
 * AudioContext that keeps running, each sentence an AudioBufferSourceNode, the next two sentences
 * synthesized ahead, and the spoken word highlighted with the CSS Custom Highlight API.
 */

import { align, signed, splitSentences, stripMarkdown, voiceName, wordAt, type Boundary, type Sentence, type Word } from "../src/text.ts";
import { freshVoices, isApiVoice, isOfflineVoice, localName, mayFallBack, offeredVoices, replacementVoice, VOICES_WARNING, withModel } from "../src/voices.ts";
import { defaultRules, speakable, type SpeechRules } from "../src/speech.ts";
import type { Conversation, Reply } from "../src/replies.ts";
import { DEFAULTS, label as keyLabel, type Command } from "../src/keys.ts";

/** Sentences synthesized ahead of the one playing, one request at a time (the service throttles bursts). */
const PREFETCH = 6;
const CACHE_SIZE = 40;
/** Pause after a sentence's last word. Clips end with ~1 s of silence, so their own end is not used. */
const SENTENCE_GAP = 0.2;
const REQUEST_TIMEOUT_MS = 60_000;
const VOICES_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** How often the panel asks whether the followed conversation changed. One indexed lookup each. */
const PULSE_MS = 2_500;
/** Conversation list refresh; the worker caches the folder walk behind it. */
const LIST_MS = 15_000;

const defaults = {
  voice: "en-US-AvaMultilingualNeural",
  /** Bot folder name -> the voice for that bot's replies, instead of `voice`. */
  botVoices: {} as Record<string, string>,
  /** Language tag for online voices ("" lets the voice's own locale decide). Also filters the voice list; offline voices derive their language from the voice itself. */
  lang: "",
  /** Percent relative to the voice's normal speed. */
  rate: 0,
  /** Hz relative to the voice's normal pitch. */
  pitch: 0,
  /** Percent relative to normal loudness. */
  volume: 0,
  wordHighlight: true,
  autoRead: true,
  notes: true,
  rules: { ...defaultRules } as SpeechRules,
  /** Bots (by folder name) and words that are not read aloud. */
  mutedBots: [] as string[],
  mutedWords: [] as string[],
  /** Characters of the bot name and the chat title in the status bar while reading. */
  barBot: 2,
  barTitle: 6,
  /** The shortcuts also work while another window is in front (Windows). */
  anywhere: true,
  /** Voice short names, in the order they were starred. */
  favourites: [] as string[],
  /** The OpenAI-compatible TTS server behind "api:" voices; an empty url turns it off. */
  apiTts: { url: "", key: "", model: "", voice: "", oldModels: [] as string[] },
  /** Advanced, for several sessions at once; all off unless turned on. A question an agent waits on is read before older replies. */
  questionsFirst: false,
  /** A reply that waited over a minute and a half says how long in its intro. */
  sayWaited: false,
  /** Questions a little higher, notes a little faster than answers. */
  toneByKind: false,
  /** One timing line per reply in the plugin log. */
  metrics: false,
};
/** The voice's own speed, pitch and loudness. */
const NEUTRAL = { rate: 0, pitch: 0, volume: 0 };
type Settings = typeof defaults;
type Voice = { ShortName: string; Locale: string; Gender: string; FriendlyName?: string; Offline?: boolean };
type Clip = { buffer: AudioBuffer; words: Word[]; length: number };

// localStorage persists per plugin in Orca's frames, but can still throw: never let it break the panel.
const load = <T>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
};
const save = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or unavailable: settings just won't survive a reload
  }
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const ui = {
  status: $("status"),
  toggle: $<HTMLButtonElement>("toggle"),
  prev: $<HTMLButtonElement>("prev"),
  next: $<HTMLButtonElement>("next"),
  stop: $<HTMLButtonElement>("stop"),
  progress: $("progress"),
  replies: $("replies"),
  empty: $("empty"),
  voice: $<HTMLSelectElement>("voice"),
  reset: $<HTMLButtonElement>("reset"),
  repo: $<HTMLButtonElement>("repo"),
};

const stored = load<Partial<Settings>>("settings", {});
const MAX_FAVOURITES = 10;
let settings: Settings = { ...defaults, ...stored, rules: { ...defaultRules, ...(stored.rules ?? {}) } };
// Speed, pitch and volume used to be kept per voice. They now stay as set whichever voice is picked:
// when the voice in use had none, carry over what was set for another.
const perVoice = (stored as { tuning?: Record<string, typeof NEUTRAL> }).tuning;
if (perVoice) {
  const { rate, pitch, volume } = settings;
  if (!rate && !pitch && !volume) settings = { ...settings, ...(perVoice[settings.voice] ?? Object.values(perVoice)[0] ?? NEUTRAL) };
  delete (settings as { tuning?: unknown }).tuning;
  save("settings", settings);
}

// One time: links and IDs are left out unless asked for. What was saved before was the old default.
if (!load("rulesPatched", false)) {
  const { links, ids } = settings.rules;
  settings.rules = { ...settings.rules, links: links === "domain" ? "skip" : links, ids: ids === "mention" ? "skip" : ids };
  save("settings", settings);
  save("rulesPatched", true);
}

// One time: start at 1.25x speed (the Speed setting still changes it).
if (!load("speedPatched", false)) {
  if (!settings.rate) {
    settings.rate = 25;
    save("settings", settings);
  }
  save("speedPatched", true);
}

function errorText(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  if (code === "unavailable") return "The plugin's worker could not start. Is the plugin enabled?";
  if (code === "timeout") return "That took too long to answer.";
  return message || String(error);
}

/** Only what the controls and the progress bar don't already show; empty hides the line. */
function setStatus(text: string, error = false) {
  ui.status.textContent = text;
  ui.status.hidden = !text;
  ui.status.classList.toggle("error", error);
  ui.status.title = text;
}

const request = <T>(name: string, input?: Parameters<typeof orca.plugin.request>[1], options: { signal?: AbortSignal; timeoutMs?: number } = {}) =>
  orca.plugin.request(name, input as never, { timeoutMs: REQUEST_TIMEOUT_MS, ...options }) as Promise<T>;

// =====================================================================================
// Player
// =====================================================================================

const context = new AudioContext();
const cache = new Map<string, Promise<Clip>>();
/** Requests not yet answered, so ones nobody will hear can be dropped from the worker's queue. */
const inflight = new Map<string, { index: number; controller: AbortController }>();

let sentences: Sentence[] = [];
let spans: HTMLSpanElement[] = [];
/** The element the sentences are drawn in: a reply card's reader. */
let stage: HTMLElement | undefined;
/** What is loaded: a reply id, or undefined. */
let owner: string | undefined;
/** The bot (folder name) whose reply is loaded, and the one whose chat is shown. */
let ownerBot: string | undefined;
/** The conversation the playing reply came from, so the status bar can name it. */
let ownerChat: string | null = null;
let shownBot: string | undefined;
/** The bot the player is about: the one being read, else the one shown. */
const playerBot = () => (state === "idle" ? shownBot : ownerBot);
const voiceFor = (bot: string | undefined, from = settings) => (bot && from.botVoices[bot]) || from.voice;
let index = 0;
/** Bumped on every seek or stop, so work started for an earlier position knows it is stale. */
let generation = 0;
let current: Clip | undefined;
let node: AudioBufferSourceNode | undefined;
let startedAt = 0;
let offset = 0;
let state: "idle" | "loading" | "playing" | "paused" = "idle";
let following = false;
/** The reply the worker was last told this panel is playing. */
let told: string | undefined;
/** Its first sound came, or the person stopped it before that: it counts as heard. */
let sounded = false;
/** The bot's own voice failed for this reply, so the usual one reads the rest. */
let fellBack = false;

const wordHighlight = "Highlight" in window && CSS.highlights ? new Highlight() : undefined;
if (wordHighlight) CSS.highlights.set("speak-word", wordHighlight);

function cancel(from?: number) {
  for (const [key, { index: i, controller }] of inflight) {
    if (from !== undefined && i >= from && i <= from + PREFETCH) continue;
    controller.abort();
    cache.delete(key);
    inflight.delete(key);
  }
}

function setState(next: typeof state) {
  state = next;
  const active = next !== "idle";
  const sounding = next === "playing" || next === "loading";
  document.body.classList.toggle("playing", sounding);
  const label = sounding ? "Pause" : "Play";
  ui.toggle.setAttribute("aria-label", label);
  ui.toggle.title = `${label} (Space)`;
  $("while-playing").hidden = !active;
  ui.prev.disabled = !active || index <= 0;
  ui.next.disabled = !active || index >= sentences.length - 1;
  const progress = active && sentences.length ? ((index + (next === "playing" ? 1 : 0)) / sentences.length) * 100 : 0;
  ui.progress.style.width = `${progress}%`;
  if (next === "playing" || next === "paused") setStatus(fellBack ? "This bot's voice is not available. Reading in the usual one." : "");
  if (next === "loading") setStatus("Loading…");
  for (const card of cards.values()) {
    const mine = card.dataset.id === owner;
    card.classList.toggle("active", mine && active);
    card.classList.toggle("sounding", mine && sounding);
    card.querySelector(".play")?.setAttribute("aria-label", mine && sounding ? "Pause this reply" : "Play this reply");
  }
  if (switchShows !== playerBot()) renderVoiceSwitch();
  // The worker keeps quiet meanwhile, and does not read this reply again by itself.
  tell(sounding ? owner : undefined);
}

function tell(id: string | undefined) {
  const now = id && `${id} ${sounded}`;
  if (now === told) return;
  told = now;
  toldFinished = !!id && finishedReply(id);
  request("playing", describe(id)).catch(() => {});
}
/** Once another chat is shown its replies are gone from the list; what was known then still holds. */
let toldFinished = false;
const finishedReply = (id: string) => {
  const reply = replies.find((r) => r.id === id);
  return reply ? (reply.ready ?? reply.done) : toldFinished;
};
const describe = (id: string | undefined): Record<string, string | boolean> => (id ? { id, sounded, finished: finishedReply(id), chat: ownerChat ?? "" } : {});
const playingNow = () => describe(state === "playing" || state === "loading" ? owner : undefined);

/** Stopped by the person while still loading: they don't want it read by the worker a moment later. */
function dismiss() {
  if (state !== "loading" || sounded) return;
  sounded = true;
  tell(owner);
}

/** Draws `text` as clickable sentences inside `into`. */
function stageText(text: string, into: HTMLElement) {
  sentences = splitSentences(text);
  into.replaceChildren();
  spans = [];
  let at = 0;
  sentences.forEach((sentence, i) => {
    if (sentence.from > at) into.append(text.slice(at, sentence.from));
    const span = document.createElement("span");
    span.textContent = sentence.text;
    span.addEventListener("click", (event) => {
      event.stopPropagation();
      if (getSelection()?.isCollapsed !== false) start(i);
    });
    into.append(span);
    spans.push(span);
    at = sentence.to;
  });
  if (at < text.length) into.append(text.slice(at));
  stage = into;
}

function decodeBase64(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function make(text: string, { voice, rate, pitch, volume, lang }: Settings, signal: AbortSignal): Promise<Clip> {
  const { audio, boundaries } = await request<{ audio: string; boundaries: Boundary[] }>(
    "speak",
    { text, voice, rate: signed(rate, "%"), pitch: signed(pitch, "Hz"), volume: signed(volume, "%"), ...(lang ? { lang } : {}), server: settings.apiTts },
    { signal },
  );
  const buffer = await context.decodeAudioData(decodeBase64(audio));
  const words = align(text, boundaries);
  const last = words.at(-1);
  const length = last ? Math.min(buffer.duration, last.end + SENTENCE_GAP) : buffer.duration;
  return { buffer, words, length };
}

function clip(i: number): Promise<Clip> {
  const own = voiceFor(ownerBot);
  const voice = fellBack ? settings.voice : own;
  const { rate, pitch, volume } = settings;
  // The language is the global voice's override: a bot with its own voice keeps that voice's language.
  const lang = voice === settings.voice ? settings.lang : "";
  const key = [voice, rate, pitch, volume, lang, sentences[i].text].join("|");
  let pending = cache.get(key);
  cache.delete(key);
  if (!pending) {
    const controller = new AbortController();
    const text = sentences[i].text;
    const mine = owner;
    pending = make(text, { ...settings, voice, lang }, controller.signal).catch(async (error) => {
      // Never onto a more exposed service, as in the worker: an offline voice never turns into an
      // online or server one, and a server voice never into Microsoft's.
      if (voice === settings.voice || !mayFallBack(voice, settings.voice) || controller.signal.aborted) throw error;
      const usual = await make(text, settings, controller.signal).catch(() => Promise.reject(error));
      cache.delete(key); // it holds the usual voice, which can be changed
      if (!controller.signal.aborted && owner === mine && voiceFor(ownerBot) === voice) fellBack = true;
      return usual;
    });
    inflight.set(key, { index: i, controller });
    pending.catch(() => cache.delete(key)).finally(() => inflight.get(key)?.controller === controller && inflight.delete(key));
  }
  cache.set(key, pending);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return pending;
}

async function prefetch(from: number, mine: number) {
  for (let i = from + 1; i <= from + PREFETCH && i < sentences.length; i++) {
    if (mine !== generation) return;
    await clip(i).catch(() => {});
  }
}

function silence() {
  if (!node) return;
  node.onended = null;
  node.stop();
  node = undefined;
}

function sound() {
  const playing = current!;
  const source = (node = context.createBufferSource());
  source.buffer = playing.buffer;
  source.connect(context.destination);
  source.onended = () => {
    if (node === source) play(index + 1);
  };
  startedAt = context.currentTime - offset;
  source.start(0, offset, Math.max(0, playing.length - offset));
  sounded = true;
  setState("playing");
  if (!following) {
    following = true;
    requestAnimationFrame(follow);
  }
}

function mark(i: number) {
  spans.forEach((span, j) => span.classList.toggle("current", j === i));
  const span = spans[i];
  if (!span) return;
  const box = span.getBoundingClientRect();
  if (box.top < 0 || box.bottom > document.querySelector(".player")!.getBoundingClientRect().top) {
    const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
    span.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
  }
}

function follow() {
  wordHighlight?.clear();
  if (!wordHighlight || state !== "playing" || !current || !settings.wordHighlight) {
    following = false;
    return;
  }
  // What is heard trails the context clock by the output latency; the highlight should too.
  const time = context.currentTime - startedAt - (context.outputLatency || 0);
  const word = current.words[wordAt(current.words, time)];
  const text = spans[index]?.firstChild;
  if (word && word.from >= 0 && text && time <= word.end + 0.15) {
    const range = new Range();
    range.setStart(text, word.from);
    range.setEnd(text, Math.min(word.to, text.textContent!.length));
    wordHighlight.add(range);
  }
  requestAnimationFrame(follow);
}

async function play(i: number) {
  const mine = ++generation;
  cancel(i);
  silence();
  current = undefined;
  if (i >= sentences.length) return finish();
  index = i;
  mark(i);
  setState("loading");
  try {
    const ready = await clip(i);
    if (mine !== generation) return;
    current = ready;
    // Skip the clip's lead-in silence.
    offset = Math.max(0, (ready.words[0]?.start ?? 0) - 0.03);
    sound();
    prefetch(i, mine);
  } catch (error) {
    if (mine !== generation) return;
    setState("paused");
    setStatus(errorText(error), true);
  }
}

function finish() {
  generation++;
  silence();
  current = undefined;
  wordHighlight?.clear();
  spans.forEach((span) => span.classList.remove("current"));
  index = 0;
  setState("idle");
  setStatus("");
  ui.progress.style.width = "0%";
  context.suspend();
  dropLeftover();
}

/** A reply of another chat stays only while it is read; then Play means this chat again. */
function dropLeftover() {
  if (!owner || state !== "idle" || replies.some((r) => r.id === owner)) return;
  cards.get(owner)?.remove();
  cards.delete(owner);
  owner = undefined;
}

function stop() {
  if (state === "idle") return;
  dismiss();
  finish();
  ui.progress.style.width = "0%";
}

function start(i = 0) {
  sampleRequest?.abort();
  sample?.stop();
  context.resume(); // needs the click or key press that got us here
  play(i);
}

function pause() {
  dismiss();
  if (state === "loading") generation++;
  else if (node) {
    offset = context.currentTime - startedAt;
    silence();
  }
  setState("paused");
  wordHighlight?.clear();
}

function resume() {
  context.resume();
  if (current) sound();
  else play(index);
}

/** Loads `text` for `id` into `into` and starts at the first sentence. */
function load_(id: string, text: string, into: HTMLElement): boolean {
  stop();
  owner = id;
  sounded = fellBack = false;
  ownerBot = shownBot;
  ownerChat = shownConversation;
  stageText(text, into);
  if (!sentences.length) {
    setStatus("Nothing to read in that.");
    owner = undefined;
    return false;
  }
  start(0);
  return true;
}

function toggle() {
  if (state === "playing" || state === "loading") return pause();
  if (state === "paused") return resume();
  if (owner && stage && sentences.length) return start(0);
  // Nothing loaded: the transport's play button reads the newest reply.
  playLatest();
}

function seek(delta: number) {
  if (state === "idle") return;
  const target = index + delta;
  if (target >= 0 && target < sentences.length) start(target);
}

// =====================================================================================
// Replies
// =====================================================================================

let conversations: Conversation[] = [];
/** The conversation shown: what the worker resolved "current" to. */
let shownConversation: string | null = null;
/** How the worker found the current chat: tab, folder, latest or empty-chat. */
let shownHow = "";
let shownFingerprint = "";
let replies: Reply[] = [];
const cards = new Map<string, HTMLElement>();
/** Replies already finished when first seen, or already read automatically: never auto-read. */
const settled = new Set<string>();

const spokenText = (reply: Reply) => speakable(reply.answer, settings.rules);
/** A short preview drops the blank lines, so its few lines all hold text; "Show all" has the paragraphs. */
const shownText = (reply: Reply, whole: boolean) => {
  const text = stripMarkdown(reply.answer);
  return whole ? text : text.replace(/\n\s*\n/g, "\n");
};

const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto", style: "short" });
function ago(ms: number): string {
  if (!ms) return "";
  const seconds = Math.round((ms - Date.now()) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 45) return "just now";
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), "hour");
  return rtf.format(Math.round(seconds / 86400), "day");
}

const CURRENT = "current";

/** Says whose replies these are only when no chat is on screen and the worker had to guess. */
function renderGuess() {
  const shown = conversations.find((c) => c.id === shownConversation);
  const guessed = shown && (shownHow === "folder" || shownHow === "latest");
  $("guess").hidden = !guessed;
  if (guessed) $("guess").textContent = `No chat on screen. Last used: ${shown.title}`;
}

const PLAY_ICON = `<svg class="icon-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg><svg class="icon-pause" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>`;

function makeCard(reply: Reply): HTMLElement {
  const card = document.createElement("article");
  card.className = "reply";
  card.dataset.id = reply.id;
  card.innerHTML = `
    <button class="play round" aria-label="Play this reply">${PLAY_ICON}</button>
    <div class="body">
      <div class="meta"><span class="ask"></span><time></time></div>
      <div class="preview"></div>
      <div class="reader" hidden></div>
      <div class="foot"><span class="writing" hidden>Still writing…</span><button class="more link" hidden>Show all</button></div>
    </div>`;
  card.querySelector(".play")!.addEventListener("click", () => playReply(card.dataset.id!));
  card.querySelector(".more")!.addEventListener("click", () => {
    const open = card.classList.toggle("expanded");
    card.querySelector(".more")!.textContent = open ? "Show less" : "Show all";
    const reply = replies.find((x) => x.id === card.dataset.id);
    if (reply) fillCard(card, reply);
  });
  return card;
}

function fillCard(card: HTMLElement, reply: Reply) {
  const ask = card.querySelector<HTMLElement>(".ask")!;
  ask.textContent = reply.fromAgent ? "Message from another agent" : reply.prompt ? `You: ${reply.prompt}` : "Reply";
  ask.title = reply.prompt;
  card.querySelector("time")!.textContent = ago(reply.at);
  const preview = card.querySelector<HTMLElement>(".preview")!;
  const text = shownText(reply, card.classList.contains("expanded"));
  if (preview.textContent !== text) preview.textContent = text;
  card.querySelector<HTMLElement>(".writing")!.hidden = reply.done;
}

/** "Show all" only where the preview is actually cut short; measured after layout. */
function measure() {
  for (const card of cards.values()) {
    const preview = card.querySelector<HTMLElement>(".preview")!;
    const more = card.querySelector<HTMLElement>(".more")!;
    if (card.classList.contains("expanded")) continue;
    more.hidden = preview.scrollHeight <= preview.clientHeight + 1;
  }
}

/** Updates the list in place: the card being read keeps its reader and highlight. */
function renderReplies() {
  const newestFirst = [...replies].reverse();
  const keep = new Set(newestFirst.map((r) => r.id));
  for (const [id, card] of cards) {
    if (!keep.has(id) && id !== owner) {
      card.remove();
      cards.delete(id);
    }
  }
  let before: Element | null = ui.replies.firstElementChild;
  for (const reply of newestFirst) {
    let card = cards.get(reply.id);
    if (!card) {
      card = makeCard(reply);
      cards.set(reply.id, card);
    }
    fillCard(card, reply);
    if (card !== before) ui.replies.insertBefore(card, before);
    before = card.nextElementSibling;
  }
  ui.empty.hidden = replies.length > 0;
  if (!replies.length) {
    ui.empty.textContent = shownConversation
      ? "No replies in this conversation yet."
      : "No conversations found yet. Replies from Orca's chat and from Claude Code or Codex terminals appear here.";
  }
  setState(state);
  requestAnimationFrame(measure);
}

function playReply(id: string) {
  if (owner === id && state !== "idle") return toggle();
  const reply = replies.find((r) => r.id === id);
  const card = cards.get(id);
  if (!reply || !card) return;
  for (const other of cards.values()) {
    other.querySelector<HTMLElement>(".reader")!.hidden = true;
    other.querySelector<HTMLElement>(".preview")!.hidden = false;
  }
  const reader = card.querySelector<HTMLElement>(".reader")!;
  if (load_(id, spokenText(reply), reader)) {
    reader.hidden = false;
    card.querySelector<HTMLElement>(".preview")!.hidden = true;
    card.querySelector<HTMLElement>(".more")!.hidden = true;
  }
}

function playLatest() {
  if (state === "playing" || state === "loading") return stop();
  const latest = replies.findLast((r) => r.done) ?? replies.at(-1);
  if (!latest) return setStatus("No reply to read yet.");
  showView("replies");
  playReply(latest.id);
}

async function refreshReplies() {
  if (!shownConversation) {
    replies = [];
    return renderReplies();
  }
  const fresh = await request<Reply[]>("replies", { conversationId: shownConversation });
  const first = !replies.length || replies[0]?.conversationId !== shownConversation;
  replies = fresh;
  // On opening a conversation everything already finished counts as heard.
  if (first) for (const r of fresh) if (r.done || r.ready) settled.add(r.id);
  renderReplies();
  if (!first) autoRead(fresh);
}

function autoRead(fresh: Reply[]) {
  // The worker reads new replies aloud (it keeps going with the sidebar closed); here they only count as heard.
  for (const r of fresh) if (r.ready ?? r.done) settled.add(r.id);
}

async function listConversations(force = false) {
  try {
    const answer = await request<{ conversations: Conversation[]; problems: string[]; engine: string }>("conversations", { force });
    conversations = answer.conversations;
    if (answer.problems.length) setStatus(answer.problems.join(" "), true);
    renderGuess();
  } catch (error) {
    setStatus(errorText(error), true);
  }
}

let pulsing = false;
/** Asked for while one was under way: settings may have changed since it was sent. */
let pulseAgain = false;
/** The error the last pulse put in the status line; the next one that works takes it away. */
let pulseError = "";
async function pulse() {
  // Keeps checking while the panel is hidden behind another tab, so replies are still read aloud.
  if (pulsing) return void (pulseAgain = true);
  pulsing = true;
  pulseAgain = false;
  try {
    const { conversationId, fingerprint, how, muted, bot, waiting } = await request<{ conversationId: string | null; fingerprint: string; how: string; muted?: boolean; bot?: string | null; waiting?: string[] }>("pulse", {
      conversationId: CURRENT,
      // The worker reads aloud by itself while no panel is on screen, with these settings.
      visible: !document.hidden,
      playing: playingNow(),
      prefs: {
        autoRead: settings.autoRead,
        wanted: CURRENT,
        include: "answer",
        notes: settings.notes,
        rules: settings.rules,
        mutedBots: settings.mutedBots,
        mutedWords: settings.mutedWords,
        barBot: settings.barBot,
        barTitle: settings.barTitle,
        anywhere: settings.anywhere,
        voice: settings.voice,
        botVoices: settings.botVoices,
        ...(settings.lang ? { lang: settings.lang } : {}),
        apiTts: settings.apiTts,
        questionsFirst: settings.questionsFirst,
        sayWaited: settings.sayWaited,
        toneByKind: settings.toneByKind,
        metrics: settings.metrics,
        rate: signed(settings.rate, "%"),
        pitch: signed(settings.pitch, "Hz"),
        volume: signed(settings.volume, "%"),
      },
    });
    if (typeof muted === "boolean") $<HTMLInputElement>("autoRead").checked = !muted;
    const upnext = $("upnext");
    upnext.hidden = !waiting?.length;
    upnext.textContent = waiting?.length ? `Up next: ${waiting.join("; ")}` : "";
    shownBot = bot ?? undefined;
    if (switchShows !== playerBot()) renderVoiceSwitch();
    if (how !== shownHow) {
      shownHow = how;
      renderGuess();
    }
    if (conversationId !== shownConversation) {
      shownConversation = conversationId;
      shownFingerprint = "";
      if (owner && !replies.some((r) => r.id === owner)) stop();
      replies = [];
      dropLeftover();
      for (const [id, card] of cards) if (id !== owner) (card.remove(), cards.delete(id));
      renderGuess();
    }
    if (fingerprint !== shownFingerprint) {
      shownFingerprint = fingerprint;
      try {
        await refreshReplies();
      } catch (error) {
        shownFingerprint = ""; // try again on the next pulse
        throw error;
      }
    } else if (replies.length) autoRead(replies);
    if (pulseError && ui.status.textContent === pulseError) setStatus("");
    pulseError = "";
  } catch (error) {
    setStatus((pulseError = errorText(error)), true);
  } finally {
    pulsing = false;
    if (pulseAgain) void pulse();
  }
}

// =====================================================================================
// Views, transport, keys
// =====================================================================================

type View = "replies" | "settings";

function showView(next: View) {
  $("view-replies").hidden = next !== "replies";
  $("view-settings").hidden = next !== "settings";
  scrollTo(0, 0);
  if (next === "replies") requestAnimationFrame(measure);
}

$("open-settings").addEventListener("click", () => {
  showView("settings");
  $("close-settings").focus();
  loadBots();
  loadShortcuts();
});
$("close-settings").addEventListener("click", () => {
  showView("replies");
  $("open-settings").focus();
});

ui.toggle.addEventListener("click", toggle);
ui.stop.addEventListener("click", stop);
ui.prev.addEventListener("click", () => seek(-1));
ui.next.addEventListener("click", () => seek(1));

document.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  if (target.closest("input, select, button, summary") || event.metaKey || event.ctrlKey || event.altKey) return;
  const actions: Record<string, () => void> = { " ": toggle, ArrowLeft: () => seek(-1), ArrowRight: () => seek(1), Escape: stop };
  const action = actions[event.key];
  if (!action) return;
  event.preventDefault();
  action();
});

orca.plugin.on("latest", () => playLatest());
orca.plugin.on("skip", () => stop());

// =====================================================================================
// Settings
// =====================================================================================

function setSettings(patch: Partial<Settings>) {
  const before = settings;
  settings = { ...settings, ...patch, rules: { ...settings.rules, ...(patch.rules ?? {}) } };
  save("settings", settings);
  renderSettings();
  void pulse(); // the worker reads with these settings from here on
  const audible = (["rate", "pitch", "volume"] as const).some((k) => before[k] !== settings[k]) || before.lang !== settings.lang || voiceFor(ownerBot, before) !== voiceFor(ownerBot);
  if (voiceFor(ownerBot, before) !== voiceFor(ownerBot) || before.voice !== settings.voice) fellBack = false;
  if (audible) cancel();
  if (audible && (state === "playing" || state === "loading")) play(index);
  else if (audible && state === "paused") current = undefined;
}

const speed = (rate: number) => `${(1 + rate / 100).toFixed(2).replace(/\.?0+$/, "")}×`;
const sliders = {
  rate: speed,
  pitch: (n: number) => `${signed(n, "")} Hz`,
  volume: (n: number) => `${signed(n, "")}%`,
} as const;
type Slider = keyof typeof sliders;
const SPEED_PRESETS = [-25, 0, 25, 50, 100];

// Offline voices come from the worker with an engine prefix ("win:", "say:", "pocket:", "sherpa:"):
// no word timings, no pitch, and the text never leaves this computer.
const isOffline = (v: { ShortName: string; Offline?: boolean }) => v.Offline === true || isOfflineVoice(v.ShortName);
const nameOf = (v: { ShortName: string; Locale: string }) =>
  isOffline(v) ? localName(v.ShortName).replace(/^Microsoft /, "").replace(/ Desktop$/, "") : voiceName(v.ShortName, v.Locale);
// "Read new replies aloud" is the worker's on/off switch (shared with Ctrl+M and the status bar item), handled on its own.
const RULE_SELECTS = ["code", "links", "paths", "ids", "tables"] as const;

function paint(key: Slider, value: number) {
  const input = $<HTMLInputElement>(key);
  const fill = ((value - Number(input.min)) / (Number(input.max) - Number(input.min))) * 100;
  input.style.setProperty("--fill", `${fill}%`);
  $(`${key}-out`).textContent = sliders[key](value);
  if (key === "rate") for (const chip of $("presets").children) chip.setAttribute("aria-pressed", String(Number((chip as HTMLElement).dataset.rate) === value));
}

/** The switches under Advanced; each id is its setting's name. */
const ADVANCED = ["questionsFirst", "sayWaited", "toneByKind", "metrics"] as const;

function renderSettings() {
  $<HTMLButtonElement>("tuning-reset").hidden = !settings.rate && !settings.pitch && !settings.volume;
  for (const key of Object.keys(sliders) as Slider[]) {
    $<HTMLInputElement>(key).value = String(settings[key]);
    paint(key, settings[key]);
  }
  $<HTMLInputElement>("wordHighlight").checked = settings.wordHighlight;
  for (const key of ADVANCED) $<HTMLInputElement>(key).checked = settings[key];
  $<HTMLSelectElement>("notes").value = settings.notes ? "notes" : "answer";
  $<HTMLInputElement>("barBot").value = String(settings.barBot);
  $<HTMLInputElement>("barTitle").value = String(settings.barTitle);
  for (const key of RULE_SELECTS) $<HTMLSelectElement>(`rule-${key}`).value = settings.rules[key];
  $<HTMLInputElement>("rule-shortCode").checked = settings.rules.shortCode > 0;
  $<HTMLInputElement>("rule-shortCode").disabled = settings.rules.code !== "mention";
  syncVoices();
  if ([...ui.voice.options].some((o) => o.value === settings.voice)) ui.voice.value = settings.voice;
  const offline = isOfflineVoice(settings.voice);
  if (isApiVoice(settings.voice)) {
    $("voice-note").textContent = "Server voice: the text you hear is sent to your TTS server.";
  } else $("voice-note").textContent = offline
    ? Object.values(settings.botVoices).some((voice) => !isOfflineVoice(voice))
      ? "Runs on this computer. Replies from bots with an online voice are sent to Microsoft."
      : "Runs on this computer. Nothing you hear is sent anywhere."
    : "Online voice: the text you hear is sent to Microsoft.";
  const pitch = $<HTMLInputElement>("pitch");
  pitch.disabled = offline;
  pitch.title = offline ? "This voice doesn't support pitch" : "";
  $<HTMLInputElement>("api-url").value = settings.apiTts.url;
  $<HTMLInputElement>("api-key").value = settings.apiTts.key;
  $<HTMLInputElement>("api-model").value = settings.apiTts.model;
  $<HTMLInputElement>("api-voice").value = settings.apiTts.voice;
  renderFavourites();
  renderMuted();
  renderBotVoices();
  renderLangs();
}

/** The languages on offer are the locales of every listed voice; "" detects from the voice. */
function renderLangs() {
  const select = $<HTMLSelectElement>("lang");
  const locales = [...new Set(voiceList.map((v) => v.Locale).filter(Boolean))].sort((a, b) => localeName(a).localeCompare(localeName(b)));
  const wanted = settings.lang && !locales.includes(settings.lang) ? [settings.lang, ...locales] : locales;
  select.replaceChildren(new Option("Detect (the voice's language)", ""), ...wanted.map((l) => new Option(localeName(l), l)));
  select.value = settings.lang;
}

$("presets").append(
  ...SPEED_PRESETS.map((rate) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.dataset.rate = String(rate);
    chip.textContent = speed(rate);
    chip.addEventListener("click", () => {
      setSettings({ rate });
      hear(0);
    });
    return chip;
  }),
);
for (const key of Object.keys(sliders) as Slider[]) {
  const input = $<HTMLInputElement>(key);
  input.addEventListener("input", () => paint(key, Number(input.value)));
  input.addEventListener("change", () => {
    setSettings({ [key]: Number(input.value) });
    hear();
  });
}
$<HTMLInputElement>("autoRead").addEventListener("change", (e) => {
  request("setMuted", { muted: !(e.target as HTMLInputElement).checked }).catch((error) => setStatus(errorText(error), true));
});
$<HTMLInputElement>("wordHighlight").addEventListener("change", (e) => setSettings({ wordHighlight: (e.target as HTMLInputElement).checked }));
for (const key of ADVANCED) $<HTMLInputElement>(key).addEventListener("change", (e) => setSettings({ [key]: (e.target as HTMLInputElement).checked }));
for (const key of ["barBot", "barTitle"] as const) {
  $<HTMLInputElement>(key).addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    const n = Math.round(Number(input.value));
    const value = Number.isFinite(n) && input.value !== "" ? Math.min(64, Math.max(0, n)) : defaults[key];
    input.value = String(value);
    setSettings({ [key]: value });
  });
}
$<HTMLSelectElement>("notes").addEventListener("change", (e) => setSettings({ notes: (e.target as HTMLSelectElement).value === "notes" }));
for (const key of RULE_SELECTS) {
  $<HTMLSelectElement>(`rule-${key}`).addEventListener("change", (e) =>
    setSettings({ rules: { ...settings.rules, [key]: (e.target as HTMLSelectElement).value } as SpeechRules }),
  );
}
$<HTMLInputElement>("rule-shortCode").addEventListener("change", (e) =>
  setSettings({ rules: { ...settings.rules, shortCode: (e.target as HTMLInputElement).checked ? defaultRules.shortCode || 60 : 0 } }),
);
ui.voice.addEventListener("change", () => {
  setSettings({ voice: ui.voice.value });
  hear();
});
$<HTMLSelectElement>("lang").addEventListener("change", (e) => {
  setSettings({ lang: (e.target as HTMLSelectElement).value });
  hear();
});
for (const [id, key] of [["api-url", "url"], ["api-key", "key"], ["api-model", "model"], ["api-voice", "voice"]] as const) {
  $<HTMLInputElement>(id).addEventListener("change", (e) => {
    const value = (e.target as HTMLInputElement).value.trim();
    setSettings({ apiTts: key === "model" ? withModel(settings.apiTts, value) : { ...settings.apiTts, [key]: value } });
    paintedVoices = undefined;
    renderSettings();
  });
}
$<HTMLButtonElement>("api-test").addEventListener("click", async () => {
  const name = settings.apiTts.voice.trim() || settings.apiTts.model.trim();
  const status = $("api-status");
  if (!settings.apiTts.url.trim() || !name) return void (status.textContent = "Set the address and a voice or model first.");
  status.textContent = "Asking the server…";
  const started = Date.now();
  try {
    context.resume();
    const { audio } = await request<{ audio: string }>("speak", {
      text: "This is your server voice.",
      voice: `api:${name}`,
      rate: signed(settings.rate, "%"),
      pitch: signed(settings.pitch, "Hz"),
      volume: signed(settings.volume, "%"),
      server: settings.apiTts,
    });
    const buffer = await context.decodeAudioData(decodeBase64(audio));
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start();
    status.textContent = `The server answered in ${((Date.now() - started) / 1000).toFixed(1)} s; it is playing now.`;
  } catch (error) {
    status.textContent = `The server voice failed: ${errorText(error)}`;
  }
});
$("hear").addEventListener("click", () => hear(0));

// ---------- bots and words not read aloud ----------

let bots: { folder: string; name: string }[] = [];

async function loadBots() {
  try {
    bots = await request<typeof bots>("bots");
    renderMuted();
    renderBotVoices();
  } catch (error) {
    setStatus(errorText(error), true);
  }
}

const CROSS = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17"/></svg>`;

function tags(box: HTMLElement, items: { value: string; text: string }[], remove: (value: string) => void) {
  box.hidden = !items.length;
  box.replaceChildren(
    ...items.map(({ value, text }) => {
      const tag = document.createElement("button");
      tag.type = "button";
      tag.className = "tag";
      tag.title = `Read ${text} aloud again`;
      tag.setAttribute("aria-label", tag.title);
      const name = document.createElement("span");
      name.textContent = text;
      tag.append(name);
      tag.insertAdjacentHTML("beforeend", CROSS);
      tag.addEventListener("click", () => remove(value));
      return tag;
    }),
  );
}

const botTitle = (folder: string) => bots.find((bot) => bot.folder === folder)?.name ?? folder;

function renderMuted() {
  const { mutedBots, mutedWords } = settings;
  const others = bots.filter((bot) => !mutedBots.includes(bot.folder));
  const select = $<HTMLSelectElement>("mute-bot");
  select.replaceChildren(new Option(others.length ? "Add a bot…" : "No more bots", ""), ...others.map((bot) => new Option(bot.name, bot.folder)));
  select.disabled = !others.length;
  tags($("muted-bots"), mutedBots.map((value) => ({ value, text: botTitle(value) })), (value) => setSettings({ mutedBots: settings.mutedBots.filter((x) => x !== value) }));
  tags($("muted-words"), mutedWords.map((value) => ({ value, text: value })), (value) => setSettings({ mutedWords: settings.mutedWords.filter((x) => x !== value) }));
  const skipLines = settings.rules.skipLines ?? [];
  tags($("skipped-lines"), skipLines.map((value) => ({ value, text: value })), (value) => setSkipLines(skipLines.filter((x) => x !== value)));
}
const setSkipLines = (skipLines: string[]) => setSettings({ rules: { ...settings.rules, skipLines } });

$<HTMLSelectElement>("mute-bot").addEventListener("change", (e) => {
  const folder = (e.target as HTMLSelectElement).value;
  if (folder) setSettings({ mutedBots: [...settings.mutedBots, folder] });
});
// "change" comes with Enter and when the box is left, never in the middle of composing a Korean or Japanese word.
function wordBox(id: string, list: () => string[], store: (words: string[]) => void) {
  $<HTMLInputElement>(id).addEventListener("change", (e) => {
    const input = e.target as HTMLInputElement;
    const word = input.value.trim();
    input.value = "";
    if (word && !list().some((x) => x.toLowerCase() === word.toLowerCase())) store([...list(), word]);
  });
}
wordBox("mute-word", () => settings.mutedWords, (mutedWords) => setSettings({ mutedWords }));
wordBox("skip-line", () => settings.rules.skipLines ?? [], setSkipLines);

// ---------- a voice for each bot ----------

let botRows = "";

/** One row per bot with its own voice. Rebuilt only when the bots or voices on offer change, so a list in use keeps the keyboard. */
function renderBotVoices() {
  const own = Object.keys(settings.botVoices);
  const others = bots.filter((bot) => !own.includes(bot.folder));
  $("bot-voices-group").hidden = !bots.length && !own.length;
  const key = JSON.stringify([own.map(botTitle), others, [...ui.voice.options].map((o) => [o.value, o.text])]);
  if (key !== botRows) {
    botRows = key;
    const focused = (document.activeElement as HTMLElement | null)?.dataset.bot;
    const add = $<HTMLSelectElement>("bot-voice");
    add.replaceChildren(new Option(others.length ? "Add a bot…" : "No more bots", ""), ...others.map((bot) => new Option(bot.name, bot.folder)));
    add.disabled = !others.length;
    $("bot-voices").replaceChildren(...own.map(botVoiceRow));
    if (focused) $("bot-voices").querySelector<HTMLElement>(`select[data-bot="${CSS.escape(focused)}"]`)?.focus();
  }
  for (const select of $("bot-voices").querySelectorAll("select")) {
    const voice = settings.botVoices[select.dataset.bot!];
    if (!voice) continue;
    if (![...select.options].some((o) => o.value === voice)) select.prepend(new Option(`${voice} (not available)`, voice));
    select.value = voice;
  }
}

function botVoiceRow(folder: string): HTMLElement {
  const name = botTitle(folder);
  const row = document.createElement("div");
  row.className = "row";
  row.innerHTML = `<span class="bot-name"></span><div class="voice-pick"><span class="select"><select></select><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></span><button type="button" class="icon-button">${CROSS}</button></div>`;
  const label = row.querySelector<HTMLElement>(".bot-name")!;
  label.textContent = label.title = name;
  const select = row.querySelector("select")!;
  select.dataset.bot = folder;
  select.setAttribute("aria-label", `Voice for ${name}`);
  select.append(...[...ui.voice.children].map((group) => group.cloneNode(true)));
  select.addEventListener("change", () => {
    setSettings({ botVoices: { ...settings.botVoices, [folder]: select.value } });
    hear(350, select.value);
  });
  const remove = row.querySelector("button")!;
  remove.title = `Read ${name} in the usual voice`;
  remove.setAttribute("aria-label", remove.title);
  remove.addEventListener("click", () => {
    const { [folder]: _gone, ...botVoices } = settings.botVoices;
    setSettings({ botVoices });
    $("bot-voice").focus();
  });
  return row;
}

$<HTMLSelectElement>("bot-voice").addEventListener("change", (e) => {
  const folder = (e.target as HTMLSelectElement).value;
  if (!folder) return;
  setSettings({ botVoices: { ...settings.botVoices, [folder]: settings.voice } });
  $("bot-voices").querySelector<HTMLElement>(`select[data-bot="${CSS.escape(folder)}"]`)?.focus();
});

// ---------- shortcuts ----------

type Shortcuts = { current: Record<Command, string>; defaults: string[]; groups: { group: string; keys: string[] }[]; platform: string };
const pickers = [...document.querySelectorAll<HTMLSelectElement>("[data-shortcut]")];

/** Each list holds the keys Orca leaves free, without the ones the other two use. */
function showShortcuts({ current, defaults, groups, platform }: Shortcuts) {
  const option = (key: string) => new Option(keyLabel(key, platform), key);
  for (const picker of pickers) {
    const mine = picker.dataset.shortcut as Command;
    const others = Object.entries(current).flatMap(([command, key]) => (command === mine ? [] : [key]));
    const groupElements = groups.map(({ group, keys }) => {
      const element = document.createElement("optgroup");
      element.label = group;
      element.append(...keys.filter((key) => !others.includes(key)).map(option));
      return element;
    });
    // The key in use stays on offer even when it is not in the free list, and so does the default unless something else took it.
    const extra = [...new Set([current[mine], ...defaults.filter((key) => key === DEFAULTS[mine])])].filter((key) => key && !others.includes(key) && !groups.some((g) => g.keys.includes(key)));
    picker.replaceChildren(...extra.map(option), ...groupElements, new Option("None", ""));
    picker.value = current[mine];
    picker.disabled = !groups.length;
  }
  // Outside Orca: Windows only.
  $("anywhere-row").hidden = platform !== "win32";
  $<HTMLInputElement>("anywhere").checked = settings.anywhere;
}
$<HTMLInputElement>("anywhere").addEventListener("change", (e) => setSettings({ anywhere: (e.target as HTMLInputElement).checked }));

async function loadShortcuts() {
  try {
    showShortcuts(await request<Shortcuts>("shortcuts"));
  } catch (error) {
    setStatus(errorText(error), true);
  }
}

for (const picker of pickers) {
  picker.addEventListener("change", async () => {
    try {
      showShortcuts(await request<Shortcuts>("setShortcut", { command: picker.dataset.shortcut!, key: picker.value }));
      setStatus("Shortcut saved.");
    } catch (error) {
      setStatus(errorText(error), true);
      loadShortcuts();
    }
  });
}

// ---------- voice preview ----------

let sample: AudioBufferSourceNode | undefined;
let sampleRequest: AbortController | undefined;
let sampleTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Plays a short sample in the chosen voice, speed and pitch. Waits a moment first, because arrow
 * keys in the voice list fire a change per voice passed. When a reply is already playing it is
 * left alone: it restarts in the new voice by itself, which is the better sample.
 */
function hear(delay = 350, voice = settings.voice) {
  clearTimeout(sampleTimer);
  sampleRequest?.abort();
  sample?.stop();
  if (state === "playing" || state === "loading") return;
  context.resume(); // inside the click or key press that changed the setting
  sampleTimer = setTimeout(async () => {
    const controller = (sampleRequest = new AbortController());
    const known = voiceList.find((v) => v.ShortName === voice);
    const name = known ? nameOf(known).split(" ")[0] : "your voice";
    setStatus(`Previewing ${name}…`);
    try {
      const clip = await make(`Hi, I'm ${name}. This is how I'll sound reading your replies.`, { ...settings, voice }, controller.signal);
      if (controller.signal.aborted || state === "playing" || state === "loading") return;
      const source = (sample = context.createBufferSource());
      source.buffer = clip.buffer;
      source.connect(context.destination);
      source.onended = () => sample === source && state === "idle" && setStatus("");
      source.start(0, 0, clip.length);
    } catch (error) {
      if (!controller.signal.aborted) setStatus(`Could not play the sample: ${errorText(error)}`, true);
    }
  }, delay);
}
// Favourites, bot voices and the "Don't read" lists survive a reset: they are collections, not settings to undo.
ui.reset.addEventListener("click", () => {
  setSettings({ ...defaults, rules: { ...defaultRules }, favourites: settings.favourites, botVoices: settings.botVoices, mutedBots: settings.mutedBots, mutedWords: settings.mutedWords });
  void loadShortcuts(); // the lists of keys outside Orca show the defaults again
});
// The plugin's page on GitHub, for bug reports and suggestions. Only where Orca can open a browser.
const REPO = "https://github.com/impinethanku/speak-to-me-for-orca";
ui.repo.hidden = !orca.shell;
ui.repo.addEventListener("click", () => {
  orca.shell?.openExternal(REPO).catch((error) => setStatus(`Could not open GitHub: ${errorText(error)}`, true));
});
$("tuning-reset").addEventListener("click", () => {
  setSettings({ ...NEUTRAL });
  hear(0);
});

// ---------- favourite voices ----------

let voiceList: Voice[] = [];

function toggleFavourite(voice: string) {
  const has = settings.favourites.includes(voice);
  if (!has && settings.favourites.length >= MAX_FAVOURITES) {
    setStatus(`You can keep up to ${MAX_FAVOURITES} favourites. Remove one first.`, true);
    return;
  }
  setSettings({ favourites: has ? settings.favourites.filter((v) => v !== voice) : [...settings.favourites, voice] });
}

const STAR = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l2.5 5.1 5.6.8-4 4 .9 5.6-5-2.7-5 2.7.9-5.6-4-4 5.6-.8z"/></svg>`;

function renderFavourites() {
  const box = $("favourites");
  const rows = settings.favourites.map((short) => {
    const v = voiceList.find((x) => x.ShortName === short);
    const name = v ? nameOf(v) : short;
    const row = document.createElement("div");
    row.className = "fav";
    row.dataset.voice = short;
    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "fav-pick";
    pick.setAttribute("aria-pressed", String(short === settings.voice));
    pick.title = short === settings.voice ? "The voice in use. Press to hear it" : "Use this voice";
    const label = document.createElement("span");
    label.className = "fav-name";
    label.textContent = name;
    const sub = document.createElement("span");
    sub.className = "fav-sub";
    sub.textContent = v ? `${localeName(v.Locale)} · ${v.Gender}` : "Not in the voice list";
    pick.append(label, sub);
    pick.addEventListener("click", () => {
      if (short !== settings.voice) setSettings({ voice: short });
      hear(0);
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-button star";
    remove.innerHTML = STAR;
    remove.setAttribute("aria-pressed", "true");
    remove.title = "Remove from favourites";
    remove.setAttribute("aria-label", `Remove ${name} from favourites`);
    remove.addEventListener("click", () => toggleFavourite(short));
    row.append(dragHandle(row, name), pick, remove);
    return row;
  });
  box.replaceChildren(...rows);
  box.hidden = !rows.length;
  renderVoiceSwitch();
  const starred = settings.favourites.includes(settings.voice);
  const star = $<HTMLButtonElement>("favourite");
  star.setAttribute("aria-pressed", String(starred));
  star.title = starred ? "Remove from favourites" : "Add to favourites";
  star.setAttribute("aria-label", star.title);
}

$("favourite").addEventListener("click", () => toggleFavourite(settings.voice));

/**
 * Reordering: drag a tile by its handle (the tiles move as you go), or focus the handle and use the
 * arrow keys. The order is saved when the drag ends.
 */
function dragHandle(tile: HTMLElement, label: string): HTMLElement {
  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "fav-handle";
  handle.title = "Drag to reorder";
  handle.setAttribute("aria-label", `Move ${label}. Drag, or use the arrow keys.`);
  handle.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>`;

  handle.addEventListener("pointerdown", (down) => {
    if (down.button !== 0) return;
    down.preventDefault();
    const box = tile.parentElement!;
    tile.classList.add("dragging");
    // Listened for on the whole document, not captured by the handle: moving the tile in the DOM
    // drops pointer capture, and the drop (pointerup) would then never be heard or saved.
    const move = (event: PointerEvent) => {
      const over = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>(".fav");
      if (!over || over === tile || over.parentElement !== box) return;
      const tiles = [...box.children];
      const from = tiles.indexOf(tile);
      const to = tiles.indexOf(over);
      box.insertBefore(tile, from < to ? over.nextSibling : over);
    };
    const end = () => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", end);
      tile.classList.remove("dragging");
      const order = [...box.children].map((t) => (t as HTMLElement).dataset.voice!);
      if (order.join() !== settings.favourites.join()) setSettings({ favourites: order });
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", end);
  });

  handle.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const voice = tile.dataset.voice!;
    const list = [...settings.favourites];
    const from = list.indexOf(voice);
    const to = from + step;
    if (to < 0 || to >= list.length) return;
    list.splice(from, 1);
    list.splice(to, 0, voice);
    setSettings({ favourites: list });
    // The tiles were redrawn; keep the keyboard on the one being moved.
    $("favourites").querySelector<HTMLElement>(`.fav[data-voice="${CSS.escape(voice)}"] .fav-handle`)?.focus();
  });
  return handle;
}

// ---------- quick voice switch in the player ----------

const MANAGE = "__manage__";

/** The bot the voice switch was last drawn for; the voice it shows and changes is that bot's when it has its own. */
var switchShows: string | undefined;

/** Favourites in their order; the voice in use is added on top when it isn't one of them. */
function renderVoiceSwitch() {
  const select = $<HTMLSelectElement>("voice-switch");
  const label = (short: string) => {
    const v = voiceList.find((x) => x.ShortName === short);
    return v ? nameOf(v) : short;
  };
  switchShows = playerBot();
  const inUse = voiceFor(switchShows);
  const own = switchShows !== undefined && switchShows in settings.botVoices;
  select.parentElement!.title = own ? `Switch voice for ${botTitle(switchShows!)}` : "Switch voice";
  const shorts = settings.favourites.includes(inUse) ? settings.favourites : [inUse, ...settings.favourites];
  const options = shorts.map((short) => new Option(label(short), short));
  options.push(new Option(settings.favourites.length ? "Manage favourites…" : "Add favourite voices…", MANAGE));
  select.replaceChildren(...options);
  select.value = inUse;
}

$<HTMLSelectElement>("voice-switch").addEventListener("change", (event) => {
  const select = event.target as HTMLSelectElement;
  if (select.value === MANAGE) {
    select.value = voiceFor(switchShows);
    $("open-settings").click();
    ui.voice.focus();
    return;
  }
  const bot = switchShows;
  const voice = select.value;
  setSettings(bot !== undefined && bot in settings.botVoices ? { botVoices: { ...settings.botVoices, [bot]: voice } } : { voice });
  // While a reply plays it carries on in the new voice; otherwise say hello in it.
  hear(0, voice);
});

// ---------- voices ----------

const languageNames = new Intl.DisplayNames([orca.locale || navigator.language], { type: "language" });
const localeName = (locale: string) => {
  try {
    return languageNames.of(locale) ?? locale;
  } catch {
    return locale;
  }
};

/** Windows' own voices, listed first. */
const OFFLINE = "On this computer (offline)";
/** The voice the configured TTS server offers. */
const SERVER = "Your TTS server";

/** The listed voices with the server voice for the current settings: the worker's copy can lag a pulse behind. */
function withServerVoice(voices: Voice[]): Voice[] {
  const without = voices.filter((v) => !isApiVoice(v.ShortName));
  const name = settings.apiTts.voice.trim() || settings.apiTts.model.trim();
  if (!settings.apiTts.url.trim() || !name) return without;
  return [...without, { ShortName: `api:${name}`, Locale: "", Gender: "", FriendlyName: `${name} (server)` }];
}

/** A stored setting can be anything: a non-string language is no filter at all. */
const langSetting = () => (typeof settings.lang === "string" ? settings.lang : "");

/** The voice list saved before this load: where a gone voice's language is found when its name does not say it. */
let savedVoices: Voice[] = [];
/** The lists that did not come with it ("edge", "win"…): their voices are hidden, not gone. */
let failedVoices: string[] = [];
let paintedVoices: Voice[] | undefined;
let paintedLang: string | undefined;

/** Rebuild the voice select when the list or the language filter changed; renderSettings runs on every slider release. */
function syncVoices() {
  if (voiceList === paintedVoices && langSetting() === paintedLang) return;
  // The saved voice is gone (removed, or dropped by Microsoft): one of its own class reads instead, or every
  // reading would fail. Judged on the whole list, so the language filter never swaps it; setSettings paints.
  const instead = replacementVoice(withServerVoice(voiceList), settings.voice, langSetting(), savedVoices, failedVoices);
  if (instead) return setSettings({ voice: instead });
  paintedVoices = voiceList;
  paintedLang = langSetting();
  // Filtering narrows what is offered; a saved voice that is still listed always stays and is never replaced.
  const voices = offeredVoices(withServerVoice(voiceList), paintedLang, settings.voice);
  const groups = Map.groupBy(voices, (v) => (isApiVoice(v.ShortName) ? SERVER : isOffline(v) ? OFFLINE : `Online · ${localeName(v.Locale)}`));
  ui.voice.replaceChildren(
    ...[...groups]
      .sort(([a], [b]) => Number(b === OFFLINE) - Number(a === OFFLINE) || a.localeCompare(b))
      .map(([language, list]) => {
        const group = document.createElement("optgroup");
        group.label = language;
        for (const v of list) group.append(new Option(`${nameOf(v)} (${isOffline(v) && v.Locale ? localeName(v.Locale) : v.Gender})`, v.ShortName));
        return group;
      }),
  );
  if (!voices.some((v) => v.ShortName === settings.voice)) ui.voice.append(new Option(settings.voice, settings.voice));
  if ([...ui.voice.options].some((o) => o.value === settings.voice)) ui.voice.value = settings.voice;
}

function showVoices(voices: Voice[]) {
  voiceList = voices;
  paintedVoices = undefined;
  syncVoices();
  renderLangs();
  renderSettings();
}

async function loadVoices() {
  const cached = load<{ at: number; voices: Voice[]; failed?: string[] } | null>("voices2", null);
  savedVoices = cached?.voices ?? [];
  failedVoices = cached?.failed ?? [];
  if (cached?.voices.length) showVoices(cached.voices);
  if (cached && Date.now() - cached.at < VOICES_MAX_AGE_MS) return;
  try {
    // A list that did not come (the online service unreachable, an engine of this computer failing): keep its saved voices, and ask again next time (at: 0).
    const answer = await request<{ voices: Voice[]; failed: string[] }>("voices");
    const { voices, complete, missing } = freshVoices(answer.voices, cached?.voices ?? [], settings.voice, answer.failed);
    failedVoices = answer.failed;
    save("voices2", { at: complete ? Date.now() : 0, voices, failed: answer.failed });
    showVoices(voices);
    if (missing) setStatus(VOICES_WARNING[missing], true);
  } catch (error) {
    if (cached) return;
    ui.voice.replaceChildren(new Option(settings.voice, settings.voice));
    setStatus(`Could not load voices: ${errorText(error)}`, true);
  }
}

// =====================================================================================
// Start
// =====================================================================================

renderSettings();
setState("idle");
// A panel closed while it played could not say it stopped.
request("playing", {}).catch(() => {});
showView("replies");
loadVoices();
listConversations().then(pulse);
setInterval(pulse, PULSE_MS);
setInterval(() => listConversations(), LIST_MS);
// Relative times ("3 min ago") stay right without re-fetching anything.
setInterval(() => {
  for (const reply of replies) {
    const card = cards.get(reply.id);
    if (card) card.querySelector("time")!.textContent = ago(reply.at);
  }
  renderGuess();
}, 30_000);
document.addEventListener("visibilitychange", () => !document.hidden && pulse());
addEventListener("resize", () => requestAnimationFrame(measure));
