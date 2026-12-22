# Speak to Me for Orca

[한국어](README.ko.md)

<p align="center"><a href="https://github.com/impinethanku/speak-to-me-for-orca/releases"><img src="docs/badges/release.svg" alt="release" height="28"></a> <a href="LICENSE"><img src="docs/badges/license.svg" alt="license" height="28"></a> <a href="https://orca.dev/download"><img src="docs/badges/orca.svg" alt="Orca version" height="28"></a> <a href="#install"><img src="docs/badges/platforms.svg" alt="platforms" height="28"></a></p>

**TL;DR:** Speak to Me reads new Orca replies aloud from up to 40 recently active chats, even with the sidebar closed. Works on Windows, Mac and Linux, and you can give each bot its own voice.

<img src="docs/cover.png" alt="Speak to Me: a large play button next to a reply being read aloud, with the current word marked">

https://github.com/user-attachments/assets/853a3833-e805-4354-b223-b188cc09b556

Ever walked away from your desk and wondered whether your agent was done yet?

I wanted to keep working away from my desk while still hearing what my agents were saying through my headphones. Speak to Me reads their replies aloud as they come in, from up to 40 recently active Orca chats, even with the sidebar closed.

Korean replies are read in Korean. Menus and settings are in English.

It runs on Windows, Mac and Linux. Microsoft's online voices work on all three platforms. The text read aloud is sent to Microsoft. Every platform also has voices that work offline: Windows' own, the ones built into macOS, `espeak-ng`/`flite` on Linux, `pocket-tts` or `sherpa-onnx` models if you install them, or any command you point `SPEAK_TO_ME_TTS_CMD` at.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-demo-dark.gif">
  <img src="docs/stm-demo-light.gif" alt="A new reply arrives and is read aloud with each word marked. Then it goes back a sentence and plays an older reply.">
</picture>

## What you'll hear

- **Notes while it works.** Short ones like "Checking the logs now" are read as the agent writes them, then the answer when it's done.
- **Whose reply it is.** If a reply comes from a chat you're not looking at, you hear the bot's name first, or the chat title if the chat has no bot: "From Research."
- **Only what's new.** If you write back while it's talking, it stops. If the agent continues working after a message, Speak to Me waits until the reply is finished.
- **The first reply too.** A brand-new chat is read from its very first answer, even a quick one.
- **One at a time.** Replies from other chats wait their turn.
- **Never twice.** A reply you have already heard, or one you have moved past by sending another message, will not play automatically again. While you play one in the panel, the rest wait.
- **Not the noise.** Links, commit hashes, IDs, arrows and emoji are left out, and so is a line that only holds links or files. You can turn links and IDs back on. A link's words are still read when they say something; only its address, a file name or words like "open" and "view" are left out. A line that only links to a page on your own computer or home network is skipped too. Code gets a short mention and a path is cut to its file name. Messages between bots and Orca's "Look around" suggestions aren't read.

## Know who's talking

Give a bot its own voice and you can tell whose reply it is without looking.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-bots-dark.png">
  <img src="docs/stm-bots-light.png" alt="Voices for bots with two parts explained: a bot's own voice and add a bot">
</picture>

- Choose any available voice for a bot to hear a preview. Remove the assignment with × to use your usual voice. Add bots from the list of Orca bots; chats without a bot use the usual voice.
- Speed, pitch and volume are shared by every voice. Offline voices ignore pitch.
- The voice switch at the bottom of the panel changes that bot's voice while its reply plays.
- If a bot's voice stops working, its replies are read in your usual voice. An offline voice is never swapped for an online one.
- This part shows up once you have a bot in Orca.

## Shortcuts

| Press | What it does |
| --- | --- |
| `Ctrl+M` | Turns reading on or off, and says which. Turning it off also stops what's playing. |
| `Ctrl` twice | Skips to the next waiting reply |
| `Ctrl+Alt+R` | Stops what's playing. If nothing is, reads the latest reply again. |

On a Mac, the last one is `Control+Option+R`. The others are the same. If `Control+M` does nothing while you type in another language, switch to English input first.

On Windows, these also work while another app is in front, and the key still reaches that app. To keep them inside Orca, turn off **Also outside Orca** in the panel's Shortcuts.

With the panel in front, `Space` plays or pauses, `←` `→` move a sentence, and `Esc` stops.

### Status bar

**Speak to Me** in Orca's status bar shows the reading status. Click it to turn reading on or off.

