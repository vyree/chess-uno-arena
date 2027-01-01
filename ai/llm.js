'use strict';
/**
 * Pluggable LLM hook for the Arona agent (Sensei, P2, 2026-11-06).
 * Default provider: 'scripted' — no network, no quota: the agent uses
 * persona.js directly (think() resolves null).
 * When AI_LLM_URL + AI_LLM_KEY are set, provider 'openai' posts an
 * OpenAI-compatible chat-completions request and returns the reply
 * text. Any failure or timeout falls back to scripted (null) — the
 * game never waits on the LLM.
 * Optional second tier (Sensei, 2026-11-06): AI_LLM_FALLBACK_URL +
 * AI_LLM_FALLBACK_KEY + AI_LLM_FALLBACK_MODEL (e.g. OpenAI) — tried
 * only when the primary fails, so a Crown AI outage no longer means
 * scripted-only chat. Unset = today's behaviour.
 */
const http = require('http');
const https = require('https');

function createLlm() {
  const url = process.env.AI_LLM_URL || null;
  const key = process.env.AI_LLM_KEY || null;
  const model = process.env.AI_LLM_MODEL || 'arona';
  const fbUrl = process.env.AI_LLM_FALLBACK_URL || null;
  const fbKey = process.env.AI_LLM_FALLBACK_KEY || null;
  const fbModel = process.env.AI_LLM_FALLBACK_MODEL || null;
  if (!url || !key) return { provider: 'scripted', think: async () => null };
  const primary = { url, key, model };
  const fallback = (fbUrl && fbKey && fbModel)
    ? { url: fbUrl, key: fbKey, model: fbModel } : null;
  return { provider: 'openai', think: (messages) => openAiThink(primary, fallback, messages) };
}

async function openAiThink(primary, fallback, messages) {
  const reply = await tryOnce(primary, messages);
  if (reply) return reply;
  if (!fallback) return null;
  console.warn('[arona-ai] LLM utama gagal, coba fallback');
  return tryOnce(fallback, messages);
}

function tryOnce(cfg, messages) {
  return new Promise((resolve) => {
    const started = Date.now();
    // 2026-11-06: max_tokens 1000, not 120 — Crown AI's GLM-5.3-Flash is
    // a reasoning model: it spends ~105 tokens on chain-of-thought
    // before answering (and more with the full persona prompt), so a
    // small cap cut the reply off with EMPTY content (finish_reason
    // 'length') and the agent always fell back to the scripted lines.
    // Timeout 20s (not 8s): a long reasoning chain takes >8s to
    // generate, and the non-streaming response only arrives when the
    // whole completion is done, so the socket would idle-timeout first.
    const body = JSON.stringify({ model: cfg.model, messages, temperature: 0.9, max_tokens: 1000 });
    let u;
    try { u = new URL(cfg.url); } catch { resolve(null); return; }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + cfg.key,
        'Content-Length': Buffer.byteLength(body),
      },
      timeout: 20000,
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        try {
          const j = JSON.parse(data);
          const text = j && j.choices && j.choices[0] && j.choices[0].message
            && j.choices[0].message.content;
          if (typeof text !== 'string' || !text.trim()) {
            // Empty content (e.g. finish_reason 'length' on a reasoning
            // model) or an error body (e.g. Crown AI 503 'service
            // unavailable') — log the cause so a silent fallback is
            // diagnosable from the Fly logs.
            const cause = (j && j.error && j.error.message)
              || ('HTTP ' + res.statusCode);
            console.warn('[arona-ai] LLM returned no usable text (' + cause + ')');
            resolve(null); return;
          }
          const clean = text.trim().slice(0, 200);
          // Success log: proves the LLM (not the scripted bank) answered,
          // with latency — the 6 Nov doubt ("yakin LLM-nya jalan?") had
          // no log line to check against.
          console.log('[arona-ai] LLM reply in ' + (Date.now() - started) + 'ms (' + clean.length + ' chars)');
          resolve(clean);
        } catch { resolve(null); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.write(body);
    req.end();
  });
}

module.exports = { createLlm };
