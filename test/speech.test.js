import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultRules, speakable } from "../src/speech.ts";
test("long code blocks are pointed at, once in full", () => {
    const out = speakable("Here:\n\n```ts\nconst a = 1;\nconst b = 2;\n```\n\nAnd:\n\n```\nx\ny\n```\n");
    assert.match(out, /See the code snippet in the chat\./);
    assert.match(out, /Another code snippet\./);
    assert.doesNotMatch(out, /const a/);
});
test("one-line code blocks are read", () => {
    assert.match(speakable("Run:\n\n```sh\nnpm test\n```\n"), /npm test/);
});
test("code can be read in full", () => {
    assert.match(speakable("```\nconst a = 1;\nconst b = 2;\n```", { ...defaultRules, code: "read" }), /const a = 1;\nconst b = 2;/);
});
test("links can say their site", () => {
    const out = speakable("See https://github.com/stablyai/orca/blob/main/docs/x.md and https://www.example.org/a?b=c.", { ...defaultRules, links: "domain" });
    assert.equal(out, "See github.com and example.org.");
});
test("links are left out, and so are lines that hold nothing else", () => {
    const md = [
        "Both are fixed.",
        "Preview: http://localhost:8094/market/ (phone)",
        "[Market card draft](http://100.96.100.99:8094/market/)", // Tailscale
        "- PC: [localhost](http://localhost:1/a)",
        "[shot_1.png](file:///C:/a/shot_1.png), [shot_2.png](file:///C:/a/shot_2.png) [→](file:///C:/a/)",
        "The card is ready. [On this PC](http://localhost:1/a) · [on a phone](http://192.168.0.2:1/a)",
        "**File:** [report.pdf](file:///C:/a/report.pdf) [→](file:///C:/a/) (7.2 MB)",
        "미리보기: [마켓 카드 보기](http://localhost:8094/market/) ([폰](http://192.168.0.2:8094/market/))",
        "I put it in [PR #6](https://github.com/a/b/pull/6) and did not merge it.",
        "- [How to write a plugin that reads aloud](https://example.com/a)",
        "The page (https://example.com/x) is live.",
    ].join("\n");
    assert.equal(speakable(md), "Both are fixed.\nThe card is ready.\nI put it in PR #6 and did not merge it.\nHow to write a plugin that reads aloud\nThe page is live.");
});
test("a link alone in a line is read when its words say something", () => {
    const url = "https://example.com/a";
    for (const [line, spoken] of [
        [`주의: [환불 규정](${url})`, "주의: 환불 규정"],
        [`설치: [필수 안내](${url})`, "설치: 필수 안내"],
        [`Next: [Security update](${url})`, "Next: Security update"],
        [`**최종 결과:** [합격](${url})`, "최종 결과: 합격"],
        [`Done. [Refund policy](${url})`, "Done. Refund policy"],
        ["[Critical security update](https://localhost.example.com/a)", "Critical security update"],
        [`[Open source licenses](${url})`, "Open source licenses"],
        [`[View all reports](${url})`, "View all reports"],
        [`[Open the page](${url})`, ""],
        [`결과: [PC에서 보기](${url}) · [폰](http://192.168.0.2:1/)`, ""],
    ])
        assert.equal(speakable(line), spoken);
});
test("a line with chosen words is left out, the rest is read", () => {
    assert.equal(speakable("Done.\n\nHandoff updated. c?", { ...defaultRules, skipLines: ["handoff UPDATED"] }), "Done.");
});
test("arrows and emoji are not spoken", () => {
    assert.equal(speakable("✅ Done 🎉\nOpen Settings → Voice → Speed.\n© 2026"), "Done\nOpen Settings, Voice, Speed.\n© 2026");
});
test("Windows paths say their file name", () => {
    assert.equal(speakable("Edit `C:\\Users\\me\\a b\\..` no, edit C:\\work\\src\\worker.ts first.", defaultRules, false).endsWith("edit worker.ts first."), true);
    assert.equal(speakable("Saved /workspace/app/out.png now.", { ...defaultRules, paths: "skip" }, false), "Saved now.");
});
test("markdown links keep their words", () => {
    assert.equal(speakable("Open [the docs](https://example.com/docs) now."), "Open the docs now.");
});
test("links can be read in full, untouched by the path rule", () => {
    const url = "https://github.com/stablyai/orca/blob/main/src/x.ts";
    assert.equal(speakable(`At ${url}`, { ...defaultRules, links: "read" }, false), `At ${url}`);
});
test("paths say their file name", () => {
    assert.equal(speakable("Edit /workspace/Orca/src/worker.ts first.", defaultRules, false), "Edit worker.ts first.");
    assert.equal(speakable("See `src/sources/chat.ts`.", defaultRules, false), "See chat.ts.");
});
test("hashes and UUIDs are mentioned, ordinary words are not", () => {
    assert.equal(speakable("Commit 7e0b47b37dd029940197d116f090a67b07642579 fixed session e4844344-0d46-4fdc-a6a0-8b980302ff21.", { ...defaultRules, ids: "mention" }, false), "Commit an ID fixed session an ID.");
    assert.equal(speakable("A decade of feedback.", defaultRules, false), "A decade of feedback.");
    assert.equal(speakable("It is in (1a58dce) and 2026-12-14 12345678."), "It is in and 2026-12-14 12345678.");
});
test("long inline code is a snippet, short inline code is a word", () => {
    assert.equal(speakable("Use `npm test` here.", defaultRules, false), "Use npm test here.");
    assert.match(speakable("Run `codewhale exec --auto --provider cheaperinference --model x \"task\"` now."), /a code snippet \(see the chat\)/);
});
test("tables can be mentioned", () => {
    const md = "| a | b |\n| - | - |\n| 1 | 2 |\n";
    assert.match(speakable(md, { ...defaultRules, tables: "mention" }), /There's a table here/);
});
