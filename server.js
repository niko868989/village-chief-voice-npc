// Call the Village Elder — a phone-callable game NPC.
// Twilio ConversationRelay (voice) + LLM brain + web demo, zero dependencies.
//
//   GET  /          web demo (text + browser voice, no Twilio account needed)
//   GET  /health    health + config summary (never exposes keys)
//   POST /api/chat  { message, sessionId } -> NPC reply (web demo)
//   POST /api/dtmf  { digit, sessionId }   -> keypad reply (web demo)
//   ANY  /twiml     TwiML that connects a call to ConversationRelay
//   WS   /relay     ConversationRelay WebSocket (setup/prompt/interrupt/dtmf)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NPC, newSession, dtmfReply, questLabel } from './src/npc.js';
import { reply, llmEnabled, llmConfig } from './src/llm.js';
import { isUpgrade, acceptUpgrade } from './src/ws.js';

// Tiny .env loader (no dotenv dependency). Real env vars win.
try {
  const envPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '.env');
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/i);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* no .env — fine */ }

const PORT = Number(process.env.PORT || 3000);
const sessions = new Map(); // sessionId/callSid -> session
const getSession = (id) => {
  if (!sessions.has(id)) sessions.set(id, newSession(id));
  return sessions.get(id);
};
const publicState = (s) => ({
  name: s.name, quest: s.quest, questLabel: questLabel(s),
  inventory: s.inventory, turns: s.turns, lang: s.lang,
});

const indexHtml = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'public', 'index.html'), 'utf8');

function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => {
      try { resolve(JSON.parse(data || '{}')); }
      catch { resolve(Object.fromEntries(new URLSearchParams(data))); }
    });
  });
}
const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function twiml(req) {
  const base = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
  let wsUrl;
  if (base) wsUrl = base.replace(/^http/, 'ws') + '/relay';
  else {
    const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
    const proto = req.headers['x-forwarded-proto'] || 'https';
    wsUrl = `${proto === 'https' ? 'wss' : 'ws'}://${host}/relay`;
  }
  const greeting = process.env.WELCOME_GREETING || NPC.greeting;
  const attrs = [
    `url="${xmlEscape(wsUrl)}"`,
    `welcomeGreeting="${xmlEscape(greeting)}"`,
    `language="${xmlEscape(process.env.RELAY_LANGUAGE || 'en-US')}"`,
    `ttsProvider="${xmlEscape(process.env.TTS_PROVIDER || 'ElevenLabs')}"`,
    process.env.TTS_VOICE ? `voice="${xmlEscape(process.env.TTS_VOICE)}"` : '',
    `transcriptionProvider="${xmlEscape(process.env.TRANSCRIPTION_PROVIDER || 'Deepgram')}"`,
    'dtmfDetection="true"',
    'interruptible="speech"',
  ].filter(Boolean).join(' ');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Connect>\n    <ConversationRelay ${attrs}>\n      <Parameter name="npc" value="old-bamboo"/>\n      <Parameter name="world" value="wilds-of-taoyuan"/>\n    </ConversationRelay>\n  </Connect>\n</Response>`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(indexHtml);
    }
    if (url.pathname === '/health') {
      return sendJson(res, 200, {
        ok: true, service: 'call-the-village-elder', npc: NPC.name,
        brain: llmEnabled() ? `llm:${llmConfig().model}` : 'rules (no LLM key set)',
        activeSessions: sessions.size, uptimeSec: Math.round(process.uptime()),
      });
    }
    if (url.pathname === '/twiml') {
      await readBody(req); // drain Twilio's form POST
      res.writeHead(200, { 'Content-Type': 'text/xml; charset=utf-8' });
      return res.end(twiml(req));
    }
    if (url.pathname === '/api/chat' && req.method === 'POST') {
      const { message = '', sessionId = 'web' } = await readBody(req);
      const session = getSession(String(sessionId));
      const r = await reply(session, String(message).slice(0, 1000));
      return sendJson(res, 200, { reply: r.text, end: r.end, source: r.source, state: publicState(session) });
    }
    if (url.pathname === '/api/dtmf' && req.method === 'POST') {
      const { digit = '', sessionId = 'web' } = await readBody(req);
      const session = getSession(String(sessionId));
      const r = dtmfReply(session, String(digit).slice(0, 1));
      return sendJson(res, 200, { reply: r.text, end: r.end, source: 'dtmf', state: publicState(session) });
    }
    if (url.pathname === '/api/reset' && req.method === 'POST') {
      const { sessionId = 'web' } = await readBody(req);
      sessions.delete(String(sessionId));
      return sendJson(res, 200, { ok: true, greeting: NPC.greeting });
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: 'internal error' });
  }
});

// --- Twilio ConversationRelay WebSocket protocol ---
// In:  setup {callSid, from, to, customParameters}
//      prompt {voicePrompt, lang, last}   interrupt {utteranceUntilInterrupt}
//      dtmf {digit}                       error {description}
// Out: text {token, last, interruptible}  end {handoffData}
server.on('upgrade', (req, socket) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname !== '/relay' || !isUpgrade(req)) { socket.destroy(); return; }
  acceptUpgrade(req, socket, (conn) => {
    let session = null;
    let speaking = false;
    const sendText = (token, last) =>
      conn.send(JSON.stringify({ type: 'text', token, last, interruptible: true }));

    conn.on('message', async (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      console.log('[relay]', msg.type, msg.voicePrompt || msg.digit || msg.callSid || '');

      if (msg.type === 'setup') {
        session = getSession(msg.callSid || msg.sessionId || `call-${Date.now()}`);
        if (msg.customParameters) session.customParameters = msg.customParameters;
        // welcomeGreeting in TwiML already spoke; nothing to send yet.
      } else if (msg.type === 'prompt') {
        if (msg.last === false) return; // wait for the final transcript
        session = session || getSession('relay-anon');
        speaking = true;
        // Stream LLM chunks sentence-ish so TTS starts fast; rules send once.
        let pending = '';
        const r = await reply(session, msg.voicePrompt || '', (chunk) => {
          pending += chunk;
          if (/[.!?。！？]\s*$/.test(pending) || pending.length > 120) {
            sendText(pending, false); pending = '';
          }
        });
        if (pending) sendText(pending, false);
        sendText('', true); // final token: turn complete, flush TTS
        speaking = false;
        if (r.end) conn.send(JSON.stringify({ type: 'end', handoffData: JSON.stringify({ quest: session.quest }) }));
      } else if (msg.type === 'interrupt') {
        // Caller barged in: stop treating the last turn as delivered.
        speaking = false;
        console.log('[relay] interrupted after:', msg.utteranceUntilInterrupt || '');
      } else if (msg.type === 'dtmf') {
        session = session || getSession('relay-anon');
        const r = dtmfReply(session, String(msg.digit || ''));
        sendText(r.text, true);
      } else if (msg.type === 'error') {
        console.error('[relay] Twilio error:', msg.description || msg);
      }
    });
    conn.on('close', () => console.log('[relay] call ended, speaking was', speaking));
  });
});

server.listen(PORT, () => {
  console.log(`🌸 Call the Village Elder on http://localhost:${PORT}`);
  console.log(`   Web demo:  http://localhost:${PORT}/`);
  console.log(`   TwiML:     http://localhost:${PORT}/twiml`);
  console.log(`   Relay WS:  ws://localhost:${PORT}/relay`);
  console.log(`   Brain:     ${llmEnabled() ? 'LLM ' + llmConfig().model : 'rule-based fallback (set LLM_API_KEY for LLM)'}`);
});
