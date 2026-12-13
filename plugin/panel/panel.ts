/**
 * The panel: every agent reply as a card with its own play button, a paste box for anything else,
 * and the settings. The frame has no network and no files, so replies and audio both come from
 * the plugin's worker through `orca.plugin.request`.
 *
 * Playback is the Read Aloud plugin's player (MIT, github.com/shu-vro/orca-read-aloud): one
 * AudioContext that keeps running, each sentence an AudioBufferSourceNode, the next two sentences
 * synthesized ahead, and the spoken word highlighted with the CSS Custom Highlight API.
 */

import { align, signed, splitSentences, stripMarkdown, voiceName, wordAt, type Boundary, type Sentence, type Word } from "../src/text.ts";
import { defaultRules, speakable, type SpeechRules } from "../src/speech.ts";
import type { Conversation, Reply } from "../src/replies.ts";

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
  /** Percent relative to the voice's normal speed. */
  rate: 0,
  /** Hz relative to the voice's normal pitch. */
  pitch: 0,
  /** Percent relative to normal loudness. */
  volume: 0,
  wordHighlight: true,
  autoRead: true,
  pasteRead: true,
  notes: true,
  include: "answer" as "answer" | "full",
  rules: { ...defaultRules } as SpeechRules,
  /** Left tab: the chat on screen in Orca. Right tab: the one picked from the list. */
  mode: "current" as "current" | "other",
  /** The conversation picked under "Other chats". */
  picked: "",
  /** Voice short names, in the order they were starred. */
  favourites: [] as string[],
  /** Speed, pitch and volume remembered per voice; `rate`/`pitch`/`volume` above are the current voice's. */
  tuning: {} as Record<string, Tuning>,
};
type Tuning = { rate: number; pitch: number; volume: number };
const NEUTRAL: Tuning = { rate: 0, pitch: 0, volume: 0 };
type Settings = typeof defaults;
type Voice = { ShortName: string; Locale: string; Gender: string };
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
  conversation: $<HTMLSelectElement>("conversation"),
  following: $("following"),
  replies: $("replies"),
  empty: $("empty"),
  input: $<HTMLTextAreaElement>("input"),
  pasteReader: $("paste-reader"),
  edit: $<HTMLButtonElement>("edit"),
  clear: $<HTMLButtonElement>("clear"),
  readPaste: $<HTMLButtonElement>("read-paste"),
  voice: $<HTMLSelectElement>("voice"),
  include: $<HTMLSelectElement>("include"),
  reset: $<HTMLButtonElement>("reset"),
};

const stored = load<Partial<Settings>>("settings", {});
const MAX_FAVOURITES = 10;
let settings: Settings = { ...defaults, ...stored, rules: { ...defaultRules, ...(stored.rules ?? {}) }, tuning: { ...(stored.tuning ?? {}) } };
// Settings saved before tuning was per voice: what was set belongs to the voice in use then.
if (!settings.tuning[settings.voice]) {
  const { rate, pitch, volume } = settings;
  if (rate || pitch || volume) settings.tuning[settings.voice] = { rate, pitch, volume };
}

// One time: start at 1.25x speed (the Speed setting still changes it).
if (!load("speedPatched", false)) {
  if (!settings.rate && !settings.tuning[settings.voice]) {
    settings.rate = 25;
    settings.tuning[settings.voice] = { rate: 25, pitch: settings.pitch, volume: settings.volume };
    save("settings", settings);
  }
  save("speedPatched", true);
}

const tuningFor = (voice: string): Tuning => ({ ...NEUTRAL, ...(settings.tuning[voice] ?? {}) });

function errorText(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  if (code === "unavailable") return "The plugin's worker could not start. Is the plugin enabled?";
  if (code === "timeout") return "That took too long to answer.";
  return message || String(error);
}

