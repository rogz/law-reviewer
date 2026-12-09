// Free AI models, through their OpenAI-style "chat completions" endpoints.
// Keys come from environment variables (the server's .env), never from the database or the pages.
// Providers are tried in the order set in Admin → AI grading; when one fails, is rate-limited or answers
// with something that isn't the JSON we asked for, the next one is tried.
const { getSettings } = require('./settings');

const PROVIDERS = {
  gemini: {
    label: 'Google Gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    keyEnv: 'GEMINI_API_KEY',
    defaultModel: 'gemini-2.5-flash',
    jsonMode: true,
    getKey: 'https://aistudio.google.com/apikey',
  },
  nvidia: {
    label: 'NVIDIA',
    url: 'https://integrate.api.nvidia.com/v1/chat/completions',
    keyEnv: 'NVIDIA_API_KEY',
    defaultModel: 'meta/llama-3.3-70b-instruct',
    jsonMode: false,
    getKey: 'https://build.nvidia.com',
  },
  groq: {
    label: 'Groq',
    url: 'https://api.groq.com/openai/v1/chat/completions',
    keyEnv: 'GROQ_API_KEY',
    defaultModel: 'llama-3.3-70b-versatile',
    jsonMode: true,
    getKey: 'https://console.groq.com/keys',
  },
  openrouter: {
    label: 'OpenRouter (free models)',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    keyEnv: 'OPENROUTER_API_KEY',
    defaultModel: 'meta-llama/llama-3.3-70b-instruct:free',
    jsonMode: false,
    getKey: 'https://openrouter.ai/keys',
  },
};

const TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 90000);
const cooling = new Map(); // provider → time until which it is skipped (after a rate limit)
const lastError = new Map(); // provider → { at, message }
let mock = null; // tests: a function (messages, purpose) → object

const hasKey = (p) => !!process.env[PROVIDERS[p].keyEnv];

async function providerList() {
  const s = await getSettings();
  const order = (Array.isArray(s.aiOrder) ? s.aiOrder : []).filter((p) => PROVIDERS[p]);
  for (const p of Object.keys(PROVIDERS)) if (!order.includes(p)) order.push(p);
  return order.map((p) => ({ id: p, ...PROVIDERS[p], model: (s.aiModels && s.aiModels[p]) || PROVIDERS[p].defaultModel, configured: hasKey(p) }));
}

/** Takes the JSON object out of a model's reply (it may be wrapped in ``` fences or have words around it). */
function parseJsonReply(text) {
  let t = String(text || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { return JSON.parse(t); } catch (e) { /* look for the outermost braces */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { /* not JSON */ } }
  return null;
}

class AiError extends Error {
  constructor(message, { retryAfter } = {}) { super(message); this.retryAfter = retryAfter; }
}

async function callOne(p, messages, maxTokens) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const body = { model: p.model, messages, temperature: 0, max_tokens: maxTokens };
    if (p.jsonMode) body.response_format = { type: 'json_object' };
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env[p.keyEnv] };
    if (p.id === 'openrouter') { headers['X-Title'] = 'Law Reviewer'; }
    const res = await fetch(p.url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctl.signal });
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 300);
      try { const j = JSON.parse(text); msg = (j.error && (j.error.message || j.error)) || j.detail || msg; } catch (e) { /* plain text */ }
      const ra = Number(res.headers.get('retry-after'));
      throw new AiError(`${res.status}: ${String(msg).slice(0, 300)}`, { retryAfter: res.status === 429 ? (Number.isFinite(ra) && ra > 0 ? ra : 60) : 0 });
    }
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new AiError('The reply was not readable.'); }
    const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    const obj = parseJsonReply(content);
    if (!obj || typeof obj !== 'object') throw new AiError('The model did not answer in the requested format.');
    return obj;
  } catch (e) {
    if (e.name === 'AbortError') throw new AiError('No answer within ' + Math.round(TIMEOUT_MS / 1000) + ' seconds.');
    if (e instanceof AiError) throw e;
    throw new AiError('Could not reach the provider: ' + e.message);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends a chat to the first provider that works and returns { data, provider, model }.
 * validate(data) may throw to reject a reply (then the next provider is tried).
 * only: a provider id to use just that one (the "Test" button).
 */
async function chatJson(messages, { maxTokens = 2500, validate, only } = {}) {
  if (mock) {
    const data = await mock(messages);
    if (validate) validate(data);
    return { data, provider: 'mock', model: 'mock' };
  }
  const list = (await providerList()).filter((p) => p.configured && (!only || p.id === only));
  if (!list.length) throw new AiError(only ? 'No key is set for ' + PROVIDERS[only].label + '.' : 'No AI provider is set up yet: add at least one API key to the server settings (.env).');
  const problems = [];
  for (const p of list) {
    if (!only && (cooling.get(p.id) || 0) > Date.now()) { problems.push(p.label + ': resting after a rate limit'); continue; }
    try {
      const data = await callOne(p, messages, maxTokens);
      if (validate) validate(data);
      lastError.delete(p.id);
      return { data, provider: p.id, model: p.model };
    } catch (e) {
      if (e.retryAfter) cooling.set(p.id, Date.now() + Math.min(e.retryAfter, 600) * 1000);
      lastError.set(p.id, { at: new Date(), message: e.message });
      problems.push(p.label + ': ' + e.message);
    }
  }
  throw new AiError(problems.join(' | '));
}

function status() {
  return Object.keys(PROVIDERS).map((id) => ({
    id, coolingUntil: (cooling.get(id) || 0) > Date.now() ? new Date(cooling.get(id)) : null, lastError: lastError.get(id) || null,
  }));
}

module.exports = { PROVIDERS, providerList, chatJson, parseJsonReply, status, AiError, setMock: (fn) => { mock = fn; } };