| Status bar | What it means |
| --- | --- |
| ▶ **Speak to Me** | Reading new replies |
| ❚❚ **Speak to Me** | Turned off |
| ⓘ **Speak to Me** | Open the panel once to start |
| ⚠ **Speak to Me** | The voice service failed, even after another try. Press `Ctrl+Alt+R` to hear the reply. |

While a reply is being read, two more items appear to the left of **Speak to Me**: a red ■ that stops this reply and goes on to the next one, and the bot and chat it comes from. Click the name to open that chat. The panel's Reading section sets how many characters of each name to show.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-status-dark.png">
  <img src="docs/stm-status-light.png" alt="Orca's status bar while a reply is read, with three numbered parts: stop, the bot and chat being read, and Speak to Me">
</picture>

## The panel

You don't need it open. It's there when you want to hear something again.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-panel-dark.png">
  <img src="docs/stm-panel-light.png" alt="The panel with six numbered parts: reading on or off, settings, a reply, now reading, playback buttons, and voice">
</picture>

- It follows the chat you're looking at. Long replies have **Show all**.

## Install

You need Orca 1.4.248 or newer. Tested on Windows 11, macOS 15 and Ubuntu 26.04.

1. **Windows and Linux:** install FFmpeg, then restart Orca. Speak to Me plays sound through its `ffplay` program. A Mac needs nothing extra.

   On Windows, run this in PowerShell:

   ```sh
   winget install Gyan.FFmpeg
   ```

   On Ubuntu, run this in Terminal:

   ```sh
   sudo apt install ffmpeg
   ```

2. In Orca, open Settings → Plugins and search for "Speak to Me". If it's not there, add the community marketplace first using `https://github.com/stablyai/orca-community-plugins.git` and ref `main`, then search again. Or open a terminal (turn on Orca's CLI in Settings → General if needed) and run:

   ```sh
   orca plugin install impinethanku/speak-to-me-for-orca
   ```

   On Linux, type `orca-ide` instead of `orca`. There, `orca` is the GNOME screen reader.
3. Approve the access request. Speak to Me needs Full access to read Orca's chat files and play sound.
4. **Open the panel once.** It's **Speak to Me** in the right sidebar. Reading starts after that, because your voice and settings are saved then. You can close it again.

Using the original Whalesong? Turn it off, or you'll hear every reply twice.

## Settings

Click the gear in the panel.

### Voice

You can save up to 10 favorite voices and reorder them by dragging.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-voice-dark.png">
  <img src="docs/stm-voice-light.png" alt="Voice settings with five parts explained: voice, online or offline, favorites, speed, and pitch and volume">
</picture>

| | Online voices | Offline voices |
| --- | --- | --- |
| Works on | Windows, Mac and Linux | Windows, Mac and Linux |
| Sound | Natural, in many languages | More robotic, except pocket-tts |
| Word highlight | Yes | No |
| Pitch | Adjustable | Fixed |
| Internet | Needed | Not needed |
| Where the text goes | To Microsoft's speech service | Stays on your computer |

