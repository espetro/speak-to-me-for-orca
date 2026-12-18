import assert from "node:assert/strict";
import { test } from "node:test";
import { fit } from "../src/fit.ts";
import { invocation, openChat, value } from "../src/openchat.ts";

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
  for (const bad of ["--focus", "--json", "--bot", "-x", "a b&c"]) {
    assert.throws(() => value(bad), /unexpected characters/);
    await assert.rejects(openChat("chat:s1", bad), /unexpected characters/);
    await assert.rejects(openChat(`chat:${bad}`, "Nora"), /unexpected characters/);
  }
  assert.equal(value("총괄담당자"), "총괄담당자");
});

test("Orca's key names become what the helper outside Orca watches", async () => {
  const { parseKey, encode } = await import("../src/globalkeys.ts");
  assert.equal(encode(parseKey("DoubleTap+Ctrl")), "t:17");
  assert.equal(encode(parseKey("Ctrl+M")), "k:1:77");
  assert.equal(encode(parseKey("Ctrl+Alt+R")), "k:3:82");
  assert.equal(encode(parseKey("Alt+F4")), "k:2:115");
  assert.equal(encode(parseKey("Ctrl+Comma")), "k:1:188");
  for (const none of ["", "M", "DoubleTap+Q", "Hyper+M", "Ctrl+Nope"]) assert.equal(encode(parseKey(none)), "");
});
