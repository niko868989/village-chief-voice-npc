// End-to-end simulation: boots the server, then plays a full phone call
// over the real ConversationRelay WebSocket protocol + checks HTTP routes.
// Run: npm test   (no Twilio account, no LLM key needed)
import { spawn } from 'node:child_process';

const PORT = 3199;
const base = `http://localhost:${PORT}`;
const server = spawn('node', ['server.js'], {
  env: { ...process.env, PORT: String(PORT), LLM_API_KEY: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let passed = 0, failed = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
  ok ? passed++ : failed++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(base + '/health')).ok) break; } catch {}
    await sleep(100);
  }
  const health = await (await fetch(base + '/health')).json();
  check('GET /health', health.ok === true, `brain=${health.brain}`);

  const home = await (await fetch(base + '/')).text();
  check('GET / web demo', home.includes('Call the Village Elder'));

  const twiml = await (await fetch(base + '/twiml', { method: 'POST', body: 'CallSid=CAtest' })).text();
  check('POST /twiml has ConversationRelay', twiml.includes('<ConversationRelay') && twiml.includes('/relay'));
  check('TwiML welcomeGreeting + dtmfDetection', twiml.includes('welcomeGreeting') && twiml.includes('dtmfDetection="true"'));

  const chat = async (message) => (await fetch(base + '/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, sessionId: 'test-web' }),
  })).json();
  let r = await chat('Hello! My name is Alex');
  check('web chat remembers name', r.reply.includes('Alex') && r.state.name === 'Alex', r.reply.slice(0, 60));
  r = await chat('Give me a quest');
  check('web chat offers quest', r.state.quest === 'offered');
  r = await chat('Yes, I will fetch it');
  check('web chat quest accepted', r.state.quest === 'accepted');
  r = await chat('I found the moonpetal!');
  check('web chat quest complete + inventory', r.state.quest === 'done' && r.state.inventory.includes('moonpetal'));
  r = await chat('你好，我想了解一下村子');
  check('web chat Chinese reply', /[\u4e00-\u9fff]/.test(r.reply), r.reply.slice(0, 40));

  // --- Simulated Twilio call over WebSocket ---
  const ws = new WebSocket(`ws://localhost:${PORT}/relay`);
  const inbox = [];
  ws.onmessage = (e) => inbox.push(JSON.parse(e.data));
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  check('WS /relay connects', true);

  const turn = async (msg, waitMs = 600) => {
    const before = inbox.length;
    ws.send(JSON.stringify(msg));
    await sleep(waitMs);
    return inbox.slice(before);
  };
  await turn({ type: 'setup', callSid: 'CA-sim-1', from: '+15551234567', to: '+15557654321',
               customParameters: { npc: 'old-bamboo' } }, 200);
  let msgs = await turn({ type: 'prompt', voicePrompt: 'Hello, my name is Mei', last: true });
  let text = msgs.filter((m) => m.type === 'text').map((m) => m.token).join('');
  check('relay prompt -> text tokens', text.includes('Mei'), text.slice(0, 60));
  check('relay final token last=true', msgs.at(-1)?.type === 'text' && msgs.at(-1)?.last === true);

  msgs = await turn({ type: 'prompt', voicePrompt: 'Who is Wanwan?', last: true });
  text = msgs.filter((m) => m.type === 'text').map((m) => m.token).join('');
  check('relay Wanwan quest hook', /Wanwan|moonpetal/i.test(text));

  msgs = await turn({ type: 'dtmf', digit: '1' });
  text = msgs.filter((m) => m.type === 'text').map((m) => m.token).join('');
  check('relay DTMF 1 reply', text.length > 10, text.slice(0, 60));

  msgs = await turn({ type: 'interrupt', utteranceUntilInterrupt: 'Wait—', durationUntilInterruptMs: 800 }, 200);
  check('relay interrupt handled (no crash)', true);

  msgs = await turn({ type: 'prompt', voicePrompt: 'Goodbye!', last: true });
  check('relay goodbye -> end message', msgs.some((m) => m.type === 'end'));
  ws.close();
} catch (err) {
  check('simulation completed without exception', false, err.message);
} finally {
  server.kill();
  console.log(`\nResult: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
