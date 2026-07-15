import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { env } from './env.ts';

/**
 * Token + proxy server (Hono, :8787).
 *
 * Purpose: API keys live ONLY here. The browser gets short-lived AssemblyAI
 * temp tokens and a same-origin SSE passthrough for the Anthropic Messages
 * API. The Vite dev server proxies /api → :8787.
 */
const app = new Hono();

const CLAUDE_MODEL_ALLOWLIST = ['claude-opus-4-8', 'claude-sonnet-5'] as const;

// POST /api/assemblyai-token → { token, expiresInSeconds }
// Live-wire note: the plan said the upstream mint is a POST, but the live
// AssemblyAI v3 endpoint returns 405 for POST — it is a GET (verified
// 2026-07-15). The client-facing contract stays POST; only the upstream
// method differs, isolated here.
app.post('/api/assemblyai-token', async (c) => {
  const expiresInSeconds = 60;
  const res = await fetch(
    `https://streaming.assemblyai.com/v3/token?expires_in_seconds=${expiresInSeconds}`,
    {
      method: 'GET',
      headers: { Authorization: env.ASSEMBLYAI_API_KEY },
    },
  );
  if (!res.ok) {
    const detail = await res.text();
    console.error(`[assemblyai-token] mint failed: ${res.status}`);
    return c.json({ error: 'token mint failed', status: res.status, detail }, 502);
  }
  const body = (await res.json()) as { token?: string; expires_in_seconds?: number };
  if (!body.token) {
    return c.json({ error: 'token mint returned no token' }, 502);
  }
  return c.json({
    token: body.token,
    expiresInSeconds: body.expires_in_seconds ?? expiresInSeconds,
  });
});

// POST /api/speechmatics-token → { token, expiresInSeconds }
// Mints a short-lived Speechmatics realtime JWT (AIV-25 bake-off). Verified
// live 2026-07-15: POST https://mp.speechmatics.com/v1/api_keys?type=rt with
// Authorization: Bearer <long-lived key> and body {"ttl":60} returns 201
// { apikey_id, key_value }; the JWT goes on the WS URL as ?jwt=<key_value>.
app.post('/api/speechmatics-token', async (c) => {
  if (!env.SPEECHMATICS_API_KEY) {
    return c.json({ error: 'SPEECHMATICS_API_KEY not configured' }, 503);
  }
  const ttl = 60;
  const res = await fetch('https://mp.speechmatics.com/v1/api_keys?type=rt', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.SPEECHMATICS_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ttl }),
  });
  if (!res.ok) {
    const detail = await res.text();
    console.error(`[speechmatics-token] mint failed: ${res.status}`);
    return c.json({ error: 'token mint failed', status: res.status, detail }, 502);
  }
  const body = (await res.json()) as { key_value?: string };
  if (!body.key_value) {
    return c.json({ error: 'token mint returned no key_value' }, 502);
  }
  return c.json({ token: body.key_value, expiresInSeconds: ttl });
});

// POST /api/claude → SSE passthrough of the Anthropic Messages API.
// The client assembles the full prompt (prompts aren't secret; keys are).
// We validate the model allowlist and force stream:true, but otherwise pipe
// the request body verbatim so cache_control byte-stability is preserved.
app.post('/api/claude', async (c) => {
  const raw = await c.req.text();
  let parsed: { model?: unknown; stream?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch {
    return c.json({ error: 'invalid JSON body' }, 400);
  }
  const model = parsed.model;
  if (typeof model !== 'string' || !(CLAUDE_MODEL_ALLOWLIST as readonly string[]).includes(model)) {
    return c.json(
      { error: `model must be one of: ${CLAUDE_MODEL_ALLOWLIST.join(', ')}` },
      400,
    );
  }
  if (parsed.stream !== true) {
    return c.json({ error: 'stream must be true' }, 400);
  }

  console.log(`[claude] model=${model}`); // per-request model log (AIV-21 acceptance)

  const upstream = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: raw, // verbatim — never mutate (byte-stability for prompt caching)
  });

  if (!upstream.ok || !upstream.body) {
    const detail = await upstream.text();
    console.error(`[claude] upstream error: ${upstream.status}`);
    return c.json({ error: 'anthropic error', status: upstream.status, detail }, 502);
  }

  // Pipe the SSE body verbatim.
  return new Response(upstream.body, {
    status: 200,
    headers: {
      'content-type': upstream.headers.get('content-type') ?? 'text/event-stream',
      'cache-control': 'no-cache',
    },
  });
});

const port = Number(process.env.PORT ?? 8787);
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`AIVoice server listening on http://localhost:${info.port}`);
});