Offline voices are marked **On this computer (offline)** in the voice list. On a Mac these are the voices built into `say`; on Windows, the installed SAPI voices; on Linux, `espeak-ng` (or `espeak`) and `flite` when installed. With [`pocket-tts`](https://github.com/kyutai-labs/pocket-tts) on your PATH its neural voices (English, French, German, Italian, Spanish, Portuguese) join the list, `sherpa-onnx` VITS/Piper models placed in `~/.config/speak-to-me/sherpa/<name>/` (or `$SPEAK_TO_ME_SHERPA_MODELS`) appear as `sherpa:<name>` voices, and any other command that writes WAV — piper, a wrapper script — can be plugged in with `SPEAK_TO_ME_TTS_CMD` (or `TTS_CMD`), e.g. `SPEAK_TO_ME_TTS_CMD='piper --model voice.onnx --output_file {out}'`. The command gets the text on stdin; `{out}`, `{voice}`, `{rate}` and `{text}` placeholders are filled in, and without `{out}` the WAV is read from its stdout.

If your usual voice is offline but a bot has an online one, that bot's replies go to Microsoft.

**Several sessions at once.** When replies wait in line, the status bar adds their count to the chat being read (`charly · fix-logging +2`) and its tooltip names the next ones; the panel's replies view shows an "Up next" line. Four more switches sit under **Advanced** in Reading settings; each is off unless turned on there. **Questions first** reads a question an agent is waiting on ahead of older answers, since the session is parked until you answer. **Say how long it waited** adds the wait to a reply that waited over a minute and a half ("From charly, three minutes ago"). **Questions higher, notes faster** reads questions a touch higher and notes a touch faster than answers, so you can tell them apart without looking. **Log voice timings** writes one timing line per reply to the plugin log — how long the first audio took, how long synthesis took per piece, and the total — enough to compare voices or TTS servers; the log itself is Orca's own.

**Server voices.** In the voice settings you can point Speak to Me at any OpenAI-compatible TTS server — a local one like [audio.cpp](https://github.com/0xShug0/audio.cpp) or openedai-speech, or a hosted one like OpenAI's own API. Set the address, an optional API key, and a voice or model; the voice joins the list as `api:<voice>` under **Your TTS server**, and the Test button plays a sentence so you can check the setup in one click. The speed setting is sent as OpenAI `speed` (0.25–4). Text read in a server voice goes to that server only. A server voice never falls back to Microsoft. If a bot's online voice fails and your usual voice is on your server, your server reads that reply.

### What gets read

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-reading-dark.png">
  <img src="docs/stm-reading-light.png" alt="Reading settings with each one explained: notes or answers, word highlight, bot name and chat title in the status bar, code, one-line commands, links, file paths, IDs, and tables">
</picture>

### What stays quiet, and shortcuts

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-quiet-dark.png">
  <img src="docs/stm-quiet-light.png" alt="Settings with each one explained: bots, replies with, lines with, shortcuts, also outside Orca, and reset">
</picture>

- **Replies with** keeps the whole reply quiet. **Lines with** leaves out just that line and reads the rest.
- You can still play a quiet reply yourself from the panel.
- A new shortcut works after you restart Orca. To use it right away, open Orca's Settings → Shortcuts and choose **Reload from disk** in the menu beside **Edit file in Orca**.

The panel follows Orca's light or dark theme.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/stm-themes-dark.png">
  <img src="docs/stm-themes-light.png" alt="The panel in the light theme and the dark theme, side by side">
</picture>

## Privacy

- Speak to Me reads your chats on your computer and never changes them. It doesn't keep a history of your replies. When playback or offline voice synthesis needs temporary audio or text files, Speak to Me deletes those files afterward.
- **Online voices** send the text being read to the speech service behind Edge's Read Aloud. You don't need an account to use online voices.
- **Offline voices** come with the system or the engines above, and nothing leaves your computer.

<details>
<summary><b>What it reads and saves</b></summary>

- It reads Orca's chat database (in `%APPDATA%\orca` on Windows), Orca's window layout to know which chat is on screen, `bot.json` in a bot's folder for its name, and Claude Code and Codex transcript files for terminal sessions.
- It saves your settings in the panel, two small files in your temp folder (`speak-to-me-prefs.json` and `speak-to-me-muted.json`), and the shortcuts you change in Orca's own `~/.orca/keybindings.json`.
- Full access means it runs as a normal program under your account. It uses that to read the files above, reach the speech service, and play sound (`ffplay` on Windows and Linux, `afplay` on a Mac, and PowerShell for offline voices).

</details>

## If you don't hear anything

- Look at the label in the status bar and the table above.
- On Windows or Linux, run `ffplay -version` in a terminal. If it isn't found, install FFmpeg and restart Orca — on Linux the system players (`paplay`, `aplay`, `pw-play`) are used for offline voices until then.
- `orca plugin logs impinethanku.speak-to-me` shows what it's doing.

To turn the plugin off completely, run `orca plugin disable impinethanku.speak-to-me`.

## Feedback

If you find a bug or have a suggestion, please leave an [issue](https://github.com/impinethanku/speak-to-me-for-orca/issues).

## Credits

Speak to Me is built on [Whalesong](https://github.com/adamski93/whalesong-for-orca) by Adam Sadler, which puts a play button on every reply in a sidebar panel. Speak to Me adds reading new replies from up to 40 chats in the background, voices for bots, shortcuts, the status bar switch and offline voices. Its speech client and player come from [Read Aloud for Orca](https://github.com/shu-vro/orca-read-aloud). Both are MIT licensed; the notices are in [LICENSE](LICENSE). Development notes are in [CONTRIBUTING.md](CONTRIBUTING.md).
