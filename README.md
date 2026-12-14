# Speak to Me for Orca

I wanted to keep working away from my desk while still hearing what my Orca agents were saying through my headphones. [Whalesong](https://github.com/adamski93/whalesong-for-orca) was a great starting point, so I extended it to support background playback, notifications across multiple chats, and offline speech on Windows.

Based on Whalesong by Adam Sadler.

## What it does

When an agent in any Orca chat writes something, you hear it. Short notes like "Checking the logs now" are spoken as the agent writes them, and the answer is spoken when it finishes. Nothing has to be open: the sidebar can stay closed and Orca can sit behind other windows.

If the reply comes from a chat you're not looking at, you hear whose it is first ("From Research."). If you write back while it's still talking, it stops.

It runs on Windows 11. I haven't tried it on macOS or Linux.

## Keys

| Press | To |
| --- | --- |
| **Ctrl+M** | Mute or unmute. Muting also cuts off whatever is playing. You'll hear "Speak to Me off" or "Speak to Me on". |
| **Ctrl twice** | Skip what's being read. If another reply is waiting, it starts next. |
| **Ctrl+Alt+R** | Stop what's playing. When nothing is playing, hear the latest reply again. |

The **Speak to Me** label in Orca's status bar shows whether it's on. Click it to mute or unmute, same as Ctrl+M. On a Mac the last one is ⌘⌥R; the others are the same.

To use other keys, open the gear in the panel and pick from the list under **Shortcuts**. It offers only keys Orca leaves free. Orca starts using the new key after a restart, or right away if you open its Settings → Shortcuts and choose "Reload from disk" in the menu beside "Edit file in Orca". Your choice is saved in Orca's own `~/.orca/keybindings.json`.

To switch the plugin off entirely: `orca plugin disable impinethanku.speak-to-me`.

## Setup

1. Install FFmpeg. Speak to Me plays sound through its `ffplay` program.
   ```sh
   winget install Gyan.FFmpeg
   ```
   Then restart Orca so it can find `ffplay`.
2. If you use the original Whalesong, disable it, or you'll hear every reply twice.
3. Install Speak to Me. In Orca, open Settings → Plugins and search for "Speak to Me", or run:
   ```sh
   orca plugin install impinethanku.speak-to-me
   ```
   It's a community plugin. If the search doesn't find it, add the community marketplace first: `https://github.com/stablyai/orca-community-plugins.git`, ref `main`.
4. Approve the access request. The plugin needs Full access to read Orca's chat files and play sound (see Privacy below).
5. Open **Speak to Me** in the right sidebar one time so it saves your voice choice. You can close it afterwards.

You need Orca 1.4.248 or newer.

## Voices

Pick the voice at the top of the panel. There are two kinds:

- **Edge voices**: Microsoft's natural-sounding voices, in many languages. Needs internet.
- **Windows voices**: the ones that come with Windows. Work offline. They sound more robotic and can't change pitch.

Speed starts at 1.25x. Speed, pitch and volume stay as you set them when you switch voices, and you can pin favourites to switch between them quickly.

## What gets read

Code blocks, long links, file paths and IDs would be painful to hear, so they're replaced with short mentions like "see the code in the chat" or just a file name. You can change how each is handled under the gear icon in the panel.

**Read**, also under the gear, is set to "Notes too": you hear the agent's notes while it works, then the answer. Choose "Answers only" to hear just finished answers.

Under **Don't read** you can list bots and words. Replies from those bots, or with one of those words in them, aren't read on their own. You can still play them from the panel.

Orca's "Look around" suggestions and messages bots send each other aren't read.

## The panel

You don't need the panel day to day, but it's there when you want to go back to something. It lists the replies in the chat you're viewing, each with a play button. Click a sentence to start from there. Voices, speed and what gets read are under the gear.

## Privacy

Speak to Me only reads files on your computer. It never changes your chats.

- It reads Orca's chat database (in `%APPDATA%\orca` on Windows), Orca's window layout to know which chat is on screen, `bot.json` in a bot's folder for its name, and Claude Code and Codex transcript files for terminal sessions.
- **With an Edge voice**, the text being spoken is sent to Microsoft's speech service (the one Edge's Read Aloud uses). It's free and needs no account, but it's not an official API and could stop working.
- **With a Windows voice**, nothing leaves your computer.
- It keeps your settings in the panel's storage and two small files in your temp folder (`speak-to-me-prefs.json` for your voice choices, `speak-to-me-muted.json` while muted). It doesn't keep any reply text.

Full access means its worker runs as a normal program under your account. It uses that to read the files above, reach the speech service, and start `ffplay` and PowerShell (for Windows voices).

## If nothing is read

- Check that the status bar says **Speak to Me**, not "Speak to Me off".
- Run `ffplay -version` in a terminal. If it's not found, install FFmpeg and restart Orca.
- Make sure you opened the panel once after installing.
- `orca plugin logs impinethanku.speak-to-me` shows what it's doing.

Orca's chat files are an internal format. If an Orca update changes them, reading may break until the plugin is updated.

## What's new compared to Whalesong

Whalesong put a play button on every reply in a sidebar panel. Speak to Me keeps that panel and adds:

- Reading in the background with the sidebar closed, starting with Orca and running all the time
- Replies from every chat, with the bot's name first when it's not the chat on screen
- Notes read as the agent writes them, before the answer
- Ctrl+M and a status bar switch to mute, with a spoken "on" or "off"
- Ctrl+Alt+R working without the panel open
- Stopping as soon as you reply in that chat
- Offline Windows voices next to Edge's
- Finding Orca's data on Windows (Whalesong only looked in `~/.config/orca`, so it saw no chats on Windows)
- Not reading a progress note or an older reply when you send a message mid-turn, and waiting a moment before reading a finished answer in case the agent continues
- Faster start (checks every second, first sentence sent on its own) and fewer gaps (speech made a few sentences ahead and streamed into one player)
- Voice settings moved to the top of the main panel, auto-read on by default, speed starting at 1.25x

## Credits

Speak to Me is built on [Whalesong](https://github.com/adamski93/whalesong-for-orca) by Adam Sadler. Its speech client and player come from [Read Aloud for Orca](https://github.com/shu-vro/orca-read-aloud). Both are MIT licensed; the notices are in [LICENSE](LICENSE). Development notes are in [CONTRIBUTING.md](CONTRIBUTING.md).
