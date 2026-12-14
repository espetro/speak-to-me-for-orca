/**
 * What is worth saying out loud. Agent replies are full of things nobody wants read to them: code,
 * long web addresses, file paths, commit hashes. By default links and IDs are left out, a path is
 * cut to its file name, and code gets a short spoken pointer ("see the code snippet in the chat").
 * Every rule can be switched to read the thing in full instead.
 *
 * Runs before `stripMarkdown`, on the raw Markdown, because fences and link syntax are what tell
 * code and links apart from prose.
 */

import { stripMarkdown } from "./text.ts";

export type SpeechRules = {
  /** Fenced code blocks. `mention` says there is one; short one-liners are still read (see `shortCode`). */
  code: "mention" | "read" | "skip";
  /** One-line code blocks up to this many characters are read even when `code` is `mention`. 0 = never. */
  shortCode: number;
  /** Web addresses: `domain` says only the site ("github.com"), `skip` also drops lines that hold nothing but links or files. */
  links: "domain" | "read" | "skip";
  /** File paths: `name` says only the last part ("worker.ts"). */
  paths: "name" | "read" | "skip";
  /** Commit hashes, UUIDs and similar strings of letters and digits. */
  ids: "mention" | "read" | "skip";
  /** Markdown tables: `mention` says there is one, `read` reads it row by row. */
  tables: "mention" | "read";
  /** A line with one of these in it is left out, whatever the case. */
  skipLines?: string[];
};

export const defaultRules: SpeechRules = {
  code: "mention",
  shortCode: 60,
  links: "skip",
  paths: "name",
  ids: "skip",
  tables: "read",
};

/** Inline code longer than this is a snippet, not a word, and is mentioned like a block. */
const LONG_INLINE_CODE = 48;

