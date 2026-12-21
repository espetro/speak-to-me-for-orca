import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { botFolder, bots } from "../src/bots.ts";
import { label } from "../src/keys.ts";
import { setShortcut, shortcuts } from "../src/shortcuts.ts";
const folder = () => mkdtempSync(join(tmpdir(), "speak-to-me-test-"));
const here = process.platform;
const desktop = { skip: here !== "win32" && here !== "darwin" && "the free keys are known for Windows and Mac only" };
test("a shortcut picked in the panel is saved beside what is already in Orca's file", desktop, () => {
    const file = join(folder(), "orca", "keybindings.json");
    assert.equal(shortcuts(file).current.skip, "DoubleTap+Ctrl");
    assert.equal(setShortcut("skip", "Ctrl+G", file).current.skip, "Ctrl+G");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(saved.platforms[here], { "plugin:impinethanku.speak-to-me/speakToMe.skip": ["Ctrl+G"] });
    saved.keybindings = { "tab.rename": ["Ctrl+Q"] };
    saved.platforms.linux = { "app.quit": ["Mod+Q"] };
    writeFileSync(file, JSON.stringify(saved));
    // A key the person gave to something else is no longer offered, nor accepted.
    assert.ok(!shortcuts(file).groups.some((g) => g.keys.includes("Ctrl+Q")));
    assert.throws(() => setShortcut("skip", "Ctrl+Q", file), /already used/);
    assert.throws(() => setShortcut("skip", "Ctrl+M", file), /already used/);
    assert.throws(() => setShortcut("skip", "Ctrl+C", file), /already used/);
    assert.equal(setShortcut("skip", "", file).current.skip, "");
    const after = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual([after.keybindings, after.platforms.linux], [saved.keybindings, saved.platforms.linux]);
});
test("a default key given to something else, or a second key of a sibling, is not accepted", desktop, () => {
    const file = join(folder(), "keybindings.json");
    const own = "plugin:impinethanku.speak-to-me/speakToMe.";
    writeFileSync(file, JSON.stringify({ keybindings: { "tab.rename": ["Ctrl+M"], [`${own}toggleAutoRead`]: ["Ctrl+Q"], [`${own}skip`]: ["Ctrl+G", "Ctrl+J"] } }));
    assert.ok(!shortcuts(file).defaults.includes("Ctrl+M"));
    assert.throws(() => setShortcut("toggleAutoRead", "Ctrl+M", file), /already used/);
    assert.throws(() => setShortcut("toggleAutoRead", "Ctrl+J", file), /already used/);
});
test("a shortcut file that cannot be read is left alone", desktop, () => {
    const file = join(folder(), "keybindings.json");
    writeFileSync(file, "{ broken");
    assert.equal(shortcuts(file).current.toggleAutoRead, "Ctrl+M");
    assert.throws(() => setShortcut("skip", "Ctrl+G", file), /nothing was changed/);
    assert.equal(readFileSync(file, "utf8"), "{ broken");
    assert.ok(!existsSync(`${file}.speak-to-me.tmp`));
});
test("keys read the way people say them", () => {
    assert.deepEqual(["DoubleTap+Ctrl", "Ctrl+Comma", "Ctrl+Alt+R", ""].map((key) => label(key)), ["Ctrl twice", "Ctrl+,", "Ctrl+Alt+R", "None"]);
    assert.deepEqual(["DoubleTap+Ctrl", "Ctrl+Alt+R", "Cmd+Slash"].map((key) => label(key, "darwin")), ["Control twice", "Control+Option+R", "Command+/"]);
});
test("a bot is known by its folder, also from a folder inside it", () => {
    const root = folder();
    mkdirSync(join(root, "it", "notes"), { recursive: true });
    mkdirSync(join(root, "empty"));
    writeFileSync(join(root, "it", "bot.json"), JSON.stringify({ name: "IT" }));
    assert.deepEqual(bots(root), [{ folder: "it", name: "IT" }]);
    assert.equal(botFolder(join(root, "it"), root), "it");
    assert.equal(botFolder(join(root, "it", "notes"), root), "it");
    assert.equal(botFolder(`${root}-other`, root), undefined);
    assert.equal(botFolder(undefined, root), undefined);
});
