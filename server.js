import express from "express";
import Anthropic from "@anthropic-ai/sdk";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MEDUSA_SYSTEM_PROMPT } from "./prompt.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const client = new Anthropic(); // reads ANTHROPIC_API_KEY (or an `ant auth login` profile)

const MODEL = process.env.MEDUSA_MODEL || "claude-opus-5-5";
const PORT = Number(process.env.PORT) || 3000;
const MAX_TURNS = 40; // keep the call history bounded

app.use(express.json({ limit: "8mb" })); // room for one webcam snapshot
app.use(express.static(path.join(here, "public")));

/** Validate and normalise the conversation the browser sends. */
function buildMessages(history, snapshot) {
  if (!Array.isArray(history)) throw new Error("history must be an array");
  const turns = history
    .filter(
      (m) =>
        m &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string" &&
        m.content.trim(),
    )
    .slice(-MAX_TURNS)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }));

  while (turns.length && turns[0].role !== "user") turns.shift();
  if (!turns.length || turns.at(-1).role !== "user") {
    throw new Error("the last message must come from the user");
  }

  // Attach the caller's camera frame (if they turned "Let Medusa see me" on)
  // to the newest user turn only, so old frames don't pile up in context.
  if (typeof snapshot === "string" && snapshot.startsWith("data:image/jpeg;base64,")) {
    const last = turns.at(-1);
    last.content = [
      {
        type: "image",
        source: {
          type: "base64",
          media_type: "image/jpeg",
          data: snapshot.slice("data:image/jpeg;base64,".length),
        },
      },
      { type: "text", text: `(Live camera frame of the caller is attached.)\n\n${last.content}` },
    ];
  }
  return turns;
}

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

  const today = new Date().toLocaleDateString("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  const stream = client.beta.messages.stream({
    model: MODEL,
    max_tokens: 2048,
    // Low effort keeps a voice call snappy; replies are short and conversational.
    output_config: { effort: "low" },
    // If a safety classifier declines, the API retries on a fallback model in the same call.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: [
      // The big persona + astrology block is stable, so it is cached across turns.
      { type: "text", text: MEDUSA_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } },
      { type: "text", text: `Today's date is ${today}.` },
    ],
    messages,
  });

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
    if (final.stop_reason === "refusal") {
      send("text", " ...Even a gorgon has words she will not speak. Ask me something else, mortal.");
    }
    send("done", { stop_reason: final.stop_reason });
  } catch (err) {
    if (aborted) return;
    console.error(err);
    let message = "The stars went dark. Try again in a moment.";
    if (err instanceof Anthropic.AuthenticationError) message = "Server is missing a valid ANTHROPIC_API_KEY.";
    else if (err instanceof Anthropic.RateLimitError) message = "Too many seekers at once. Breathe, then ask again.";
    else if (err instanceof Anthropic.APIConnectionError) message = "Could not reach Claude. Check the server's network.";
    send("error", { message });
  }
  res.end();
});

app.listen(PORT, () => {
  console.log(`🐍 Medusa is awake at http://localhost:${PORT}  (model: ${MODEL})`);
});
