// Free AI models, through their OpenAI-style "chat completions" endpoints.
// Keys come from environment variables (the server's .env), never from the database or the pages.
// Providers are tried in the order set in Admin → AI grading; when one fails, is rate-limited or answers
// with something that isn't the JSON we asked for, the next one is tried.
const { getSettings, saveSettings } = require('./settings');

const PROVIDERS = {
  gemini: {
    label: 'Google Gemini',
    url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    modelsUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/models',
    keyEnv: 'GEMINI_API_KEY',
    defaultModel: 'gemini-3.5-flash-lite',
    jsonMode: true,
    getKey: 'https://aistudio.google.com/apikey',
  },
  nvidia: {
    label: 'NVIDIA',
    url: 'https://integrate.api.nvidia.com/v1/chat/completions',
    modelsUrl: 'https://integrate.api.nvidia.com/v1/models',
    keyEnv: 'NVIDIA_API_KEY',
    defaultModel: 'auto',
    jsonMode: false,
    getKey: 'https://build.nvidia.com',
  },
  groq: {
    label: 'Groq',
    url: 'https://api.groq.com/openai/v1/chat/completions',
    modelsUrl: 'https://api.groq.com/openai/v1/models',
    keyEnv: 'GROQ_API_KEY',
    defaultModel: 'openai/gpt-oss-120b',
    jsonMode: true,
    getKey: 'https://console.groq.com/keys',
  },
  openrouter: {
    label: 'OpenRouter (free models)',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    modelsUrl: 'https://openrouter.ai/api/v1/models',
    keyEnv: 'OPENROUTER_API_KEY',
    defaultModel: 'auto',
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
  constructor(message, { retryAfter, modelGone, noJsonMode, restingUntil } = {}) {
    super(message); this.retryAfter = retryAfter; this.modelGone = modelGone; this.noJsonMode = noJsonMode; this.restingUntil = restingUntil;
  }
}

// ───────── Finding a working free model ─────────
// Providers rename and retire models often (in Dec 2026 all four defaults stopped working within months). When a provider
// says a model is gone, the site asks the provider for its current model list, picks the best free chat model, saves it in
// the settings (AI grading page) and tries again. 'auto' as a model name means "pick one now".

const NOT_CHAT = /(embed|whisper|tts|speech|audio|transcri|guard|safety|moderation|rerank|retriev|reward|imagen|image|veo|vision|-vl\b|ocr|parse|clip|aqa|learnlm|robotics|computer-use|live|realtime|lyria|banana|pii|detect|classif|decider|translat|nemoretriever|cosmos|riva|parakeet|canary|bge|e5-|kosmos|fuyu|deplot|neva|vila|paligemma|codegemma|starcoder|coder|-code\b|math|bio|chem|medical|nv-|sdxl|flux|stable|sana)/i;

/** The model a provider's error message suggests (e.g. Google: "Please update your code to use models/gemini-3.5-flash-lite"). */
function suggested(message) {
  const m = /use (?:models\/)?([a-z0-9][\w.\-:/]*?)(?=[\s,'"]|$| for| instead)/i.exec(String(message || ''));
  return m && /\d/.test(m[1]) ? m[1].replace(/^models\//, '') : null;
}

const sizeOf = (id) => { const m = /(\d+(?:\.\d+)?)b(?![a-z])/i.exec(id); return m ? Number(m[1]) : 0; };
const versionOf = (id) => { const m = /(\d+(?:\.\d+)?)/.exec(id); return m ? Number(m[1]) : 0; };

/** Picks the best model from a provider's list ([{ id, free }]). Returns null when nothing suits. */
function pickModel(providerId, models, avoid) {
  const bad = new Set([].concat(avoid || []).filter(Boolean).map((x) => String(x).toLowerCase()));
  let list = models.map((m) => ({ ...m, id: String(m.id).replace(/^models\//, '') }))
    .filter((m) => m.id && !bad.has(m.id.toLowerCase()) && !NOT_CHAT.test(m.id));
  let score;
  if (providerId === 'gemini') {
    list = list.filter((m) => /^gemini-\d/.test(m.id) && /flash/.test(m.id));
    // flash-lite has the largest free limits; previews and experiments may vanish
    score = (m) => versionOf(m.id) * 10 + (/flash-lite/.test(m.id) ? 3 : 2) - (/preview|exp|latest|thinking/.test(m.id) ? 6 : 0) - (/-\d{3,}$/.test(m.id) ? 1 : 0);
  } else {
    if (providerId === 'openrouter') list = list.filter((m) => m.free);
    score = (m) => Math.min(sizeOf(m.id), 700) / 10 + (/gpt-oss-120b/.test(m.id) ? 30 : 0) + (/instruct|chat|nemotron|llama|qwen|deepseek|mistral|gpt-oss|gemma|kimi|glm/i.test(m.id) ? 5 : 0)
      - (/preview|beta|alpha|exp/i.test(m.id) ? 4 : 0) - (/mini|nano|tiny|small|lite|instant|\b[1-8](\.\d)?b\b/i.test(m.id) ? 8 : 0);
  }
  list.sort((a, b) => score(b) - score(a));
  return list.length ? list[0].id : null;
}

/** Asks the provider which models it offers now. */
async function listModels(p) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const res = await fetch(p.modelsUrl, { headers: { Authorization: 'Bearer ' + process.env[p.keyEnv] }, signal: ctl.signal });
    if (!res.ok) return [];
    const j = await res.json();
    return (Array.isArray(j.data) ? j.data : Array.isArray(j.models) ? j.models : []).map((m) => ({
      id: m.id || m.name,
      free: /:free$/.test(m.id || '') || (m.pricing ? Number(m.pricing.prompt) === 0 && Number(m.pricing.completion) === 0 : false),
      active: m.active !== false,
    })).filter((m) => m.active);
  } catch (e) { return []; } finally { clearTimeout(timer); }
}

const switched = new Map(); // provider → { from, to, at } (shown on the AI grading page)

/** A new model for p after `failed` stopped working (or for 'auto'); saved in the settings. */
async function findModel(p, failed, message) {
  const models = await listModels(p);
  const ids = new Set(models.map((m) => String(m.id).replace(/^models\//, '')));
  let next = suggested(message);
  if (next && (ids.size && !ids.has(next))) next = null;
  if (next && p.id === 'openrouter' && !models.find((m) => m.id === next && m.free)) next = null;
  if (!next || next === failed) next = pickModel(p.id, models, [failed]);
  if (!next) return null;
  const s = await getSettings();
  await saveSettings({ aiModels: { ...(s.aiModels || {}), [p.id]: next } });
  switched.set(p.id, { from: failed, to: next, at: new Date() });
  console.log(`AI: ${p.label} model ${failed} is not available; switched to ${next}`);
  return next;
}

async function callOne(p, messages, maxTokens) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    // "Thinking" models (gpt-oss) spend part of max_tokens on reasoning: think briefly and leave room for the answer
    const thinking = /gpt-oss|nemotron-3|deepseek-r|qwq|reason/i.test(p.model);
    const body = { model: p.model, messages, temperature: 0, max_tokens: thinking ? maxTokens + 4000 : maxTokens };
    if (thinking && p.id === 'groq') body.reasoning_effort = 'low';
    if (p.jsonMode) body.response_format = { type: 'json_object' };
    const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env[p.keyEnv] };
    if (p.id === 'openrouter') { headers['X-Title'] = 'Law Reviewer'; }
    const res = await fetch(p.url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctl.signal });
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 300);
      try { const j = JSON.parse(text); msg = (j.error && (j.error.message || j.error)) || j.detail || msg; } catch (e) { /* plain text */ }
      const ra = Number(res.headers.get('retry-after'));
      msg = String(msg);
      const modelGone = [400, 403, 404, 410, 422].includes(res.status) && /model/i.test(msg) &&
        /(not found|does not exist|no longer|end of life|decommission|deprecat|unavailable|not available|invalid model|not supported|unknown model|retired|discontinued|paid version)/i.test(msg);
      const noJsonMode = res.status === 400 && /response_format|json_object|json mode/i.test(msg);
      throw new AiError(`${res.status}: ${msg.slice(0, 300)}`, { retryAfter: res.status === 429 ? (Number.isFinite(ra) && ra > 0 ? ra : 60) : 0, modelGone, noJsonMode });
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
  let allResting = true; // every provider is at its limit (then the caller can wait and try again)
  for (const p of list) {
    if (!only && (cooling.get(p.id) || 0) > Date.now()) { problems.push(p.label + ': resting after a rate limit'); continue; }
    try {
      if (p.model === 'auto') p.model = (await findModel(p, 'auto', '')) || p.model;
      let data;
      try {
        data = await callOne(p, messages, maxTokens);
      } catch (e) {
        if (e.noJsonMode && p.jsonMode) { p.jsonMode = false; data = await callOne(p, messages, maxTokens); }
        else if (e.modelGone) {
          const next = await findModel(p, p.model, e.message);
          if (!next) throw e;
          p.model = next;
          try { data = await callOne(p, messages, maxTokens); } catch (e2) {
            if (!e2.noJsonMode) throw e2;
            p.jsonMode = false; data = await callOne(p, messages, maxTokens);
          }
        } else throw e;
      }
      if (validate) validate(data);
      lastError.delete(p.id);
      return { data, provider: p.id, model: p.model };
    } catch (e) {
      if (e.retryAfter) cooling.set(p.id, Date.now() + Math.min(e.retryAfter, 600) * 1000);
      else allResting = false;
      lastError.set(p.id, { at: new Date(), message: e.message });
      problems.push(p.label + ': ' + e.message);
    }
  }
  const restingUntil = allResting && !only ? new Date(Math.min(...list.map((p) => cooling.get(p.id) || Date.now()))) : undefined;
  throw new AiError(problems.join(' | '), { restingUntil });
}

function status() {
  return Object.keys(PROVIDERS).map((id) => ({
    id, coolingUntil: (cooling.get(id) || 0) > Date.now() ? new Date(cooling.get(id)) : null, lastError: lastError.get(id) || null,
    switched: switched.get(id) || null,
  }));
}

module.exports = { PROVIDERS, providerList, chatJson, parseJsonReply, status, AiError, pickModel, suggested, listModels, findModel, setMock: (fn) => { mock = fn; } };
