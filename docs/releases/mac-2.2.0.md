Speech can be written down without a lasting connection, and an answer read aloud tells a voice from noise.

- **MAI at pauses**, a new choice in Settings → Speech models: each time you pause, what you said goes to Microsoft's MAI-Transcribe 2.5 as one ordinary request with your OpenRouter key. That helps where the network often drops a live connection. Your words appear at every pause, not one by one, and later words can still correct the ones before.
- It costs about $0.30 an hour of ordinary speech, up to twice that with many short pauses. Silence isn't sent.
- The service you use now stays chosen. MAI at pauses is new in the list of those that take over when it fails; you can switch it off there.
- It can't tell voices or languages apart. While you translate, or while the computer's sound is on, Soniox or ElevenLabs writes instead.
- **Noise doesn't pause an answer any more.** A small speech model in the app itself (Silero VAD) tells a voice from clatter, drums or an engine; nothing is sent anywhere for that. When you talk over an answer it gets quieter after 0.2 seconds and pauses after half a second; two words stop it, as before.
- Soft voices count too: somebody speaking softly for minutes is no longer disconnected.

**Known**
- A television is a voice: it can make an answer quieter and pause it once. It also keeps the live service connected, which costs as long as it runs.
- If the microphone gets a lot of the answer's own sound from the loudspeaker, the answer can get quieter or pause by itself. The recording's log then says "a voice over the answer".
- On Windows and Linux the system's own voice can't get quieter or pause; only your words stop it.