const FENCE = /^[ \t]{0,3}(```+|~~~+)[^\n]*\n([\s\S]*?)(?:^[ \t]{0,3}\1[ \t]*$|(?![\s\S]))/gm;
const URL = /\bhttps?:\/\/[^\s<>()\[\]"'`]+[^\s<>()\[\]"'`.,;:!?]/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** Hex runs of 7+ (a short commit hash) with at least one digit and one letter, so ordinary words never match. */
const HEX_ID = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,}\b/gi;
/** Absolute or home paths with at least two segments, or relative ones ending in a file name. */
const PATH = /(?<![\w/.:])(?:~|\.{1,2})?\/(?:[\w.@+-]+\/)+[\w.@+-]+\/?|\b(?:[\w@+-]+\/){2,}[\w.@+-]*\.\w{1,6}\b/g;
const WINDOWS_PATH = /\b[a-z]:[\\/](?:[^\s\\/:*?"<>|`]+[\\/])*[^\s\\/:*?"<>|`,;)]*/gi;
const LINK = /(!?)\[([^\]]*)\]\((<[^>\n]*>|(?:[^()\s]|\([^()]*\))+)\)/g;
/** "report.pdf", "#12" or an address: a link's words that only name the thing it opens. */
const NAME_ONLY = /^(?:\S+\.\w{1,6}|\S*#\d+|https?:\S+|\S*[\\/]\S*)$/;
/** "Open it", "PC에서 보기": words that only say to press. */
const PRESS =
  /^(?:(?:open|view|see|show|preview|download|click)(?: (?:it|this|here|now|(?:the )?(?:file|page|link|preview|folder|image|pdf|site)))?|link|here|.{0,20}(?:보기|열기|링크|여기|바로 ?가기|다운로드))$/i;
/** A page served from this computer or the home network: "[phone](http://192.168.0.2:8000)". */
const LOCAL = /^<?https?:\/\/(?:localhost|127(?:\.\d+){3}|10(?:\.\d+){3}|192\.168(?:\.\d+){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d+){2}|\[::1\])(?=[:/?#>]|$)/i;
/** A link whose words are worth hearing even alone in a line, like "Note: [Refund policy](…)", is not one of these. */
const pointless = (words: string, address: string) => !words || NAME_ONLY.test(words) || PRESS.test(words) || LOCAL.test(address);
const ARROW = /[→←↑↓⇒➜➡►▶]\uFE0F?/gu;
/** Emoji, without the few that are ordinary signs. */
const EMOJI = /(?![©®™↔])\p{Extended_Pictographic}(?:[\uFE0F\u{1F3FB}-\u{1F3FF}]|\u200D\p{Extended_Pictographic})*/gu;
const TABLE = /(?:^[ \t]*\|.*\|[ \t]*\n){2,}/gm;

export function domainOf(url: string): string {
  try {
    return new globalThis.URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "a website";
  }
}

const fileName = (path: string) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

/** True for a line like "Preview: [page.html](…) (2 MB)": nothing is left to say once its links and files are gone. */
function onlyLinks(line: string): boolean {
  if (/^\s*(?:\||#)/.test(line)) return false; // table rows and headings
  let found = false;
  const gone = () => ((found = true), " ");
  const left = line
    .replace(LINK, (_all, _image: string, words: string, address: string) => (pointless(words.trim(), address) ? gone() : ` ${words} `))
    .replace(URL, gone)
    .replace(WINDOWS_PATH, gone)
    .replace(PATH, gone)
    .replace(/`[^`\s]+\.\w{1,6}`/g, gone)
    .replace(/\([^()]{0,12}\)/g, " ")
    .replace(/^\s*(?:[-*+>]|\d+[.)])\s+/, "")
    .replace(ARROW, " ")
    .replace(EMOJI, " ");
  if (!found) return false;
  return /^(?:[^:：]{1,30}[:：])?[^\p{L}\p{N}]*$/u.test(left.replace(/[*_`]/g, "").trim());
}

/**
 * Turns one reply into the text that gets spoken. The pointer to code says "in the chat" the first
 * time and stays short after that, so ten snippets do not repeat the same sentence ten times.
 */
export function speakable(markdown: string, rules: SpeechRules = defaultRules, strip = true): string {
  const said = { code: 0, table: 0 };
  let text = markdown.replace(/\r\n?/g, "\n");

  text = text.replace(FENCE, (_all, _fence: string, body: string) => {
    const code = body.replace(/\n+$/, "");
    const oneLiner = !code.includes("\n") && code.trim().length > 0 && code.trim().length <= rules.shortCode;
    if (rules.code === "read" || (rules.code === "mention" && oneLiner)) return `${code}\n`;
    if (rules.code === "skip") return "\n";
    return said.code++ ? "Another code snippet.\n" : "See the code snippet in the chat.\n";
  });

  if (rules.tables === "mention") {
    text = text.replace(TABLE, () => (said.table++ ? "Another table.\n" : "There's a table here; see it in the chat.\n"));
  }

  const skipped = (rules.skipLines ?? []).filter(Boolean).map((words) => words.toLowerCase());
  text = text
    .split("\n")
    .filter((line) => !skipped.some((words) => line.toLowerCase().includes(words)) && !(rules.links === "skip" && onlyLinks(line)))
    // "It is done. [Open it](…) · [on a phone](…)": the links after the last sentence go too.
    .map((line) => {
      const [, start, end] = (rules.links === "skip" && /^(.*[.!?])\s+(\S.*)$/.exec(line)) || [];
      return end && onlyLinks(end) ? start : line;
    })
    .join("\n");

  // Markdown links keep their words; only the address goes.
  text = text.replace(LINK, (_all, _image: string, label: string) => label);

  // Inline code: short is a word to say, long is a snippet to point at.
  text = text.replace(/`([^`\n]+)`/g, (all, code: string) => {
    if (URL.test(code) || code.length <= LONG_INLINE_CODE || rules.code === "read") {
      URL.lastIndex = 0;
      return code;
    }
    URL.lastIndex = 0;
    if (rules.code === "skip") return "";
    return said.code++ ? "another snippet" : "a code snippet (see the chat)";
  });

  // Addresses are set aside first so the path and ID rules never rewrite part of one.
  const links: string[] = [];
  text = text.replace(URL, (url) => {
    links.push(url);
    return `\u0000${links.length - 1}\u0000`;
  });

  if (rules.paths !== "read") {
    const say = (path: string) => (rules.paths === "skip" ? "" : fileName(path));
    text = text.replace(WINDOWS_PATH, say).replace(PATH, say);
  }

  if (rules.ids !== "read") {
    text = text.replace(new RegExp(`${UUID.source}|${HEX_ID.source}`, "gi"), rules.ids === "skip" ? "" : "an ID");
  }

  text = text.replace(/\u0000(\d+)\u0000/g, (_all, n: string) => {
    const url = links[Number(n)];
    if (rules.links === "read") return url;
    if (rules.links === "skip") return "";
    return domainOf(url);
  });

  text = text
    .replace(EMOJI, "")
    .replace(/[ \t]+$/gm, "")
    .replace(new RegExp(`[ \\t]*(?:${ARROW.source})[ \\t]*(?=[^\\s,.)|])`, "gu"), ", ") // "Settings → Voice"
    .replace(ARROW, "");
  if ([rules.links, rules.paths, rules.ids].includes("skip")) {
    // What a left-out address or ID leaves behind.
    text = text.replace(/\([\s,·]*\)/g, "").replace(/(\S)[ \t]{2,}(?=\S)/g, "$1 ").replace(/(\S)[ \t]+(?=[.,;!?](?:\s|$))/gm, "$1");
  }

  return strip ? stripMarkdown(text) : text.trim();
}
