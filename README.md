# 🌸 Call the Village Elder — a phone-callable game NPC

**Old Bamboo, elder of Bamboo Sprout Village, answers the phone.** Call the number, and a living game NPC greets you by name, remembers your conversation, offers you a quest ("Moonpetal for Wanwan"), reacts to your keypad presses, and sends you off with a peach pie. Built for the **Twilio Voice AI Hackathon** with **Twilio ConversationRelay** + an LLM brain.

> 📞 **Judges:** dial the number on our Devpost page, or open the web demo (same brain, no phone needed). Try: *"Hello, my name is Alex"* → *"Give me a quest"* → *"Yes"* → press **1** → *"I found the moonpetal!"*

## Why a voice NPC?

Games have talked *at* players for decades; players have never been able to **call** a character. A phone number is the most universal game controller on Earth — no install, no account, works on a flip phone. ConversationRelay makes it practical: Twilio handles telephony, speech-to-text, and text-to-speech, while our server exchanges plain JSON text over a WebSocket and streams LLM tokens back for natural, interruptible speech.

Old Bamboo is the first citizen of **Wilds of Taoyuan (山海桃源录)**, a cozy village game world of twelve villages beneath peach-blossom mountains. This hackathon build proves the character layer: persistent per-call memory, a quest state machine, bilingual conversation (English / 中文), DTMF keypad gameplay, and graceful degradation — if the LLM is unreachable, a rule-based village brain keeps the call alive.

## Architecture

```
Caller ──phone──▶ Twilio number ──voice webhook──▶ POST /twiml
                                                        │ <Connect><ConversationRelay wss://…/relay>
Caller ◀─TTS── Twilio ConversationRelay ◀─WebSocket JSON─▶ Node server (this repo)
                     ASR ──▶ {type:"prompt", voicePrompt}        │
                     TTS ◀── {type:"text", token, last}          ├─▶ LLM (OpenAI-compatible, streaming)
                                                                 └─▶ rule-based fallback brain
Browser ──▶ GET /  web demo (text + Web Speech voice + keypad + protocol log)
```

- **Zero npm dependencies.** The WebSocket server is a small RFC 6455 implementation (`src/ws.js`); the LLM client uses built-in `fetch`. `node server.js` is the whole install.
- **ConversationRelay protocol** (`server.js`): handles `setup` (callSid, customParameters), `prompt` (final transcripts only), `interrupt` (barge-in), `dtmf`, `error`; streams `text` tokens sentence-by-sentence with `last:true` on the final token, and sends `end` with handoff data when the caller says goodbye.
- **LLM brain** (`src/llm.js`): any OpenAI-compatible chat API (OpenAI, DeepSeek, Qwen, Moonshot, OpenRouter, local Ollama…) via `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` environment variables. Tokens stream straight into TTS so the elder starts speaking fast. Session state (name, quest, inventory) is injected into the system prompt as a "village ledger" so the story stays consistent.
- **Fallback brain** (`src/npc.js`): a bilingual, personality-rich rule engine with the full quest arc. No key, no network, LLM outage — the demo still works end to end. This is also what the automated tests exercise.
- **Web demo** (`public/index.html`): chat, microphone input (Web Speech API), spoken replies, DTMF keypad, live quest ledger, and a protocol log showing the exact JSON exchanged with Twilio.

## Quick start (local, 1 minute)

```bash
node server.js          # or: npm start
# open http://localhost:3000  — talk to Old Bamboo in the browser
npm test                # boots the server and simulates a full Twilio call
```

With an LLM (optional but recommended):

```bash
cp .env.example .env    # fill in LLM_API_KEY / LLM_BASE_URL / LLM_MODEL
node server.js
```

## Connect a real phone number (Twilio)

1. Deploy this server somewhere with public HTTPS/WSS (Render/Railway/Fly/VPS; `render.yaml` and `Dockerfile` included). Set `PUBLIC_BASE_URL=https://your-app.example.com` and your LLM env vars.
2. In the Twilio Console, buy a voice-capable number.
3. Set the number's **Voice webhook** to `https://your-app.example.com/twiml` (HTTP POST).
4. Call the number. Old Bamboo picks up. 🎋

For local development, expose the server with a tunnel (e.g. `ngrok http 3000`) and point the webhook at the tunnel URL + `/twiml`. ConversationRelay requires `wss://`, which the tunnel/host provides.

## Configuration

| Env var | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP/WS port |
| `PUBLIC_BASE_URL` | *(from Host header)* | Public HTTPS base; relay URL becomes `wss://…/relay` |
| `LLM_API_KEY` | *(empty = rule brain)* | OpenAI-compatible API key — **never commit it** |
| `LLM_BASE_URL` | `https://api.openai.com/v1` | e.g. `https://api.deepseek.com/v1` |
| `LLM_MODEL` | `gpt-4o-mini` | Model name for your provider |
| `RELAY_LANGUAGE` | `en-US` | ConversationRelay language |
| `TTS_PROVIDER` / `TTS_VOICE` | `ElevenLabs` / *(default voice)* | TTS voice selection |
| `TRANSCRIPTION_PROVIDER` | `Deepgram` | ASR provider |
| `WELCOME_GREETING` | Old Bamboo's greeting | First line spoken on answer |

## Endpoints

| Route | What |
|---|---|
| `GET /` | Web demo |
| `GET /health` | Health + which brain is active (never exposes keys) |
| `POST /api/chat` | `{message, sessionId}` → NPC reply + quest state |
| `POST /api/dtmf` | `{digit, sessionId}` → keypad reply |
| `ANY /twiml` | TwiML `<Connect><ConversationRelay>` for the voice webhook |
| `WS /relay` | ConversationRelay WebSocket |

## Testing

`npm test` boots the server on a scratch port and runs 16 checks: health, demo page, TwiML shape, the full quest arc over HTTP (name memory → quest offered/accepted/complete → inventory), a Chinese conversation, and a simulated Twilio call over the real WebSocket protocol (`setup` → `prompt` → streamed `text` with `last:true` → `dtmf` → `interrupt` → goodbye → `end`). No Twilio account or LLM key required.

## What's next

- Outbound calls: Old Bamboo calls *you* when the festival starts (Twilio Voice API + ConversationRelay).
- A whole village directory: one number, press 2 for Wanwan, 3 for the blacksmith — each NPC with their own memory.
- Quest state synced with the Wilds of Taoyuan game save, so a phone call changes your farm.
- SMS follow-ups ("the peach pie is ready") via Twilio Messaging.

## License

MIT. Built during the Twilio Voice AI Hackathon. Twilio and ConversationRelay are trademarks of Twilio Inc.; this project is not affiliated with or endorsed by Twilio.
