# Changelog

## Unreleased

- Attention and observability: the status bar shows how many replies are waiting (`+2`) with the next ones in its tooltip, and the panel names what is up next. A new **Advanced** section in the Reading settings holds four switches, all off unless turned on there: **Questions first** (questions an agent is parked on jump ahead of waiting answers), **Say how long it waited** (a reply that waited over ninety seconds introduces itself with its age, "From charly, three minutes ago"), **Questions higher, notes faster** (so the delivery says what kind of thing is read), and **Log voice timings** (one line per reply in the plugin log: first audio, synthesis per piece, total, for comparing voices and servers).
- **Server voices**: point Speak to Me at any OpenAI-compatible TTS server — [audio.cpp](https://github.com/0xShug0/audio.cpp), openedai-speech, LocalAI, a piper wrapper, OpenAI itself — in the voice settings (address, API key, model, voice). The voice appears as `api:<voice>` under "Your TTS server", and the Test button plays a sentence straight from the panel. Rate is passed as OpenAI `speed`; text is sent to that server and nowhere else.
- Offline voices on every platform: macOS `say` (always installed), `espeak-ng`/`espeak` and `flite` when on PATH, `pocket-tts` and `sherpa-onnx` models when present, a custom engine via `SPEAK_TO_ME_TTS_CMD`/`TTS_CMD`, alongside the existing Windows SAPI voices. They appear in the same voice list under "On this computer (offline)" and never send text anywhere.
- Questions an agent asks are now read aloud once even after its reply was. Mid-turn notes are still read by default; pick "Answers only" to leave them out.
- A **Language** setting for online voices (detect from the voice, or pick a locale); it fixes `xml:lang`, which was always `en-US`.
- Playback is a module (`src/player.ts`) behind one interface: pipe player on Windows/Linux, file player on macOS, fixtures for tests.
- The settings file in the temp folder holds the server voice's API key: on Linux and macOS it is now readable by its owner only, also when an older copy was readable by all, and a file or link someone else put in its place is neither read nor written.
- Fixes: `node:sqlite` is probed before use and locked reads are retried; bot names refresh after a minute instead of caching forever; `settled`/`introduced`/`notesQueued` are capped; mute words match on word boundaries and ignore entries under three letters; offline engine calls have timeouts.

## 1.4.0

- While a reply is read, the status bar shows a red ■ that stops it and goes on to the next one, and the bot and chat it comes from. Click the name to open that chat. The panel's Reading section sets how many letters of each to show.

  ![The stop button, the bot and chat being read, and Speak to Me in the status bar](https://raw.githubusercontent.com/impinethanku/speak-to-me-for-orca/0dfe6f2/docs/stm-status-light.png)

- **Speak to Me** in the status bar keeps the same text, with a ▶, ❚❚, ⓘ or ⚠ icon for its state.
- On Windows, the shortcuts also work while another app is in front (**Also outside Orca**, on by default). The key still reaches that app.
- README: the status bar items while a reply is read, and the new settings.

## 1.3.4

- README: a demo video, a TL;DR and badges.

## 1.3.3

- A GitHub button at the bottom of the settings opens this repository.

## 1.3.2

- README: how to report a bug or suggest a setting.

## 1.3.1

- Install from the repository: `orca plugin install impinethanku/speak-to-me-for-orca`. The plugin files moved from `plugin/` to the top of the repository.

## 1.3.0

- Mute and unmute with Ctrl+M (was Ctrl+Alt+M).
- New: press Ctrl twice to skip what is being read.
- New: pick other shortcuts under the gear, from the keys Orca leaves free.
- On a Mac, replies are read without installing FFmpeg, and the shortcut for the latest reply no longer clashes with Orca's own.
- Tested on Linux (Ubuntu), where it plays through FFmpeg as on Windows.
- New: give a bot its own voice.
- New: name bots or words whose replies should not be read on their own, and words whose lines are left out.
- Links, commit hashes, arrows and emoji are no longer spoken, and a line that only holds links or files is left out. Each can be turned back on under the gear, except arrows and emoji.
- The first answer of a new chat is read even when it comes within seconds.
- A reply you already played, or asked past, is not read again.
- The background reading keeps quiet while you play a reply in the panel.
- When the voice service fails, the reply is tried again. If it still cannot be read, the status bar says so.
- When no sound can come out, for example without a sound device, the reply is no longer counted as read, and the status bar says why.
- Before the panel has been opened once, the status bar says that reading is not set up yet.
- The panel opens on your replies. Voice settings moved under the gear, with online and offline voices in one list.
- The panel always follows the chat on screen. The tab for picking another chat is gone.
- Speed, pitch and volume no longer change when you switch voices.
- One setting decides whether notes are read along with answers.
- The settings say whether the chosen voice sends text to Microsoft.
- Removed the box for pasting text.

## 1.2.0

- The agent's notes are read as it writes them, then the answer. Turn it off under the gear: "Read the agent's notes while it works".
- README rewritten.

## 1.1.0 (Speak to Me)

First release under the name Speak to Me for Orca, based on Whalesong 1.0.0. Replies are read aloud in the background from every chat, with mute and stop shortcuts, a status bar switch, offline Windows voices and Windows data-folder support. The full list is in the README.

## Whalesong, unreleased

- Repository moved to github.com/adamski93/whalesong-for-orca (the GitHub account was renamed from adam93sadler-ux). Whalesong installs from a local folder, so its plugin ID (`local.whalesong`) is unchanged.

## 1.0.0

Initial public release of Whalesong for Orca. Listen to chat and terminal replies with sentence navigation, word highlighting, automatic playback and per-voice settings.
