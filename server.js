import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildMessages, buildParams, DEFAULT_MODEL, REFUSAL_LINE } from "./public/request.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const client = new Anthropic(); // reads ANTHROPIC_API_KEY (or an `ant auth login` profile)

const MODEL = process.env.MEDUSA_MODEL || DEFAULT_MODEL;
const PORT = Number(process.env.PORT) || 3000;
const ELEVEN_KEY = process.env.ELEVENLABS_API_KEY || "";
const ELEVEN_VOICE = process.env.ELEVENLABS_VOICE_ID || "XB0fDUnXU5powFXDhCwa"; // "Charlotte"

app.use(express.json({ limit: "8mb" })); // room for one webcam snapshot
app.use(express.static(path.join(here, "public")));

// The page checks this to know a server (with its own API key) is available.
app.get("/api/health", (_req, res) => res.json({ ok: true, model: MODEL, tts: !!ELEVEN_KEY }));

// Realistic voice: proxies ElevenLabs text-to-speech so the key stays on the server.
app.post("/api/tts", async (req, res) => {
  if (!ELEVEN_KEY) return res.status(501).json({ error: "ELEVENLABS_API_KEY is not set" });
  const text = typeof req.body?.text === "string" ? req.body.text.trim().slice(0, 1000) : "";
  if (!text) return res.status(400).json({ error: "text is required" });
  const voiceId = /^[A-Za-z0-9]{10,40}$/.test(req.body?.voiceId || "") ? req.body.voiceId : ELEVEN_VOICE;
  try {
    const upstream = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "xi-api-key": ELEVEN_KEY, Accept: "audio/mpeg" },
        body: JSON.stringify({
          text,
          model_id: "eleven_flash_v2_5",
          voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.35, use_speaker_boost: true },
        }),
      },
    );
    if (!upstream.ok) {
      console.error("ElevenLabs error", upstream.status, await upstream.text().catch(() => ""));
      return res.status(upstream.status).json({ error: `ElevenLabs error ${upstream.status}` });
    }
    res.set("Content-Type", "audio/mpeg");
    res.send(Buffer.from(await upstream.arrayBuffer()));
  } catch (err) {
    console.error(err);
    res.status(502).json({ error: "Could not reach ElevenLabs" });
  }
});

app.post("/api/chat", async (req, res) => {
  let messages;
  try {
    messages = buildMessages(req.body?.history, req.body?.snapshot);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
  });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const stream = client.beta.messages.stream(buildParams(messages, MODEL));

  let aborted = false;
  res.on("close", () => {
    if (!res.writableEnded) {
      aborted = true;
      stream.abort(); // caller interrupted Medusa or hung up
    }
  });

  try {
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        send("text", event.delta.text);
      }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") send("text", REFUSAL_LINE);
    send("done", { stop_reason: final.stop_reason });
  } catch (err) {
    if (aborted) return;
    console.error(err);
    let message = "The stars went dark. Try again in a moment.";
    if (err instanceof Anthropic.AuthenticationError || /authentication method/i.test(err.message)) {
      message = "Server is missing a valid ANTHROPIC_API_KEY.";
    }
    else if (err instanceof Anthropic.RateLimitError) message = "Too many seekers at once. Breathe, then ask again.";
    else if (err instanceof Anthropic.APIConnectionError) message = "Could not reach Claude. Check the server's network.";
    send("error", { message });
  }
  res.end();
});

app.listen(PORT, () => {
  console.log(`🐍 Medusa is awake at http://localhost:${PORT}  (model: ${MODEL}, voice: ${ELEVEN_KEY ? "ElevenLabs" : "browser"})`);
});
