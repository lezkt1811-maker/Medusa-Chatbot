# 🐍 Medusa Chatbot — Oracle of ⛎ Ophiuchus

Video-call a **live Medusa**. She's a glowing, blacklight-neon gorgon with a crown of writhing rainbow serpents. She listens, talks back out loud, and knows everything about **Ophiuchus, the 13th sign**, and 13-sign (astronomical) astrology.

It works like an AI video call (in the style of Nuanced Lab–type avatars):

- **Hands-free voice conversation.** Just talk. She hears you, answers out loud, and you can tap her (or press `Esc`) to interrupt.
- **A living portrait.** Her lips part as she speaks, a split serpent tongue slithers out, she blinks, her amber eyes glow, the serpents in her hair ripple, and her **third eye** blazes while she "consults the stars".
- **Live captions** and the "You're talking to an AI. It can make mistakes." notice.
- **Optional camera.** Turn it on and she can see you (one frame is sent with each thing you say). It's off by default.
- **Type instead** of talking at any time.
- **Ophiuchus knowledge.** The 13-sign dates, tropical vs. sidereal vs. astronomical astrology, precession, the Asclepius myth (and how *Medusa's own blood* let him raise the dead), the stars of Ophiuchus, and which constellation the Sun is in today.

- **A smooth, natural voice.** Add a free Groq API key (no credit card) and she answers instantly with Groq's Orpheus voices: Hannah, Autumn or Diana. Without a key she uses Kokoro, a free open-source voice made on your own device (slower; ~90 MB download, once). She never uses the browser's robotic voice, and her lips follow the actual sound.

**Free to run:** on GitHub Pages she thinks with Groq's free open models (Llama and others) using the same free Groq key as her voice. No credit card. If one free model hits its daily limit she switches to the next. Add an optional Anthropic API key and she thinks with **Claude Haiku 5.5** instead.

## Try it on GitHub Pages

**https://lezkt1811-maker.github.io/Medusa-Chatbot/**

GitHub Pages only hosts static files, so there's no server to keep an API key secret. On Pages, Medusa asks each visitor for **their own free Groq API key** (🔑 button, top right; no credit card), which she uses to think, hear and speak. An Anthropic API key is optional, for Claude instead of the free models. Keys are stored only in that visitor's browser and sent only to `api.groq.com` and `api.anthropic.com`. Use "Forget saved key" to remove it.

To publish: in the repo go to **Settings → Pages**, set **Source: Deploy from a branch**, **Branch: `main` / `(root)`**, and save. The root `index.html` forwards visitors to the app in `public/`.

## Run it locally (or on your own server)

When the Node server is running, the page uses it automatically and visitors don't need a key. The key stays on the server.

```bash
npm install
export ANTHROPIC_API_KEY=sk-ant-...   # from https://console.anthropic.com
npm start
# open http://localhost:3000 in Chrome, Edge or Safari, then tap "Call Medusa"
```

Voice input uses the browser's built-in speech recognition (Chrome, Edge, Safari). In browsers without it, like Brave and Firefox, she listens through Groq's free Whisper speech-to-text using the same free Groq key; without a key you can type. Her voice uses the browser's built-in text-to-speech, and she picks a female English voice if one is installed.

Environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | (required) | Your Claude API key |
| `MEDUSA_MODEL` | `claude-haiku-5-5` | Model to use |
| `PORT` | `3000` | Server port |
| `GROQ_API_KEY` | (optional) | Instant voice (Groq Orpheus); free key at console.groq.com |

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
public/voice.js    Her voice: instant Groq Orpheus voice (free key) or the free Kokoro voice (never robotic)
public/kokoro-worker.js  Runs the Kokoro voice model in a background thread
public/ears.js     Listening in Brave/Firefox: detects speech and transcribes it with Groq Whisper
public/app.js      Call loop: listening, streaming, sentence-by-sentence speech, interrupts, camera
```

## Customise her

- **Personality and knowledge:** edit `public/prompt.js`.
- **Look:** replace `public/medusa.jpg` with another portrait, then update the positions in `F` at the top of `public/medusa.js` (eyes, third eye, mouth, painted tongue).

Astrology here is for fun and reflection. Medusa is an AI character and says so if you sincerely ask.