function setStatus(text: string, error = false) {
  ui.status.textContent = text;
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
/** The element the sentences are drawn in: a reply card's reader or the paste reader. */
let stage: HTMLElement | undefined;
/** What is loaded: a reply id, "paste", or undefined. */
let owner: string | undefined;
let index = 0;
/** Bumped on every seek or stop, so work started for an earlier position knows it is stale. */
let generation = 0;
let current: Clip | undefined;
let node: AudioBufferSourceNode | undefined;
let startedAt = 0;
let offset = 0;
let state: "idle" | "loading" | "playing" | "paused" = "idle";
let following = false;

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
  ui.stop.disabled = !active;
  ui.prev.disabled = !active || index <= 0;
  ui.next.disabled = !active || index >= sentences.length - 1;
  const progress = active && sentences.length ? ((index + (next === "playing" ? 1 : 0)) / sentences.length) * 100 : 0;
  ui.progress.style.width = `${progress}%`;
  if (next === "playing") setStatus(`Sentence ${index + 1} of ${sentences.length}`);
  if (next === "loading") setStatus("Loading…");
  if (next === "paused") setStatus("Paused");
  for (const card of cards.values()) {
    const mine = card.dataset.id === owner;
    card.classList.toggle("active", mine && active);
    card.classList.toggle("sounding", mine && sounding);
    card.querySelector(".play")?.setAttribute("aria-label", mine && sounding ? "Pause this reply" : "Play this reply");
  }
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

async function make(text: string, { voice, rate, pitch, volume }: Settings, signal: AbortSignal): Promise<Clip> {
  const { audio, boundaries } = await request<{ audio: string; boundaries: Boundary[] }>(
    "speak",
    { text, voice, rate: signed(rate, "%"), pitch: signed(pitch, "Hz"), volume: signed(volume, "%") },
    { signal },
  );
  const buffer = await context.decodeAudioData(decodeBase64(audio));
  const words = align(text, boundaries);
  const last = words.at(-1);
  const length = last ? Math.min(buffer.duration, last.end + SENTENCE_GAP) : buffer.duration;
  return { buffer, words, length };
}

function clip(i: number): Promise<Clip> {
  const { voice, rate, pitch, volume } = settings;
  const key = [voice, rate, pitch, volume, sentences[i].text].join("|");
  let pending = cache.get(key);
  cache.delete(key);
  if (!pending) {
    const controller = new AbortController();
    pending = make(sentences[i].text, settings, controller.signal);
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
  if (box.top < 0 || box.bottom > innerHeight - 110) {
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
  setStatus("Finished");
  ui.progress.style.width = "100%";
  context.suspend();
}

function stop() {
  if (state === "idle") return;
  finish();
  setStatus("Ready");
  ui.progress.style.width = "0%";
}

function start(i = 0) {
  sampleRequest?.abort();
  sample?.stop();
  context.resume(); // needs the click or key press that got us here
  play(i);
}

function pause() {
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
/** The conversation shown: what the worker resolved "current" to, or the one picked. */
let shownConversation: string | null = null;
/** How the worker found the current chat: tab, folder, latest or empty-chat. */
let shownHow = "";
let shownFingerprint = "";
let replies: Reply[] = [];
const cards = new Map<string, HTMLElement>();
/** Replies already finished when first seen, or already read automatically: never auto-read. */
const settled = new Set<string>();

const spokenText = (reply: Reply) => speakable(settings.include === "full" ? reply.full : reply.answer, settings.rules);
const shownText = (reply: Reply) => stripMarkdown(settings.include === "full" ? reply.full : reply.answer);

const agentNames: Record<string, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity", gemini: "Gemini", dsh: "DeepSeek" };
const agentName = (agent: string) => agentNames[agent] ?? agent.charAt(0).toUpperCase() + agent.slice(1);

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" });
function ago(ms: number): string {
  if (!ms) return "";
  const seconds = Math.round((ms - Date.now()) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 45) return "just now";
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(seconds / 3600), "hour");
  return rtf.format(Math.round(seconds / 86400), "day");
}

function describe(c: Conversation): string {
  const where = c.place ? ` · ${c.place}` : "";
  const kind = c.source === "terminal" ? " (terminal)" : "";
  return `${agentName(c.agent)}${kind}${where} — ${c.title}`;
}

/** When the person last talked to it: their last message, else the agent's last activity. */
const lastTalked = (c: Conversation) => c.askedAt || c.updatedAt;

function renderConversations() {
  // Other chats: most recently talked to first.
  const sorted = [...conversations].sort((a, b) => lastTalked(b) - lastTalked(a));
  const options = sorted.map((c) => new Option(`${describe(c)} · ${ago(lastTalked(c))}`, c.id));
  if (settings.picked && !conversations.some((c) => c.id === settings.picked)) {
    options.unshift(new Option("(A conversation no longer listed)", settings.picked));
  }
  ui.conversation.replaceChildren(...options);
  if (settings.picked) ui.conversation.value = settings.picked;

  const shown = conversations.find((c) => c.id === shownConversation);
  let note = "";
  if (settings.mode === "current") {
    if (shownHow === "empty-chat") note = "The chat on screen has no replies yet.";
    else if (shown && shownHow === "tab") note = describe(shown);
    else if (shown && shownHow === "folder") note = `${describe(shown)} (the last chat in this workspace)`;
    else if (shown) note = `No chat tab open, so showing the one you last typed in: ${describe(shown)}`;
  }
  ui.following.textContent = note;
  ui.following.hidden = !note;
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
  });
  return card;
}

function fillCard(card: HTMLElement, reply: Reply) {
  const ask = card.querySelector<HTMLElement>(".ask")!;
  ask.textContent = reply.fromAgent ? "Message from another agent" : reply.prompt ? `You: ${reply.prompt}` : "Reply";
  ask.title = reply.prompt;
  card.querySelector("time")!.textContent = ago(reply.at);
  const preview = card.querySelector<HTMLElement>(".preview")!;
  const text = shownText(reply);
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
    $("engine").textContent = `Reading chats with ${answer.engine}.`;
    if (answer.problems.length) setStatus(answer.problems.join(" "), true);
    renderConversations();
  } catch (error) {
    setStatus(errorText(error), true);
  }
}

