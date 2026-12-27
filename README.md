# 🐍 Medusa Chatbot — Oracle of ⛎ Ophiuchus

Medusa is an AI companion created for The Feminine Intelligence Project: discernment, boundaries, clear vision. Video-call a **live Medusa**. She's a glowing, blacklight-neon gorgon with a crown of writhing rainbow serpents. She listens, talks back out loud, and knows everything about **Ophiuchus, the 13th sign**, and 13-sign (astronomical) astrology.

It works like an AI video call (in the style of Nuanced Lab–type avatars):

- **Hands-free voice conversation.** Just talk. She hears you, answers out loud, and you can tap her (or press `Esc`) to interrupt.
- **A living portrait.** Her mouth follows the sounds she makes (open for "ah", wide for "ee", round for "oo"), a split serpent tongue slithers out, she blinks, her emerald eyes glow, the serpents in her hair ripple, and her **third eye** blazes while she "consults the stars".
- **Three moods.** Tap the mood button at the top: 👁️ **The Oracle** (calm, sharp and direct; the default), 🐍 **The Serpent** (comedy) or 🔥 **The Wrath** (fierce, on women's side; flames rise when she talks about documented injustice). Humor can be mild, medium or extra persistent.
- **Live show mode.** Open `public/?live` for TikTok LIVE and the like: a clean picture, big captions, and a small bar where the host passes her viewers' comments. Tap her to hide or show the bar. Her stage rules are `LIVE_RULES` in `public/moods.js`.
- **She speaks up by herself.** After 45 quiet seconds she makes one remark, then waits for you. It never happens while you type or talk, or after something serious, and it can be switched off.
- **Live captions** and the "You're talking to an AI. It can make mistakes." notice.
- **Optional camera.** Turn it on and she can see you (one frame is sent with each thing you say). It's off by default.
- **Type instead** of talking at any time.
- **🔮 Read my wheel.** Add 2 StarChart13 screenshots (planet list and wheel) and she reads the chart. The exact placements come from the list; signs, crowded houses and aspects are worked out by code (`public/chart.js`). Pictures are read once and not stored.
- **True-sky knowledge.** The 13-sign dates and 13-house system from starchart13.com, precession, Medusa's own story, the serpent in women's sacred history, and which constellation the Sun is in today.

- **🪞 Medusa's Reflection.** One insight and one question a day, chosen by the date from 84 in `public/reflections.js` (12 weeks before the first one returns). Visitors can hear it, talk to her about it, share it, keep favorites and look back 30 days. No account: favorites stay in the visitor's own browser. `public/?reflection` opens it directly. The recordings are in `public/voice/reflections/`; a reflection without one is spoken by the voice on the visitor's device.
- **Links that fit the talk.** When someone asks about their chart, a reading, Ophiuchus, the 13th house or Lilith and Eve, one small link appears under her words (`public/resources.js`). Never when someone is hurting, afraid or short of money, and never on the live show page. Links carry `utm_source=medusa`.
- **Tap counter.** Taps on the links to Katy's pages are counted by a separate Worker, `medusa-taps` (`worker/taps-worker.js`, database `medusa-taps`): day, link, whether Medusa offered it or it's a button, and a number. Nothing about the visitor, and helpline taps are never counted. The report opens only with the private link (secret `REPORT_KEY`).
- **One voice, always.** "Heart" (v2g+), a warm, clear American woman, made slightly deeper. It runs on the visitor's own device (about 3 MB from `public/vendor/heart-quick/`, Apache-2.0), so it's free, never runs out and never changes. Her hello, quick reactions and daily reflections are recorded in the same voice in `public/voice/`; after changing those lines, `say.js` or her pitch in `heart.js`, run `node tools/record.mjs`. Never a British accent. (Her earlier, 96 MB version is on the branch `backup-2026-12-26-old-voice`.)

**Free to run, and visitors need no key.** A free Cloudflare Worker (`worker/medusa-worker.js`) is her brain and ears. She thinks with Cloudflare's own free AI. (She can use Google Gemini's free tier first, if a key is added; as of December 2026 none is.) If the Worker can't be reached, the page falls back to asking the visitor for their own free Groq key.

## Try it

**https://lezkt1811-maker.github.io/Medusa-Chatbot/** (link to this from starchart13.com)

## The Worker

- **Gemini is optional** (only for thinking, not her voice). **Where the key goes:** Cloudflare dashboard → Workers → `medusa-chatbot` → Settings → Variables and Secrets → Add → type **Secret**, name `GEMINI_API_KEY`. Never put it in this repo. Until it's there she uses Cloudflare's free AI.
- **Her voice needs no key and no server.** It's made on the visitor's device. How fast a device can do that decides whether there are gaps between sentences: open `public/voicetest.html` on it to measure.
- **Free limits still exist.** There is no session timer, but both free tiers have daily limits shared by all visitors. Gemini's reset at midnight Pacific; Cloudflare's (10,000 "neurons" a day) at midnight UTC.
- **Staying at $0:** keep billing off in the Google project that holds the key.
- **Privacy:** the Worker keeps no visitor logs and stores no chats; the rate limit uses the IP address for a minute and keeps nothing. Cloudflare still handles the traffic under its own policy. Google may review and use free-tier chats, so the page tells visitors not to share private details. Google's terms also require adult users, and don't allow the free tier for visitors in the EEA, UK and Switzerland; the Worker sends those visitors to Cloudflare's AI.
- **Redeploying:** edits to `worker/`, `public/prompt.js` or `public/moods.js` reach the Worker only when it is redeployed (`npx wrangler deploy`, or connect this repo under the Worker's Settings → Build).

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
public/moods.js    Her three moods, humor levels and unprompted remarks
public/request.js  Builds the Claude request (shared by the server and the browser)
worker/medusa-worker.js  Her free brain and ears on Cloudflare (Gemini, then Cloudflare AI) · wrangler.jsonc: its settings
public/config.js   Address of that Worker
public/claude.js   Uses the Worker or local server if there is one, otherwise the visitor's own key
public/index.html  The video-call screen
public/style.css   Call layout (phone = stacked tiles, desktop = picture-in-picture)
public/medusa.js   Brings the portrait to life (lip movement, serpent tongue, blinking, glowing eyes, rippling serpents)
public/medusa.jpg  Medusa's portrait
public/voice.js    Her one voice, "Heart" · public/voice/ holds her recorded lines
public/heart-worker.js  Makes her voice in a background thread · public/heart.js: her pitch, and names said right
tools/record.mjs   Records her set lines and reflections in her voice
public/ears.js     Listening in Brave/Firefox: detects speech and transcribes it with Groq Whisper
public/lips.js     Lip-sync: turns speech sounds + audio into timed mouth shapes
public/mesh.js     Moves the painted face smoothly on the graphics chip
public/reflections.js  Medusa's Reflection: the daily list and which day gets which
public/resources.js  Which page of Katy's fits the conversation
public/voicetest.html  Measures thinking and voice speed on a device
public/app.js also has Copy chat: that list lives only in the open page
public/say.js      How she pronounces things (Ophiuchus, years, 13-sign); add words here
public/app.js      Call loop: listening, streaming, sentence-by-sentence speech, interrupts, camera
```

## Customise her

- **Personality and knowledge:** edit `public/prompt.js`. Moods and comedy: `public/moods.js`.
- **Look:** replace `public/medusa.jpg` with another portrait, then update the positions in `F` at the top of `public/medusa.js` (eyes, third eye, mouth, painted tongue).

Astrology here is for fun and reflection. Medusa is an AI character and says so if you sincerely ask.
