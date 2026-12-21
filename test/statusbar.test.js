import assert from "node:assert/strict";
import { test } from "node:test";
import { fit } from "../src/fit.ts";
import { invocation, openChat, value, workspace } from "../src/openchat.ts";
test("status bar text is cut to Orca's limit without splitting a character", () => {
    const emoji = "😀".repeat(64);
    const cut = fit(emoji, 64);
    assert.equal(cut.length, 64);
    assert.equal(cut, "😀".repeat(32));
    assert.equal(fit("총괄 · Home", 64), "총괄 · Home");
    assert.equal(fit("a😀", 2), "a");
});
test("the CLI gets only plain ids and names, and runs without a shell where it can", () => {
    assert.deepEqual(invocation("/opt/orca", ["bot", "chats", "open", "s1", "--bot", "총괄담당자"], "linux"), {
        file: "/opt/orca", args: ["bot", "chats", "open", "s1", "--bot", "총괄담당자"], shell: false,
    });
    assert.equal(invocation("C:\\Orca\\resources\\bin\\orca.exe", ["agent", "show"], "win32").shell, false);
    const cmd = invocation("C:\\Program Files\\Orca\\orca.cmd", ["bot", "--bot", "My Bot"], "win32");
    assert.deepEqual(cmd, { file: '"C:\\Program Files\\Orca\\orca.cmd" bot --bot "My Bot"', args: [], shell: true });
    for (const bad of ["a&b", "x|y", "$(id)", "a\"b", "-rf", "--help", "--bot=x", "a`b", "%PATH%"]) {
        assert.throws(() => invocation("orca", ["bot", bad], "win32"), /unexpected characters/);
    }
    assert.throws(() => invocation('C:\\a"&calc.cmd', ["bot"], "win32"), /characters the shell/);
});
test("a chat id or bot name that looks like an option is refused before anything runs", async () => {
    for (const bad of ["--focus", "--json", "--bot", "-x", "a\nb"]) {
        assert.throws(() => value(bad), /unexpected characters/);
        await assert.rejects(openChat("chat:s1", bad), /unexpected characters/);
        await assert.rejects(openChat(`chat:${bad}`, "Nora"), /unexpected characters/);
    }
    assert.equal(value("총괄담당자"), "총괄담당자");
    // Without a shell any name Orca printed gets through, as it is.
    assert.equal(value("Research (Docs)"), "Research (Docs)");
    assert.deepEqual(invocation("/opt/orca", ["bot", "chats", "open", "s1", "--bot", "Research (Docs)"], "darwin").args[5], "Research (Docs)");
    assert.equal(invocation("C:\\Orca\\orca.exe", ["--bot", "R&D (x)"], "win32").shell, false);
});
test("Orca's key names become what the helper outside Orca watches", async () => {
    const { parseKey, encode } = await import("../src/globalkeys.ts");
    assert.equal(encode(parseKey("DoubleTap+Ctrl")), "t:17");
    assert.equal(encode(parseKey("Ctrl+M")), "k:1:77");
    assert.equal(encode(parseKey("Ctrl+Alt+R")), "k:3:82");
    assert.equal(encode(parseKey("Alt+F4")), "k:2:115");
    assert.equal(encode(parseKey("Ctrl+Comma")), "k:1:188");
    for (const none of ["", "M", "DoubleTap+Q", "Hyper+M", "Ctrl+Nope"])
        assert.equal(encode(parseKey(none)), "");
});
test("a workspace id with a path gets through, and through cmd.exe only without shell characters", () => {
    assert.equal(workspace("27ad5485::/Users/me/R&D"), "27ad5485::/Users/me/R&D");
    assert.equal(workspace("a1::C:\\Users\\me\\work"), "a1::C:\\Users\\me\\work");
    assert.throws(() => workspace("-x::/a"));
    for (const bad of ["a::/b & calc", "a::/b|c", "a::$(id)", "a::`id`", "a::/b;rm", "a::%PATH%"])
        assert.throws(() => invocation("C:\\Orca\\orca.cmd", ["worktree", "activate", "--worktree", `id:${bad}`], "win32"));
    assert.deepEqual(invocation("/opt/orca", ["worktree", "activate", "--worktree", "id:27ad::/Users/me"], "darwin").args, ["worktree", "activate", "--worktree", "id:27ad::/Users/me"]);
    const cmd = invocation("C:\\Orca\\orca.cmd", ["worktree", "activate", "--worktree", "id:a1::C:\\my work"], "win32");
    assert.equal(cmd.file, '"C:\\Orca\\orca.cmd" worktree activate --worktree "id:a1::C:\\my work"');
});
test("through cmd.exe a path is allowed only after --worktree", () => {
    assert.throws(() => invocation("C:\\Orca\\orca.cmd", ["bot", "chats", "open", "id:a::/b"], "win32"));
    assert.doesNotThrow(() => invocation("/opt/orca", ["worktree", "activate", "--worktree", "id:a::/b"], "linux"));
});
test("an option is never the value of the option before it", () => {
    assert.throws(() => invocation("C:\\Orca\\orca.exe", ["--bot", "--json"], "win32"), /unexpected characters/);
    assert.throws(() => invocation("/opt/orca", ["terminal", "switch", "--terminal", "--focus"], "linux"), /unexpected characters/);
    assert.doesNotThrow(() => invocation("/opt/orca", ["bot", "chats", "open", "s1", "--bot", "Nora", "--focus", "--json"], "linux"));
});