let pulsing = false;
/** The error the last pulse put in the status line; the next one that works takes it away. */
let pulseError = "";
async function pulse() {
  // Keeps checking while the panel is hidden behind another tab, so replies are still read aloud.
  if (pulsing) return;
  pulsing = true;
  try {
    const wanted = settings.mode === "current" ? "current" : settings.picked || ui.conversation.value || "current";
    const { conversationId, fingerprint, how, muted } = await request<{ conversationId: string | null; fingerprint: string; how: string; muted?: boolean }>("pulse", {
      conversationId: wanted,
      // The worker reads aloud by itself while no panel is on screen, with these settings.
      visible: !document.hidden,
      prefs: {
        autoRead: settings.autoRead,
        wanted,
        include: settings.include,
        notes: settings.notes,
        rules: settings.rules,
        voice: settings.voice,
        rate: signed(settings.rate, "%"),
        pitch: signed(settings.pitch, "Hz"),
        volume: signed(settings.volume, "%"),
      },
    });
    if (typeof muted === "boolean") $<HTMLInputElement>("autoRead").checked = !muted;
    if (how !== shownHow) {
      shownHow = how;
      renderConversations();
    }
    if (conversationId !== shownConversation) {
      shownConversation = conversationId;
      shownFingerprint = "";
      if (owner && !replies.some((r) => r.id === owner)) stop();
      replies = [];
      for (const [id, card] of cards) if (id !== owner) (card.remove(), cards.delete(id));
      renderConversations();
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
    if (pulseError && ui.status.textContent === pulseError) setStatus("Ready");
    pulseError = "";
  } catch (error) {
    setStatus((pulseError = errorText(error)), true);
  } finally {
    pulsing = false;
  }
}

ui.conversation.addEventListener("change", () => {
  settings.picked = ui.conversation.value;
  save("settings", settings);
  shownFingerprint = "";
  pulse();
});

// =====================================================================================
// Paste
// =====================================================================================

function readPaste() {
  const raw = ui.input.value;
  save("text", raw);
  ui.pasteReader.hidden = false;
  ui.input.hidden = true;
  ui.edit.hidden = false;
  if (!load_("paste", speakable(raw, settings.rules), ui.pasteReader)) showEditor();
}

function showEditor() {
  if (owner === "paste") stop();
  ui.pasteReader.hidden = true;
  ui.input.hidden = false;
  ui.edit.hidden = true;
  ui.input.focus();
}

ui.readPaste.addEventListener("click", readPaste);
ui.edit.addEventListener("click", showEditor);
ui.clear.addEventListener("click", () => {
  ui.input.value = "";
  save("text", "");
  showEditor();
  setStatus("Ready");
});
ui.input.value = load("text", "");
ui.input.addEventListener("input", () => save("text", ui.input.value));
ui.input.addEventListener("paste", () => {
  if (!settings.pasteRead || ui.input.value.trim()) return;
  setTimeout(readPaste); // let the paste land first; the paste is the gesture audio needs
});
ui.input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    readPaste();
  }
});

