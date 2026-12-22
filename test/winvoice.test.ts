import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";

// A stand-in for PowerShell, so stopping a Windows voice is tried on any system: it marks that it ran,
// then takes its time, like a slow voice.
const posix = { skip: process.platform === "win32" && "the stand-in is a shell script; the real PowerShell is tried below" };
const fake = mkdtempSync(join(tmpdir(), "speak-to-me-fakeps-"));
const scratch = mkdtempSync(join(tmpdir(), "speak-to-me-winscratch-"));
const mark = join(fake, "ran");
if (process.platform !== "win32") {
  writeFileSync(join(fake, "powershell.exe"), `#!/bin/sh\ntouch "${mark}"\nexec sleep 5\n`);
  chmodSync(join(fake, "powershell.exe"), 0o755);
}
const prosody = { voice: "win:Microsoft David Desktop", rate: "+0%", pitch: "+0Hz", volume: "+0%" };

/** Runs `work` with the stand-in first on PATH and the temp folder empty. */
async function withFake(work: () => Promise<void>) {
  const before = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP };
  process.env.PATH = `${fake}${delimiter}${process.env.PATH ?? ""}`;
  process.env.TMPDIR = process.env.TMP = process.env.TEMP = scratch;
  try {
    await work();
  } finally {
    for (const [key, value] of Object.entries(before)) value === undefined ? delete process.env[key] : (process.env[key] = value);
  }
}
const waitFor = async (ok: () => boolean) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
};

test("a Windows voice already stopped starts no PowerShell", posix, () =>
  withFake(async () => {
    const { windowsSynthesize } = await import("../src/winvoice.ts");
    const { offlineSynthesize } = await import("../src/engines.ts");
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(windowsSynthesize("Hello.", prosody, controller.signal));
    await assert.rejects(offlineSynthesize("Hello.", prosody, controller.signal));
    assert.equal(existsSync(mark), false, "PowerShell was not started");
    await waitFor(() => readdirSync(scratch).length === 0);
    assert.deepEqual(readdirSync(scratch), [], "no temp file is left");
  }));

test("stopping a Windows voice ends its PowerShell and still removes the temp files", posix, () =>
  withFake(async () => {
    const { offlineSynthesize } = await import("../src/engines.ts");
    const controller = new AbortController();
    const started = Date.now();
    const made = offlineSynthesize("Hello.", prosody, controller.signal);
    made.catch(() => {});
    await waitFor(() => existsSync(mark));
    assert.ok(existsSync(mark), "PowerShell was started");
    controller.abort();
    await assert.rejects(made);
    assert.ok(Date.now() - started < 3_000, "it did not run to its end");
    await waitFor(() => readdirSync(scratch).length === 0);
    assert.deepEqual(readdirSync(scratch), [], "no temp file is left");
  }));

test("on Windows, a voice already stopped is not spoken", { skip: process.platform !== "win32" }, async () => {
  const { windowsSynthesize } = await import("../src/winvoice.ts");
  const controller = new AbortController();
  controller.abort();
  const started = Date.now();
  await assert.rejects(windowsSynthesize("Hello.", prosody, controller.signal));
  assert.ok(Date.now() - started < 1_000, "PowerShell, slow to start, was not started");
});
