/**
 * The plugin's shortcuts while another window is in front (Windows only). Orca passes a plugin its
 * shortcuts only while Orca has focus, so a hidden PowerShell watches the keyboard with a low-level
 * hook and prints a line when one of the same keys is pressed: the ones set in the panel, double taps
 * included. It never holds a key back, so the program in front still gets every key; while Orca is in
 * front it does nothing, since Orca handles its own keys. It quits by itself once Orca's worker is gone.
 */
import { spawn, type ChildProcess } from "node:child_process";

/** One key as the helper matches it: a double tap of a modifier, or modifiers held with a key. */
export type Watched = { tap: number } | { mods: number; vk: number };

// The helper's modifier flags.
const CTRL = 1;
const ALT = 2;
const SHIFT = 4;
const WIN = 8;
const MODS: Record<string, number> = { Ctrl: CTRL, Alt: ALT, Shift: SHIFT, Cmd: WIN, Meta: WIN };
/** Generic virtual-key codes of the modifiers, for double taps. */
const TAP: Record<string, number> = { Ctrl: 0x11, Alt: 0x12, Shift: 0x10 };
const NAMED: Record<string, number> = {
  Space: 0x20, Comma: 0xbc, Period: 0xbe, Slash: 0xbf, Semicolon: 0xba, Quote: 0xde, Backslash: 0xdc,
  Backquote: 0xc0, BracketLeft: 0xdb, BracketRight: 0xdd, Minus: 0xbd, Equal: 0xbb,
};

/** "Ctrl+M", "Ctrl+Alt+R", "DoubleTap+Ctrl", "Alt+F4" -> what the helper watches; undefined for none or unknown. */
export function parseKey(key: string): Watched | undefined {
  if (!key) return undefined;
  const parts = key.split("+");
  if (parts[0] === "DoubleTap") return parts.length === 2 && TAP[parts[1]] ? { tap: TAP[parts[1]] } : undefined;
  const last = parts.pop() ?? "";
  let mods = 0;
  for (const part of parts) {
    if (!MODS[part]) return undefined;
    mods |= MODS[part];
  }
  const vk = /^[A-Z0-9]$/.test(last) ? last.charCodeAt(0) : /^F([1-9]|1[0-2])$/.test(last) ? 0x6f + Number(last.slice(1)) : NAMED[last];
  return vk && mods ? { mods, vk } : undefined;
}