// =====================================================================================
// Tabs, transport, keys
// =====================================================================================

type View = "replies" | "paste" | "settings";
let view: View = "replies";

/** Replies is the main view; Paste and Settings open from the icons and close back to it. */
function showView(next: View) {
  view = next;
  for (const name of ["replies", "paste", "settings"] as View[]) $(`view-${name}`).hidden = name !== next;
  $("open-paste").setAttribute("aria-pressed", String(next === "paste"));
  $("open-settings").setAttribute("aria-pressed", String(next === "settings"));
  for (const mode of ["current", "other"] as const) {
    $(`mode-${mode}`).setAttribute("aria-selected", String(next === "replies" && settings.mode === mode));
  }
  $<HTMLElement>("picker").hidden = settings.mode !== "other";
  save("view", next);
  if (next === "replies") requestAnimationFrame(measure);
}

function setMode(mode: Settings["mode"]) {
  const changed = mode !== settings.mode;
  settings.mode = mode;
  if (mode === "other" && !settings.picked) {
    // Start on the most recently talked-to chat that isn't the one on screen.
    const other = [...conversations].sort((a, b) => lastTalked(b) - lastTalked(a)).find((c) => c.id !== shownConversation);
    settings.picked = other?.id ?? "";
  }
  save("settings", settings);
  showView("replies");
  renderConversations();
  if (changed) {
    shownFingerprint = "";
    pulse();
  }
}

$("mode-current").addEventListener("click", () => setMode("current"));
$("mode-other").addEventListener("click", () => setMode("other"));
$("open-paste").addEventListener("click", () => showView(view === "paste" ? "replies" : "paste"));
$("open-settings").addEventListener("click", () => showView(view === "settings" ? "replies" : "settings"));

ui.toggle.addEventListener("click", toggle);
ui.stop.addEventListener("click", stop);
ui.prev.addEventListener("click", () => seek(-1));
ui.next.addEventListener("click", () => seek(1));

document.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  if (target.closest("textarea, input, select, button") || event.metaKey || event.ctrlKey || event.altKey) return;
  const actions: Record<string, () => void> = { " ": toggle, ArrowLeft: () => seek(-1), ArrowRight: () => seek(1), Escape: stop };
  const action = actions[event.key];
  if (!action) return;
  event.preventDefault();
  action();
});

orca.plugin.on("latest", () => playLatest());

// =====================================================================================
// Settings
// =====================================================================================

function setSettings(patch: Partial<Settings>) {
  const before = settings;
  let next: Settings = { ...settings, ...patch, rules: { ...settings.rules, ...(patch.rules ?? {}) } };
  const tuned = "rate" in patch || "pitch" in patch || "volume" in patch;
  if (next.voice !== before.voice && !tuned) {
    // A different voice brings back its own speed, pitch and volume.
    next = { ...next, ...tuningFor(next.voice) };
  } else if (tuned) {
    const { rate, pitch, volume } = next;
    const isNeutral = !rate && !pitch && !volume;
    const tuning = { ...next.tuning };
    if (isNeutral) delete tuning[next.voice];
    else tuning[next.voice] = { rate, pitch, volume };
    next = { ...next, tuning };
  }
  settings = next;
  save("settings", settings);
  renderSettings();
  const audible = (["voice", "rate", "pitch", "volume"] as const).some((k) => before[k] !== settings[k]);
  if (audible) cancel();
  if (audible && (state === "playing" || state === "loading")) play(index);
  else if (audible && state === "paused") current = undefined;
  if (before.include !== settings.include) renderReplies();
}

