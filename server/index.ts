import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { env } from './env.ts';
import {
  createRateLimiter,
  effectiveHost,
  isOriginAllowed,
  validateWavHeader,
  MAX_JSON_BODY_BYTES,
  MAX_REPAIR_FILE_BYTES,
  MAX_REPAIR_REQUEST_BYTES,
  type RateLimiter,
} from './security.ts';

/**
 * Token + proxy server (Hono, :8787).
 *
 * Purpose: API keys live ONLY here. The browser gets short-lived AssemblyAI
 * temp tokens and a same-origin SSE passthrough for the Anthropic Messages
 * API. The Vite dev server proxies /api → :8787.
 *
 * Hardening (review fix — PoC posture, see README "Security posture"):
 * every /api/* request passes a same-origin Origin/Referer check (plus the
 * ALLOWED_ORIGINS env allowlist), an in-memory per-IP token-bucket rate
 * limit, and a body-size cap. Production would need real auth on top.
 */

const CLAUDE_MODEL_ALLOWLIST = ['claude-opus-4-8', 'claude-sonnet-5'] as const;

/** Upstream ElevenLabs call budget: ~30 min audio transcribes well within this. */
const REPAIR_UPSTREAM_TIMEOUT_MS = 300_000;

export interface CreateAppOptions {
  allowedOrigins?: readonly string[];
  rateLimiter?: RateLimiter;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = new Hono();
  const allowedOrigins = options.allowedOrigins ?? env.ALLOWED_ORIGINS;
  const limiter = options.rateLimiter ?? createRateLimiter();

