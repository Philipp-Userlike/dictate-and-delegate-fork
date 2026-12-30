# Dictate & Delegate

**Talk in any app on your Android phone, Mac, Windows or Linux computer. Get your words as text, a finished text made from them, or hand the task to an AI agent of your own.**

You press a key and talk; a small panel stays next to what you're doing. The app uses your own keys at the model providers, with no account, subscription or server of its own. With an invite it can also work through a cloud, with an account instead of keys.

- **Android** 14 or newer, in eight languages: [install](#android) · [how to use it](docs/GUIDE.md)
- **Mac, Windows and Linux**, in English: [install](#mac-windows-linux) · [how to use it](desktop/README.md)

The pictures show the phone. On a computer a keyboard shortcut starts it, and a small window stays on top of what you're doing.

### Dictate while you do anything

*Example: a friend sends a place, you talk while you look at it, and your words land in the chat.*

<table>
<tr>
<td width="25%" valign="top"><img src="docs/images/steps/talk-1.png" width="200" alt="A chat with Sam, who sends a link to a café"></td>
<td width="25%" valign="top"><img src="docs/images/steps/talk-2.png" width="200" alt="The café page, while you talk about it"></td>
<td width="25%" valign="top"><img src="docs/images/steps/talk-3.png" width="200" alt="The chat with your reply written into the message field"></td>
<td width="25%" valign="top"><img src="docs/images/steps/talk-4.png" width="200" alt="The chat with the reply sent and Sam answering"></td>
</tr>
<tr>
<td valign="top">① A friend sends you a place for Saturday.</td>
<td valign="top">② Start talking while you look at it.</td>
<td valign="top">③ Your words appear in the chat.</td>
<td valign="top">④ Send.</td>
</tr>
</table>

### Turn your words into any text

One call to a text model that follows your instructions, with templates if you like.

*Example: a return request to a shop, from your template and what you say about the order.*

<table>
<tr>
<td width="25%" valign="top"><img src="docs/images/steps/refine-1.png" width="200" alt="A return request saved as a template"></td>
<td width="25%" valign="top"><img src="docs/images/steps/refine-2.png" width="200" alt="The order of a green table lamp, while you talk about it"></td>
<td width="25%" valign="top"><img src="docs/images/steps/refine-3.png" width="200" alt="The panel shows the finished text, ready to insert"></td>
<td width="25%" valign="top"><img src="docs/images/steps/refine-4.png" width="200" alt="The message to the shop, filled with the finished return request"></td>
</tr>
<tr>
<td valign="top">① Save your return request once as a template.</td>
<td valign="top">② Talk while you look at the order and tap the violet robot: <i>"Use my return request for order 2214, the green lamp. The shade is cracked, and I want the same one again, no refund."</i></td>
<td valign="top">③ It writes the request from your template.</td>
<td valign="top">④ You insert it into the message field. Sending is up to you.</td>
</tr>
</table>

### Hand bigger tasks to an agent of your own

The app passes on what you say; your agent works on your computer or a server. You bring the agent, and a service that connects it ([what that takes](#your-own-agent-over-one-link)).

*Example: you ask Ada, your agent, for a snake game, and give feedback while you play.*

<table>
<tr>
<td width="25%" valign="top"><img src="docs/images/steps/agent-1.png" width="200" alt="On the phone, you ask Ada, your agent, for a snake game"></td>
<td width="25%" valign="top"><img src="docs/images/steps/agent-2.png" width="200" alt="The computer, where Ada plans, writes and tests the game"></td>
<td width="25%" valign="top"><img src="docs/images/steps/agent-3.png" width="200" alt="The chat with Ada in the app: the game is ready"></td>
<td width="25%" valign="top"><img src="docs/images/steps/agent-4.png" width="200" alt="Playing the game while asking Ada for changes"></td>
</tr>
<tr>
<td valign="top">① Tap Ada's robot and say: <i>"Build me a little snake game for my phone."</i></td>
<td valign="top">② Ada builds it on your computer.</td>
<td valign="top">③ Ada's answer stands in the chat. The app doesn't notify you of it.</td>
<td valign="top">④ Give feedback while you play: <i>"Make it faster each level, and add a high score."</i></td>
</tr>
</table>

### Everything is one recording

There are no modes. You talk, and get a text to insert. Tap an assistant's robot, and it is a chat with that assistant; a text it makes for you stands beside the chat, ready to insert. The rest is switched on in the recording:

- **Talk with your agent without your hands:** switch on reading aloud. Say "over" to send, pause as long as you like, and talk over an answer whenever you want; it never talks over you.
- **Let your agent follow a discussion:** switch on the clock, and it gets what was said every few minutes.
- **A conversation in two languages:** tap the globe. Your language is set once, the other is recognised, and both stand below each other while you speak.
- **Subtitles:** add the sound of the phone or computer.

Live text comes from [Soniox](https://soniox.com) or from Microsoft's MAI through [Vercel's AI Gateway](https://vercel.com/ai-gateway), each with your own key, or from Inworld or ElevenLabs through your OpenRouter key. MAI can also write at each pause instead, with that key and without a lasting connection. If the one you chose stops working, the others you have a key for are tried one after the other, and the recording says so.

## How it works

<img src="docs/images/how-it-works.svg" width="100%" alt="Your phone sends audio to a speech-to-text model; the transcript always comes back to insert. Then you decide: one text-model call that comes back in seconds to insert, or an independent agent on its own machine, whose answer comes minutes to hours later, aloud in a call or as text to insert.">

Your words always come back to you first, a few seconds after you stop talking. From there, you decide with one tap on a robot whether the text goes to the built-in assistant for a finished text, or to an agent of your own. Nothing goes on because of what you said.

### The floating panel

Hold a volume key or tap a Quick Settings tile (on a computer: ⌃⇧Space on the Mac, Win+Shift+D on Windows and Linux) in any app and talk. A small floating panel stays next to whatever you're doing, so you can keep browsing, reading or testing while you speak. When you're done, you can use the transcript anywhere.

<img src="docs/images/panel-still.png" width="240" alt="The floating panel recording over a web page, with your words appearing in it">

### The built-in assistant: one model call, any instruction

**The built-in assistant** sends what you said through a single call to a text model. It makes the text you need, based on:

- a default prompt (roughly "find the intention of the text and improve it towards it"),
- your own text templates (like a return request),
- any instruction you dictate ("Turn it into bullet points", "translate it to German").

### Your own agent, over one link

Without an agent, Dictate & Delegate is a dictation app, and everything above except the agent works.

With one, it sends what you say to that agent, on your computer or a server. The app knows nothing about it but one link: an address and a key you paste once. What you say with its attachments, its answers and text to insert all go over that one connection. You can connect two, say one for personal things and one for work; each has its own robot.

The link comes from a service that runs next to your agent and speaks the app's protocol. [dd-link](https://github.com/Philipp258/dd-link) is one: it connects Claude Code, a chat in [bb](https://getbb.app) or any program of yours. How it all fits together, with an inbox and tasks for your agents: [agent-system](https://github.com/Philipp258/agent-system).

### Models and cost

Speech goes to MAI-Transcribe 2.5 by default (65 languages according to its provider, also mixed within a sentence), or to another model you pick. You pay the providers directly, per use. MAI-Transcribe 2.5 costs $0.10 per hour of audio at OpenRouter (December 2026), so half an hour of talking a day comes to about $1.50 a month. Live text, the built-in assistant and reading aloud cost extra. The first page shows what the month cost so far, and every recording what it cost. What a provider doesn't report is estimated from its list price and marked with ≈.

### Open source

It's MIT licensed, so you can read exactly what it sends, or build it yourself. With your own keys, your voice and text go only to the providers you choose and to your own agent; nothing goes through a server of this app. If you sign in to a cloud with an invite, they go through that cloud's server to the providers. If your agent's side accepts it, the app also sends it technical data about speed and failures, never text or audio; [what exactly](docs/DEVELOPMENT.md), and a switch for it is in the settings.

### The app's rules

How the app has to behave, each rule with its reason and how to check it, is in [docs/PRINCIPLES.md](docs/PRINCIPLES.md). The first one: you can interrupt the assistant, it never interrupts you.

## Install

**You need** an [OpenRouter](https://openrouter.ai) key with a few dollars of credit. Everything else is optional: a Soniox key for live text that tells voices apart and translates while someone speaks, a Vercel key for live text from MAI, an Anthropic key for the built-in assistant, a link to your own agent.

All apps are on one [Releases](https://github.com/Philipp258/dictate-and-delegate/releases) page. Versions with the tag **`v…`** (like `v4.1.1`) are for Android, those with **`mac-v…`** (like `mac-v2.0.0`) for Mac, Windows and Linux. The one GitHub marks as "Latest" may be the other one, so go by the tag.

### Android

1. Download the `.apk` from the newest `v…` release and open it on your phone. Android asks you to allow installs from your browser.
2. Open Dictate & Delegate and paste your OpenRouter key. Setup walks you through the microphone, the start key and Insert.
3. Optional: paste your agent's link (**Assistants** → **Connect an assistant**), or open or scan it on the phone.

### Mac, Windows, Linux

1. Download from the newest `mac-v…` release: the `.dmg` for the Mac (`arm64` for an Apple chip, `x64` for Intel), `…-setup.exe` for Windows, `.deb`, `.rpm` or `.AppImage` for Linux.
2. The app has no paid certificate, so the system asks once: on the Mac **System Settings → Privacy & Security → Open Anyway**, on Windows **More info → Run anyway**.
3. The first start asks for your OpenRouter key and the microphone. [What works on which system](desktop/README.md#what-works-where).

The apps look for new versions on GitHub about once a day and install them only when you say so.

## More

- [Using the Android app](docs/GUIDE.md) · [Using it on a computer](desktop/README.md)
- [How it works in detail](docs/HOW-IT-WORKS.md)
- [Principles](docs/PRINCIPLES.md) · [Build and test](docs/DEVELOPMENT.md) · [Release notes](docs/releases)