const speed = (rate: number) => `${(1 + rate / 100).toFixed(2).replace(/\.?0+$/, "")}×`;
const sliders = {
  rate: speed,
  pitch: (n: number) => `${signed(n, "")} Hz`,
  volume: (n: number) => `${signed(n, "")}%`,
} as const;
type Slider = keyof typeof sliders;
const SPEED_PRESETS = [-25, 0, 25, 50, 100];

// Windows' own voices come from the worker with ids starting "win:" (offline, no word timings, no pitch).
const WIN = "win:";
const isWin = (shortName: string) => shortName.startsWith(WIN);
const nameOf = (v: { ShortName: string; Locale: string }) =>
  isWin(v.ShortName) ? v.ShortName.slice(WIN.length).replace(/^Microsoft /, "").replace(/ Desktop$/, "") : voiceName(v.ShortName, v.Locale);
// "Read new replies aloud" is the worker's on/off switch (shared with Ctrl+Alt+M and the status bar item), handled on its own.
const SWITCHES = ["notes", "pasteRead", "wordHighlight"] as const;
const RULE_SELECTS = ["code", "links", "paths", "ids", "tables"] as const;

function paint(key: Slider, value: number) {
  const input = $<HTMLInputElement>(key);
  const fill = ((value - Number(input.min)) / (Number(input.max) - Number(input.min))) * 100;
  input.style.setProperty("--fill", `${fill}%`);
  $(`${key}-out`).textContent = sliders[key](value);
  if (key === "rate") for (const chip of $("presets").children) chip.setAttribute("aria-pressed", String(Number((chip as HTMLElement).dataset.rate) === value));
}

function renderSettings() {
  const v = voiceList.find((x) => x.ShortName === settings.voice);
  const who = v ? nameOf(v) : "This voice";
  $("tuning-for").textContent = `${who}'s speed, pitch and volume`;
  $("tuning-for").title = "Remembered separately for each voice";
  $<HTMLButtonElement>("tuning-reset").hidden = !settings.tuning[settings.voice];
  for (const key of Object.keys(sliders) as Slider[]) {
    $<HTMLInputElement>(key).value = String(settings[key]);
    paint(key, settings[key]);
  }
  for (const key of SWITCHES) $<HTMLInputElement>(key).checked = settings[key];
  for (const key of RULE_SELECTS) $<HTMLSelectElement>(`rule-${key}`).value = settings.rules[key];
  $<HTMLInputElement>("rule-shortCode").checked = settings.rules.shortCode > 0;
  $<HTMLInputElement>("rule-shortCode").disabled = settings.rules.code !== "mention";
  ui.include.value = settings.include;
  if ([...ui.voice.options].some((o) => o.value === settings.voice)) ui.voice.value = settings.voice;
  const win = isWin(settings.voice);
  $<HTMLSelectElement>("voice-source").value = win ? "windows" : "edge";
  const pitch = $<HTMLInputElement>("pitch");
  pitch.disabled = win;
  pitch.title = win ? "Windows voices don't support pitch" : "";
  renderFavourites();
}

