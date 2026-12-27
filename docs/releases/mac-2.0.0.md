**One app for Mac, Windows and Linux. Everything is one recording.**

- A shortcut starts it in any app. A small window stays on top with your words in it, live, and never takes the cursor away. Then: Insert, or click an assistant's robot. Dictations, calls, live transcripts and the translator are no longer separate things.
- What you switch on in a recording: a conversation in two languages, the sound of the computer, an assistant that gets what was said every few minutes, answers read aloud.
- The text to insert has its own place beside the chat. Change it, and that is a version of its own.
- Two assistants of your own, besides the built-in one.
- Live text from Soniox, MAI (with a key for Vercel) or ElevenLabs.
- One window for the rest: your recordings with search and what each one cost, assistants, settings. Files can be dropped on it.

**Coming from an earlier Mac app**

- Settings, keys, shortcuts, templates, recordings, transcripts and your assistant's link come along. So does sound that wasn't written down yet. Settings → Back to version … names the one you had and installs it again.
- It needs macOS 13 or later (before: 12).
- Not there any more:
  - in calls: ending one by voice, sending with the play/pause button, the quiet sounds, and the settings for interrupting an answer, for the length of a pause and for keeping the audio open
  - AssemblyAI for live text; keys of your own for AssemblyAI and ElevenLabs aren't used any more
  - the page an assistant wrote beside a meeting (old ones still open), and saving a transcript as a Markdown file
  - the translator's helper and its notes
  - how see-through the panel is

**Which file**

- Mac: `mac-arm64.dmg` (Apple chip) or `mac-x64.dmg` (Intel). The first time: System Settings → Privacy & Security → Open Anyway. An update from inside the app doesn't ask.
- Windows 10 and 11: `windows-x64-setup.exe`. It has no paid certificate, so Windows warns: More info → Run anyway.
- Linux: `.deb`, `.rpm`, `.AppImage` or `.tar.gz`.

**What was tried, and what wasn't yet**

- Mac: the whole app on macOS 26 with an Apple chip, also updating from 1.1.1 and 1.2.0 and going back. On an Intel Mac with macOS 15: installing, starting and the screens. Not tried: macOS 13 and 14.
- Windows: the whole app on Windows Server 2025, which has the core of Windows 11, also updating, the portable copy and uninstalling. On Windows 11 with an ARM chip: installing, recording, an assistant and uninstalling. Not tried: Windows 10, updating on ARM.
- Linux: the whole app on Debian 13 under X11. Installing and starting on Ubuntu 22.04 and 24.04, Debian 12, Fedora 43 and openSUSE Tumbleweed, with an ARM chip on three of them. Not tried: updating a deb or rpm from inside the app, recording on ARM.
- Linux with Wayland, with builds shortly before this one: on GNOME 48 inserting works (it asks once), and you set the shortcut yourself with the command the app shows. On KDE Plasma 6 the shortcut works, and inserting wasn't tried to its end.
- Everywhere: recordings came from a file, not from a real microphone, and nobody has used it day after day yet.

**Known faults**

- With ElevenLabs, a piece of the last word can come twice after a lost connection. After a very slow connection that then breaks, a stretch can be written down twice.
- When the disk is full: a text you change before the recording could be saved loses that change if you close the app. What you said is kept.

[What works on which system](https://github.com/Philipp258/dictate-and-delegate/blob/main/desktop/README.md#what-works-where)
