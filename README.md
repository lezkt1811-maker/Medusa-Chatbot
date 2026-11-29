# 🐍 Medusa Chatbot — Oracle of ⛎ Ophiuchus

Video-call a **live Medusa**. She's a glowing, blacklight-neon gorgon with a crown of writhing rainbow serpents. She listens, talks back out loud, and knows everything about **Ophiuchus, the 13th sign**, and 13-sign (astronomical) astrology.

It works like an AI video call (in the style of Nuanced Lab–type avatars):

- **Hands-free voice conversation.** Just talk. She hears you, answers out loud, and you can tap her (or press `Esc`) to interrupt.
- **A living portrait.** Her lips part as she speaks, a split serpent tongue slithers out, she blinks, her amber eyes glow, the serpents in her hair ripple, and her **third eye** blazes while she "consults the stars".
- **Live captions** and the "You're talking to an AI. It can make mistakes." notice.
- **Optional camera.** Turn it on and she can see you (one frame is sent with each thing you say). It's off by default.
- **Type instead** of talking at any time.
- **Ophiuchus knowledge.** The 13-sign dates, tropical vs. sidereal vs. astronomical astrology, precession, the Asclepius myth (and how *Medusa's own blood* let him raise the dead), the stars of Ophiuchus, and which constellation the Sun is in today.

- **A free, natural voice.** She speaks with Kokoro, an open-source neural voice that runs right in the browser: no key, no account, no cost. Pick her voice in ⚙️ settings: Heart ❤️ (smooth, the default), Bella 🔥 (sultry), Nicole 🎧 (soft whisper) or Emma. She never uses the browser's robotic voice: while her voice downloads she waits, and if it can't load she shows captions. The model (~90 MB) downloads once and is cached; her lips follow the actual sound. Optionally, add an ElevenLabs key for premium voices.

Powered by **Claude Haiku 5.5**, the fastest Claude model, via the Anthropic API.

## Try it on GitHub Pages

**https://lezkt1811-maker.github.io/Medusa-Chatbot/**

GitHub Pages only hosts static files, so there's no server to keep an API key secret. On Pages, Medusa asks each visitor for **their own Anthropic API key** (🔑 button, top right), plus an optional **ElevenLabs API key** for her realistic voice (ElevenLabs has a free tier). The key is stored only in that visitor's browser, sent only to `api.anthropic.com`, and calls are billed to their own account. Use "Forget saved key" to remove it.

To publish: in the repo go to **Settings → Pages**, set **Source: Deploy from a branch**, **Branch: `main` / `(root)`**, and save. The root `index.html` forwards visitors to the app in `public/`.

## Run it locally (or on your own server)

When the Node server is running, the page uses it automatically and visitors don't need a key. The key stays on the server.

```bash
npm install
export ANTHROPIC_API_KEY=sk-ant-...   # from https://console.anthropic.com
npm start
# open http://localhost:3000 in Chrome, Edge or Safari, then tap "Call Medusa"
```

Voice input uses the browser's Web Speech API (Chrome, Edge and Safari). Firefox users can type. Her voice uses the browser's built-in text-to-speech, and she picks a female English voice if one is installed.

Environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | (required) | Your Claude API key |
| `MEDUSA_MODEL` | `claude-haiku-5-5` | Model to use |
| `PORT` | `3000` | Server port |
| `ELEVENLABS_API_KEY` | (optional) | Gives her a realistic ElevenLabs voice |
| `ELEVENLABS_VOICE_ID` | `XB0fDUnXU5powFXDhCwa` (Charlotte) | Any ElevenLabs voice ID |

## Project layout

```
index.html         Redirects GitHub Pages visitors to public/
server.js          Express server; streams Claude's reply over SSE (/api/chat)
public/prompt.js   Medusa's persona + the Ophiuchus / 13-sign knowledge base
public/request.js  Builds the Claude request (shared by the server and the browser)
public/claude.js   Uses the server if there is one, otherwise calls Claude from the browser
public/index.html  The video-call screen
public/style.css   Call layout (phone = stacked tiles, desktop = picture-in-picture)
public/medusa.js   Brings the portrait to life (lip movement, serpent tongue, blinking, glowing eyes, rippling serpents)
public/medusa.jpg  Medusa's portrait
public/voice.js    Her voice: free Kokoro neural voice, or optional ElevenLabs (never a robotic voice)
public/kokoro-worker.js  Runs the Kokoro voice model in a background thread
public/app.js      Call loop: listening, streaming, sentence-by-sentence speech, interrupts, camera
```

## Customise her

- **Personality and knowledge:** edit `public/prompt.js`.
- **Look:** replace `public/medusa.jpg` with another portrait, then update the positions in `F` at the top of `public/medusa.js` (eyes, third eye, mouth, painted tongue).
- **Voice:** change the free voices in `KOKORO_VOICES` (and the default in `getKokoroVoice`) in `public/voice.js`. For ElevenLabs, set `DEFAULT_VOICE_ID` there (or `ELEVENLABS_VOICE_ID` for the server).

Astrology here is for fun and reflection. Medusa is an AI character and says so if you sincerely ask.