$<HTMLSelectElement>("voice-source").addEventListener("change", (e) => {
  const select = e.target as HTMLSelectElement;
  const win = select.value === "windows";
  if (win === isWin(settings.voice)) return;
  save(win ? "lastEdgeVoice" : "lastWinVoice", settings.voice);
  const remembered = load<string>(win ? "lastWinVoice" : "lastEdgeVoice", "");
  const pool = voiceList.filter((v) => isWin(v.ShortName) === win);
  const pick = pool.find((v) => v.ShortName === remembered) ?? pool.find((v) => v.Locale.startsWith("en")) ?? pool[0];
  if (!pick) {
    select.value = win ? "edge" : "windows";
    return setStatus(win ? "No Windows voices found on this computer." : "Edge voices haven't loaded yet.", true);
  }
  setSettings({ voice: pick.ShortName });
  showVoices(voiceList);
  hear(0);
});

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
for (const key of SWITCHES) $<HTMLInputElement>(key).addEventListener("change", (e) => setSettings({ [key]: (e.target as HTMLInputElement).checked }));
for (const key of RULE_SELECTS) {
  $<HTMLSelectElement>(`rule-${key}`).addEventListener("change", (e) =>
    setSettings({ rules: { ...settings.rules, [key]: (e.target as HTMLSelectElement).value } as SpeechRules }),
  );
}
$<HTMLInputElement>("rule-shortCode").addEventListener("change", (e) =>
  setSettings({ rules: { ...settings.rules, shortCode: (e.target as HTMLInputElement).checked ? defaultRules.shortCode || 60 : 0 } }),
);
ui.include.addEventListener("change", () => setSettings({ include: ui.include.value as Settings["include"] }));
ui.voice.addEventListener("change", () => {
  setSettings({ voice: ui.voice.value });
  hear();
});
$("hear").addEventListener("click", () => hear(0));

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
      const clip = await make(`Hi, I'm ${name}. This is how I'll sound reading your replies.`, { ...settings, voice, ...tuningFor(voice) }, controller.signal);
      if (controller.signal.aborted || state === "playing" || state === "loading") return;
      const source = (sample = context.createBufferSource());
      source.buffer = clip.buffer;
      source.connect(context.destination);
      source.onended = () => sample === source && state === "idle" && setStatus("Ready");
      source.start(0, 0, clip.length);
    } catch (error) {
      if (!controller.signal.aborted) setStatus(`Could not play the sample: ${errorText(error)}`, true);
    }
  }, delay);
}
// Favourites survive a reset: they are a collection, not a setting to undo.
ui.reset.addEventListener("click", () =>
  setSettings({ ...defaults, rules: { ...defaultRules }, mode: settings.mode, picked: settings.picked, favourites: settings.favourites, tuning: {} }),
);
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