  // ---- /api/* gate: origin check → rate limit → declared-size cap ----------
  app.use('/api/*', async (c, next) => {
    const headers = {
      origin: c.req.header('origin'),
      referer: c.req.header('referer'),
      effectiveHost: effectiveHost({
        'x-forwarded-host': c.req.header('x-forwarded-host'),
        host: c.req.header('host'),
      }),
      allowedOrigins,
    };
    if (!isOriginAllowed(headers)) {
      return c.json({ error: 'cross-origin requests are not allowed' }, 403);
    }

    // Per-IP token bucket. Behind the Vite/preview proxy the socket address
    // is the proxy, so prefer the first X-Forwarded-For hop when present.
    const xff = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
    const socketAddr = (
      c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
    )?.incoming?.socket?.remoteAddress;
    const clientKey = xff || socketAddr || 'local';
    if (!limiter.allow(clientKey)) {
      return c.json({ error: 'rate limit exceeded, slow down' }, 429);
    }

    // Declared-size cap before any body parsing. Routes double-check actual
    // sizes; this just refuses obviously oversized requests cheaply.
    const declared = Number(c.req.header('content-length') ?? '0');
    const cap = c.req.path === '/api/repair' ? MAX_REPAIR_REQUEST_BYTES : MAX_JSON_BODY_BYTES;
    if (Number.isFinite(declared) && declared > cap) {
      return c.json({ error: 'request body too large' }, 413);
    }

    await next();
  });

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
      console.error(`[assemblyai-token] mint failed: ${res.status} ${detail}`);
      return c.json({ error: 'token mint failed', status: res.status }, 502);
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
      console.error(`[speechmatics-token] mint failed: ${res.status} ${detail}`);
      return c.json({ error: 'token mint failed', status: res.status }, 502);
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
    if (raw.length > MAX_JSON_BODY_BYTES) {
      return c.json({ error: 'request body too large' }, 413);
    }
    let parsed: { model?: unknown; stream?: unknown };
    try {
      parsed = JSON.parse(raw);
    } catch {
      return c.json({ error: 'invalid JSON body' }, 400);
    }
    const model = parsed.model;
    if (
      typeof model !== 'string' ||
      !(CLAUDE_MODEL_ALLOWLIST as readonly string[]).includes(model)
    ) {
      return c.json({ error: `model must be one of: ${CLAUDE_MODEL_ALLOWLIST.join(', ')}` }, 400);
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
      console.error(`[claude] upstream error: ${upstream.status} ${detail}`);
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

  // POST /api/repair → ElevenLabs Scribe v2 BATCH speech-to-text (AIV-25 Task 22).
  // Accepts multipart form-data with a `file` field (the buffered session WAV)
  // and forwards it server-side (key never reaches the browser). Scribe v2
  // REALTIME does not support diarization, hence the batch endpoint.
  //
  // Verified live 2026-07-15 against api.elevenlabs.io:
  //   POST https://api.elevenlabs.io/v1/speech-to-text
  //   headers: xi-api-key: <key>
  //   multipart fields: file=<audio>, model_id=scribe_v2, diarize=true,
  //                     timestamps_granularity=word
  //   200 response: { language_code, language_probability, text, words[],
  //                   transcription_id, audio_duration_secs }
  //   words[]: { text, start, end (SECONDS), type: 'word'|'spacing',
  //              speaker_id: 'speaker_0'|'speaker_1'|…, logprob }
  //
  // Hardening (review fix): multipart-only content type, size caps before and
  // after parsing, WAV header validation (RIFF/WAVE mono 16 kHz s16le — what
  // src/audio/session-buffer.ts produces), upstream timeout, and generic
  // upstream error responses (vendor bodies are logged, never echoed).
  app.post('/api/repair', async (c) => {
    if (!env.ELEVENLABS_API_KEY) {
      return c.json({ error: 'ELEVENLABS_API_KEY not configured' }, 503);
    }
    const contentType = c.req.header('content-type') ?? '';
    if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
      return c.json({ error: 'expected multipart/form-data' }, 415);
    }

    let file: File;
    try {
      const form = await c.req.formData();
      const value = form.get('file');
      if (!(value instanceof File)) {
        return c.json({ error: 'multipart field "file" (WAV audio) is required' }, 400);
      }
      file = value;
    } catch {
      return c.json({ error: 'expected multipart/form-data with a "file" field' }, 400);
    }

    // Hard cap on the parsed bytes (Content-Length can lie or be absent).
    if (file.size > MAX_REPAIR_FILE_BYTES) {
      return c.json({ error: 'audio file too large (max ~30 min / 60 MB)' }, 413);
    }
    // Only forward what our session buffer produces: RIFF/WAVE mono 16 kHz PCM.
    const header = new Uint8Array(await file.slice(0, 44).arrayBuffer());
    const wav = validateWavHeader(header);
    if (!wav.ok) {
      return c.json({ error: `invalid audio: ${wav.reason}` }, 400);
    }

    const upstream = new FormData();
    upstream.append('file', file, 'session.wav');
    upstream.append('model_id', 'scribe_v2');
    upstream.append('diarize', 'true');
    upstream.append('timestamps_granularity', 'word');

    try {
      const res = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
        method: 'POST',
        headers: { 'xi-api-key': env.ELEVENLABS_API_KEY },
        body: upstream,
        signal: AbortSignal.timeout(REPAIR_UPSTREAM_TIMEOUT_MS),
      });
      if (!res.ok) {
        // Log the vendor detail server-side; never echo it to the client.
        const detail = await res.text().catch(() => '');
        console.error(`[repair] elevenlabs error: ${res.status} ${detail}`);
        return c.json({ error: 'transcription service error', status: res.status }, 502);
      }
      const body = (await res.json()) as unknown;
      return c.json(body as object);
    } catch (e) {
      console.error('[repair] upstream fetch failed:', (e as Error).message);
      return c.json({ error: 'transcription service unreachable' }, 502);
    }
  });

  return app;
}

export const app = createApp();

// Vitest imports this module for route tests; only bind the port when run
// as the actual server process.
if (!process.env.VITEST) {
  const port = Number(process.env.PORT ?? 8787);
  serve({ fetch: app.fetch, port }, (info) => {
    console.log(`AIVoice server listening on http://localhost:${info.port}`);
  });
}
