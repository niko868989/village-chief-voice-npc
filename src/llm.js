// OpenAI-compatible LLM client (streaming). Works with OpenAI, DeepSeek,
// Qwen/DashScope compatible mode, Moonshot, OpenRouter, local Ollama, etc.
// Configuration is environment-only — no keys in code, ever.
import { SYSTEM_PROMPT, ruleReply } from './npc.js';

export function llmConfig() {
  return {
    apiKey: process.env.LLM_API_KEY || '',
    baseURL: (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
    model: process.env.LLM_MODEL || 'gpt-4o-mini',
  };
}
export const llmEnabled = () => Boolean(llmConfig().apiKey);

function messagesFor(session, userText) {
  const state = `[Village ledger — caller name: ${session.name || 'unknown'}; quest state: ${session.quest}; inventory: ${session.inventory.join(', ') || 'empty'}; turn: ${session.turns + 1}. Keep the story consistent with this.]`;
  return [
    { role: 'system', content: SYSTEM_PROMPT + '\n' + state },
    ...session.history.slice(-12),
    { role: 'user', content: userText },
  ];
}

// Yields text chunks as they stream. Throws on any failure so callers can
// fall back to the rule brain mid-call without dropping the conversation.
export async function* streamReply(session, userText) {
  const { apiKey, baseURL, model } = llmConfig();
  const res = await fetch(`${baseURL}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages: messagesFor(session, userText), stream: true, temperature: 0.8, max_tokens: 220 }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok || !res.body) throw new Error(`LLM HTTP ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const data = t.slice(5).trim();
      if (data === '[DONE]') return;
      try {
        const delta = JSON.parse(data)?.choices?.[0]?.delta?.content;
        if (delta) yield delta;
      } catch { /* partial JSON line — skip */ }
    }
  }
}

// One entry point for both phone and web: try LLM, else rules.
// onChunk(text) is called per streamed chunk (for ConversationRelay TTS).
// Returns { text, end, source: 'llm' | 'rules' }.
export async function reply(session, userText, onChunk) {
  session.turns++;
  if (llmEnabled()) {
    try {
      let full = '';
      for await (const chunk of streamReply(session, userText)) {
        full += chunk;
        if (onChunk) onChunk(chunk);
      }
      if (full.trim()) {
        session.history.push({ role: 'user', content: userText }, { role: 'assistant', content: full });
        const end = /\b(goodbye|farewell)\b/i.test(userText) || /再见|拜拜/.test(userText);
        return { text: full.trim(), end, source: 'llm' };
      }
      throw new Error('empty LLM reply');
    } catch (err) {
      console.error('[llm] falling back to rules:', err.message);
      session.turns--; // ruleReply counts the turn itself
    }
  } else {
    session.turns--;
  }
  const r = ruleReply(session, userText);
  if (onChunk) onChunk(r.text);
  session.history.push({ role: 'user', content: userText }, { role: 'assistant', content: r.text });
  return { ...r, source: 'rules' };
}