function renderFavourites() {
  const box = $("favourites");
  const tiles = settings.favourites.map((short) => {
    const v = voiceList.find((x) => x.ShortName === short);
    const tile = document.createElement("div");
    tile.className = "fav";
    tile.dataset.voice = short;
    tile.classList.toggle("chosen", short === settings.voice);
    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "fav-pick";
    pick.setAttribute("aria-pressed", String(short === settings.voice));
    pick.title = short === settings.voice ? "The voice in use" : "Use this voice";
    const name = document.createElement("span");
    name.className = "fav-name";
    name.textContent = v ? nameOf(v) : short;
    const sub = document.createElement("span");
    sub.className = "fav-sub";
    const t = settings.tuning[short];
    const custom = t ? ` · ${speed(t.rate)}${t.pitch || t.volume ? ", tuned" : ""}` : "";
    sub.textContent = v ? `${localeName(v.Locale)} · ${v.Gender}${custom}` : "Not in the voice list";
    pick.append(name, sub);
    pick.addEventListener("click", () => {
      if (short === settings.voice) return hear(0);
      setSettings({ voice: short });
      hear(0);
    });
    const actions = document.createElement("div");
    actions.className = "fav-actions";
    const listen = document.createElement("button");
    listen.type = "button";
    listen.className = "link hear";
    listen.textContent = "Hear it";
    listen.setAttribute("aria-label", `Hear ${name.textContent}`);
    listen.addEventListener("click", () => hear(0, short));
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "fav-remove";
    remove.textContent = "★";
    remove.title = "Remove from favourites";
    remove.setAttribute("aria-label", `Remove ${name.textContent} from favourites`);
    remove.addEventListener("click", () => toggleFavourite(short));
    actions.append(listen, remove);
    tile.append(pick, actions, dragHandle(tile, name.textContent ?? short));
    return tile;
  });
  box.replaceChildren(...tiles);
  box.hidden = !tiles.length;
  $("fav-empty").hidden = tiles.length > 0;
  $("fav-count").textContent = tiles.length ? `${tiles.length} of ${MAX_FAVOURITES}` : "";
  renderVoiceSwitch();
  const starred = settings.favourites.includes(settings.voice);
  const star = $<HTMLButtonElement>("favourite");
  star.textContent = starred ? "★ Favourite" : "☆ Favourite";
  star.setAttribute("aria-pressed", String(starred));
  star.title = starred ? "Remove this voice from favourites" : "Keep this voice in favourites";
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

/** Favourites in their order; the voice in use is added on top when it isn't one of them. */
function renderVoiceSwitch() {
  const select = $<HTMLSelectElement>("voice-switch");
  const label = (short: string) => {
    const v = voiceList.find((x) => x.ShortName === short);
    return v ? nameOf(v) : short;
  };
  const shorts = settings.favourites.includes(settings.voice) ? settings.favourites : [settings.voice, ...settings.favourites];
  const options = shorts.map((short) => new Option(label(short), short));
  options.push(new Option(settings.favourites.length ? "Manage favourites…" : "Add favourite voices…", MANAGE));
  select.replaceChildren(...options);
  select.value = settings.voice;
}

$<HTMLSelectElement>("voice-switch").addEventListener("change", (event) => {
  const select = event.target as HTMLSelectElement;
  if (select.value === MANAGE) {
    select.value = settings.voice;
    showView("settings");
    return;
  }
  setSettings({ voice: select.value });
  // While a reply plays it carries on in the new voice; otherwise say hello in it.
  hear(0);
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

function showVoices(voices: Voice[]) {
  voiceList = voices;
  // The list shows the voices of the chosen source only.
  const groups = Map.groupBy(voices.filter((v) => isWin(v.ShortName) === isWin(settings.voice)), (v) => localeName(v.Locale));
  ui.voice.replaceChildren(
    ...[...groups]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([language, list]) => {
        const group = document.createElement("optgroup");
        group.label = language;
        for (const v of list) group.append(new Option(`${nameOf(v)} (${v.Gender})`, v.ShortName));
        return group;
      }),
  );
  if (!voices.some((v) => v.ShortName === settings.voice)) {
    // Replace it only with one of its own kind, and only when that kind was listed: Windows voices keep the
    // text on this computer, and the Edge ones are missing from the list when offline.
    const local = settings.voice.startsWith("win:");
    const sameKind = voices.find((v) => v.ShortName.startsWith("win:") === local);
    if (sameKind) setSettings({ voice: local ? sameKind.ShortName : defaults.voice });
    else ui.voice.replaceChildren(new Option(settings.voice, settings.voice));
  }
  renderSettings();
}

async function loadVoices() {
  const cached = load<{ at: number; voices: Voice[] } | null>("voices2", null);
  if (cached?.voices.length) showVoices(cached.voices);
  if (cached && Date.now() - cached.at < VOICES_MAX_AGE_MS) return;
  try {
    let voices = await request<Voice[]>("voices");
    // Only Windows' own voices came back: offline. Keep the saved Edge ones with them, and ask again next time (at: 0).
    const isWindows = (v: Voice) => v.ShortName.startsWith("win:");
    const offline = voices.every(isWindows);
    if (offline) voices = [...(cached?.voices ?? []).filter((v) => !isWindows(v)), ...voices];
    save("voices2", { at: offline ? 0 : Date.now(), voices });
    showVoices(voices);
    if (!voices.some((v) => isWindows(v) === isWin(settings.voice))) setStatus("Could not load the Edge voices. Windows voices work offline.", true);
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
showView(load<View>("view", "replies"));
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
  renderConversations();
}, 30_000);
document.addEventListener("visibilitychange", () => !document.hidden && pulse());
addEventListener("resize", () => requestAnimationFrame(measure));
