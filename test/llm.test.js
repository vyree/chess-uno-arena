'use strict';
// LLM hook tests (Sensei, 2026-11-06): the primary (Crown AI) + the
// optional OpenAI fallback, against local mock HTTP servers — no
// network, no quota. createLlm() reads env at call time, so each test
// sets its own endpoints.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createLlm } = require('../ai/llm');

const PRIMARY_REPLY = { choices: [{ message: { content: 'Jawaban utama~' } }] };
const FALLBACK_REPLY = { choices: [{ message: { content: 'Jawaban fallback~' } }] };
const EMPTY_REPLY = { choices: [{ message: { content: '' } }] };
const ERROR_BODY = { error: { message: 'The service is temporarily unavailable.' } };

let primaryMode = 'ok'; // 'ok' | '503' | 'empty'
let fallbackCalls = 0;
let primary;
let fallback;
let primaryPort;
let fallbackPort;

function handler(kind) {
  return (req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (kind === 'fallback') {
        fallbackCalls++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(FALLBACK_REPLY));
        return;
      }
      if (primaryMode === '503') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(ERROR_BODY));
      } else if (primaryMode === 'empty') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(EMPTY_REPLY));
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(PRIMARY_REPLY));
      }
    });
  };
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

before(async () => {
  primary = http.createServer(handler('primary'));
  fallback = http.createServer(handler('fallback'));
  primaryPort = await listen(primary);
  fallbackPort = await listen(fallback);
});

after(async () => {
  await new Promise((r) => primary.close(r));
  await new Promise((r) => fallback.close(r));
});

function makeLlm(withFallback) {
  process.env.AI_LLM_URL = `http://127.0.0.1:${primaryPort}/v1/chat/completions`;
  process.env.AI_LLM_KEY = 'test-key';
  process.env.AI_LLM_MODEL = 'test-model';
  if (withFallback) {
    process.env.AI_LLM_FALLBACK_URL = `http://127.0.0.1:${fallbackPort}/v1/chat/completions`;
    process.env.AI_LLM_FALLBACK_KEY = 'fb-key';
    process.env.AI_LLM_FALLBACK_MODEL = 'fb-model';
  } else {
    delete process.env.AI_LLM_FALLBACK_URL;
    delete process.env.AI_LLM_FALLBACK_KEY;
    delete process.env.AI_LLM_FALLBACK_MODEL;
  }
  return createLlm();
}

const MSGS = [{ role: 'user', content: 'hai' }];

test('LLM: primary ok -> jawabannya dipakai, fallback tidak dipanggil', async () => {
  primaryMode = 'ok'; fallbackCalls = 0;
  const llm = makeLlm(true);
  assert.equal(llm.provider, 'openai');
  assert.equal(await llm.think(MSGS), 'Jawaban utama~');
  assert.equal(fallbackCalls, 0);
});

test('LLM: primary 503 -> fallback menjawab', async () => {
  primaryMode = '503'; fallbackCalls = 0;
  const llm = makeLlm(true);
  assert.equal(await llm.think(MSGS), 'Jawaban fallback~');
  assert.equal(fallbackCalls, 1);
});

test('LLM: primary kosong -> fallback menjawab', async () => {
  primaryMode = 'empty'; fallbackCalls = 0;
  const llm = makeLlm(true);
  assert.equal(await llm.think(MSGS), 'Jawaban fallback~');
  assert.equal(fallbackCalls, 1);
});

test('LLM: primary 503 tanpa fallback -> null (scripted)', async () => {
  primaryMode = '503'; fallbackCalls = 0;
  const llm = makeLlm(false);
  assert.equal(await llm.think(MSGS), null);
  assert.equal(fallbackCalls, 0);
});

test('LLM: tanpa env -> scripted, think null', async () => {
  delete process.env.AI_LLM_URL;
  delete process.env.AI_LLM_KEY;
  const llm = createLlm();
  assert.equal(llm.provider, 'scripted');
  assert.equal(await llm.think(MSGS), null);
});