/** The helper's argument for each key: "t:<vk>" for a double tap, "k:<mods>:<vk>" for a chord, "" for none. */
export const encode = (w: Watched | undefined) => (!w ? "" : "tap" in w ? `t:${w.tap}` : `k:${w.mods}:${w.vk}`);

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
public static class SpeakToMeKeys {
  delegate IntPtr HookProc(int code, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr mod, uint thread);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hWnd, uint min, uint max);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr GetModuleHandle(string name);
  [StructLayout(LayoutKind.Sequential)] public struct MSG { public IntPtr hwnd; public uint message; public IntPtr wParam; public IntPtr lParam; public uint time; public int x; public int y; }
  [StructLayout(LayoutKind.Sequential)] struct KBD { public uint vk; public uint scan; public uint flags; public uint time; public IntPtr extra; }
  static HookProc proc = Hook;
  static string[] keys;
  static uint lastPid; static bool lastOrca;
  // Double taps: the modifier pressed alone, released, and pressed again within 300 ms, nothing else between.
  static int downMod, armedMod; static uint armedAt; static bool other;
  static int Generic(uint vk) {
    if (vk == 0xA2 || vk == 0xA3 || vk == 0x11) return 0x11;
    if (vk == 0xA4 || vk == 0xA5 || vk == 0x12) return 0x12;
    if (vk == 0xA0 || vk == 0xA1 || vk == 0x10) return 0x10;
    if (vk == 0x5B || vk == 0x5C) return 0x5B;
    return 0;
  }
  static bool Held(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }
  static int ModsNow() { return (Held(0x11) ? 1 : 0) | (Held(0x12) ? 2 : 0) | (Held(0x10) ? 4 : 0) | (Held(0x5B) || Held(0x5C) ? 8 : 0); }
  static bool OrcaInFront() {
    uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    if (pid != lastPid) { lastPid = pid; try { lastOrca = Process.GetProcessById((int)pid).ProcessName.Equals("Orca", StringComparison.OrdinalIgnoreCase); } catch { lastOrca = false; } }
    return lastOrca;
  }
  static void Fire(string what) {
    for (int i = 0; i < keys.Length; i++) if (keys[i] == what) { Console.Out.WriteLine("key " + (i + 1)); Console.Out.Flush(); }
  }
  static IntPtr Hook(int code, IntPtr wParam, IntPtr lParam) {
    try {
      if (code >= 0) {
        KBD k = (KBD)Marshal.PtrToStructure(lParam, typeof(KBD));
        int msg = wParam.ToInt32();
        bool down = msg == 0x100 || msg == 0x104, up = msg == 0x101 || msg == 0x105;
        int mod = Generic(k.vk);
        // AltGr sends a fake Ctrl, and injected keys are not the person's.
        bool ignore = (k.flags & 0x10) != 0 || k.scan == 0x21D;
        if (!ignore) {
          if (mod != 0) {
            if (down && downMod != mod) {
              if (armedMod == mod && !other && unchecked(k.time - armedAt) <= 300) { armedMod = 0; if (!OrcaInFront()) Fire("t:" + mod); }
              else if (downMod == 0) { downMod = mod; other = false; if (armedMod != mod) armedMod = 0; }
              else { other = true; armedMod = 0; }
            } else if (up && downMod == mod) {
              if (!other) { armedMod = mod; armedAt = k.time; } else armedMod = 0;
              downMod = 0;
            }
          } else if (down) {
            other = true; armedMod = 0;
            int mods = ModsNow();
            if (mods != 0 && !OrcaInFront()) Fire("k:" + mods + ":" + k.vk);
          }
        }
      }
    } catch { }
    return CallNextHookEx(IntPtr.Zero, code, wParam, lParam);
  }
  public static void Run(int parent, string[] wanted) {
    keys = wanted;
    // Quits when the worker that started it is gone, so no helper is left behind.
    new Thread(() => { try { Process.GetProcessById(parent).WaitForExit(); } catch { } Environment.Exit(0); }) { IsBackground = true }.Start();
    if (SetWindowsHookEx(13, proc, GetModuleHandle(null), 0) == IntPtr.Zero) { Console.Out.WriteLine("failed"); Console.Out.Flush(); return; }
    Console.Out.WriteLine("ready"); Console.Out.Flush();
    MSG m;
    while (GetMessage(out m, IntPtr.Zero, 0, 0) > 0) { }
  }
}
'@
[SpeakToMeKeys]::Run([int]$env:STM_PARENT, ($env:STM_KEYS -split ',', -1))
`;

let helper: ChildProcess | undefined;
let running = "";

/**
 * Keeps one helper watching `keys` (command name -> Orca key string); calls `pressed` with the command.
 * Off Windows, or with nothing to watch, no helper runs. `log` gets a line if the helper cannot start.
 */
export function watchAnywhere(keys: Record<string, string>, pressed: (command: string) => void, log: (line: string) => void) {
  if (process.platform !== "win32") return;
  const commands = Object.keys(keys);
  const wanted = commands.map((c) => encode(parseKey(keys[c]))).join(",");
  if (wanted === running && helper) return;
  stopAnywhere();
  running = wanted;
  if (!wanted.replace(/,/g, "")) return;
  const encoded = Buffer.from(SCRIPT, "utf16le").toString("base64");
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-EncodedCommand", encoded], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, STM_PARENT: String(process.pid), STM_KEYS: wanted },
  });
  helper = child;
  let rest = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    // A helper being replaced can still see a key before it exits; only the current one acts.
    if (helper !== child) return;
    const lines = (rest + chunk).split(/\r?\n/);
    rest = lines.pop() ?? "";
    for (const line of lines) {
      const [word, n] = line.trim().split(" ");
      if (word === "key" && commands[Number(n) - 1]) pressed(commands[Number(n) - 1]);
      else if (word === "failed") log("Speak to Me: Windows did not let the shortcuts work outside Orca");
    }
  });
  let errors = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => void (errors = (errors + chunk).slice(-500)));
  child.on("error", (error) => {
    if (helper !== child) return;
    helper = undefined;
    running = "";
    log(`Speak to Me: the helper for shortcuts outside Orca could not start: ${error.message}`);
  });
  child.on("exit", (code) => {
    if (helper !== child) return;
    helper = undefined;
    running = "";
    if (code) log(`Speak to Me: the helper for shortcuts outside Orca stopped (${code}): ${errors.trim()}`);
  });
}

export function stopAnywhere() {
  helper?.kill();
  helper = undefined;
  running = "";
}
