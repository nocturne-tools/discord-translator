<p align="center">
  <img src="docs/banner.png" alt="Nocturne Discord Translator, a free browser extension that translates Discord messages" width="100%">
</p>

# Nocturne Discord Translator

A free Chrome extension that translates Discord messages right in the chat. Hover a message and click translate or let it translate a whole channel as messages come in. It can also write for you in another language, read the text in images and turn voice messages into text.

It runs in Chrome, Edge, Brave and Opera. You don't need an account and API keys are optional.

[Website](https://nocturne.tools/extensions/translator?utm_medium=readme&utm_campaign=discord-translator) · [Report a problem](../../issues)

<p align="center">
  <img src="docs/screenshots/1.webp" alt="Discord messages in Korean, Spanish, German and Japanese with English translations under each one" width="80%">
</p>

## What it does

- Adds a translate button to Discord's message hover bar. The translation shows under the message or in its place if you prefer, with Copy and Hide.
- Auto-translate for the channels you pick or everywhere. Only messages on screen are translated and messages already in your language are skipped.
- A language button in the message box opens a small bar that translates your draft while you type. Tab swaps it in, Undo brings your text back. Alt+T translates and replaces the draft in one go.
- Read text: point at an image and click Read text. The text shows under the image, translated if it isn't in your language.
- Transcribe: voice messages and audio files get a Transcribe button.
- Engines: Chrome's built-in on-device translator, Google or DeepL with your own key (the free tier works). If one can't run, the next one takes over and the card says why.
- Images and voice are read on your computer by default (Tesseract and Whisper). If you add a free Gemini or Groq key, those can do it instead.

<p align="center">
  <img src="docs/screenshots/2.webp" alt="The translation bar above Discord's message box, translating a draft while it is typed" width="49%">
  <img src="docs/screenshots/3.webp" alt="A draft replaced with its translation, with an Undo button" width="49%">
</p>

## Install

1. Download this repository: on GitHub click Code, then Download ZIP (on GitLab: Code, then zip). Unzip it to a folder you keep.
2. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`) and turn on Developer mode.
3. Click Load unpacked and pick the unzipped folder, the one with `manifest.json` in it.
4. Open Discord in the browser and hover any message.

Or clone it:

```
git clone https://github.com/nocturne-tools/discord-translator.git
```

There is no build step: the folder is the extension. To update, download or pull again and press reload on `chrome://extensions`.

Needs Chrome 120 or newer or another browser built on it. Brave has no on-device translator, so it uses Google or DeepL.

## Permissions

| Permission | Why |
| --- | --- |
| `storage` | Your settings, your keys and the translation counter, in this browser only. |
| `clipboardWrite` | The Copy button on a translation. |
| `offscreen` | A hidden page that runs Tesseract and Whisper on your computer. |
| Google translate endpoints, DeepL | Text translation, only with the engine you picked. |
| Gemini, Groq | Images and voice, only if you added a key for them. |
| Discord's CDN | Fetching the image or voice message you clicked. |
| Hugging Face, jsDelivr | Downloading the speech and text models once, the first time you use them. |

## Privacy

- With the on-device engine, text never leaves your computer. With Google or DeepL the message text goes to that service and the popup says so next to each engine.
- Images and voice read on your computer stay there. With Gemini or Groq the file you clicked goes to that service.
- Keys are kept in your browser and sent only to the service they belong to.
- The extension does not read your Discord token, cookies or account data, does not call Discord's API and never sends messages for you.

## How it's built

Plain JavaScript, Manifest V3, no framework and no build step.

| Path | What's in it |
| --- | --- |
| `manifest.json` | Permissions and the Discord pages it runs on. |
| `src/content.js` | Everything on the Discord page: the buttons, translation cards, auto-translate, the message box bar. |
| `src/background.js` | Calls to Google and DeepL, a small cache, the Alt+T shortcut. |
| `src/bridge.js` | Talks to Chrome's on-device `Translator` and `LanguageDetector`, which only exist in the page itself. |
| `src/langs.js` | Languages and default settings. |
| `offscreen/` | The hidden page that runs Tesseract and Whisper. |
| `popup/` | The toolbar popup with settings and keys. |
| `vendor/` | Tesseract.js, Transformers.js and ONNX Runtime, bundled because Manifest V3 can't load code from the internet. Models are data, so they are downloaded on first use and cached. |

To work on it, load the folder unpacked, change a file and press reload on `chrome://extensions`.

## License

MIT, see [LICENSE](LICENSE). The bundled libraries keep their own licenses: Tesseract.js and Transformers.js (Apache 2.0), ONNX Runtime (MIT).

## More from Nocturne

- [Discord Chat Exporter](https://nocturne.tools/extensions/chat-exporter?utm_medium=readme&utm_campaign=discord-translator) saves chats as HTML, PDF, Excel and more.
- [Discord Message Deleter](https://nocturne.tools/extensions/message-deleter?utm_medium=readme&utm_campaign=discord-translator) deletes your own messages and reactions.

Made by the team behind [Nocturne](https://nocturne.tools/?utm_medium=readme&utm_campaign=discord-translator). Not affiliated with or endorsed by Discord Inc.
