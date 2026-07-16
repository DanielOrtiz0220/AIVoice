// @vitest-environment node
/**
 * Route-level tests for the hardened /api/* gate (review fix).
 * The Hono app is exercised with fetch-style Requests — no port binding
 * (server/index.ts skips serve() under VITEST).
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { encodeWav } from '../src/audio/session-buffer';

// env.ts fail-fasts on missing required keys at import time; stub before import.
process.env.ASSEMBLYAI_API_KEY ??= 'test-assemblyai-key';
process.env.ANTHROPIC_API_KEY ??= 'test-anthropic-key';
process.env.ELEVENLABS_API_KEY ??= 'test-elevenlabs-key';

type App = ReturnType<typeof import('./index')['createApp']>;
let createApp: typeof import('./index')['createApp'];

beforeAll(async () => {
  ({ createApp } = await import('./index'));
});

function wavFile(samples = 800): Blob {
  return new Blob([encodeWav(new Int16Array(samples), 16000)], { type: 'audio/wav' });
}

function repairForm(file: Blob = wavFile()): FormData {
  const form = new FormData();
  form.append('file', file, 'session.wav');
  return form;
}

describe('/api/* origin gate', () => {
  let app: App;
  beforeAll(() => {
    app = createApp({ allowedOrigins: ['https://allowed.example'] });
  });

  it('rejects cross-origin requests with 403', async () => {
    const res = await app.request('/api/repair', {
      method: 'POST',
      headers: { origin: 'https://evil.example', host: 'localhost:8787' },
      body: repairForm(),
    });
    expect(res.status).toBe(403);
  });

  it('allows same-origin requests (Origin matches Host)', async () => {
    const res = await app.request('/api/repair', {
      method: 'POST',
      headers: { origin: 'http://localhost:8787', host: 'localhost:8787' },
      body: repairForm(new Blob([new Uint8Array(10)])), // passes gate, fails WAV check
    });
    expect(res.status).not.toBe(403);
  });

  it('allows the preview proxy shape (https Origin, X-Forwarded-Host)', async () => {
    const res = await app.request('/api/repair', {
      method: 'POST',
      headers: {
        origin: 'https://j8ph9b1dd2io.preview.us1.vorflux.com',
        host: 'localhost:8787',
        'x-forwarded-host': 'j8ph9b1dd2io.preview.us1.vorflux.com',
      },
      body: repairForm(new Blob([new Uint8Array(10)])),
    });
    expect(res.status).not.toBe(403);
  });

  it('allows requests without Origin/Referer (curl, scripts)', async () => {
    const res = await app.request('/api/repair', {
      method: 'POST',
      headers: { host: 'localhost:8787' },
      body: repairForm(new Blob([new Uint8Array(10)])),
    });
    expect(res.status).not.toBe(403);
  });

  it('honours the configured ALLOWED_ORIGINS allowlist', async () => {
    const res = await app.request('/api/repair', {
      method: 'POST',
      headers: { origin: 'https://allowed.example', host: 'localhost:8787' },
      body: repairForm(new Blob([new Uint8Array(10)])),
    });
    expect(res.status).not.toBe(403);
  });
});

describe('/api/* rate limit', () => {
  it('returns 429 once the per-IP bucket is exhausted', async () => {
    let calls = 0;
    const app = createApp({
      rateLimiter: { allow: () => ++calls <= 2 },
    });
    const request = () =>
      app.request('/api/claude', {
        method: 'POST',
        headers: { host: 'localhost:8787', 'content-type': 'application/json' },
        body: '{}',
      });
    expect((await request()).status).not.toBe(429);
    expect((await request()).status).not.toBe(429);
    expect((await request()).status).toBe(429);
  });
});

describe('/api/* body-size caps', () => {
  it('rejects oversized declared Content-Length with 413', async () => {
    const app = createApp();
    const res = await app.request('/api/claude', {
      method: 'POST',
      headers: {
        host: 'localhost:8787',
        'content-type': 'application/json',
        'content-length': String(100 * 1024 * 1024),
      },
      body: '{}',
    });
    expect(res.status).toBe(413);
  });
});

describe('POST /api/repair validation', () => {
  let app: App;
  beforeAll(() => {
    app = createApp();
  });

  it('rejects non-multipart content types with 415', async () => {
    const res = await app.request('/api/repair', {
      method: 'POST',
      headers: { host: 'localhost:8787', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(res.status).toBe(415);
  });

  it('rejects a missing file field with 400', async () => {
    const form = new FormData();
    form.append('other', 'x');
    const res = await app.request('/api/repair', {
      method: 'POST',
      headers: { host: 'localhost:8787' },
      body: form,
    });
    expect(res.status).toBe(400);
  });

  it('rejects non-WAV uploads with 400 (magic check)', async () => {
    const res = await app.request('/api/repair', {
      method: 'POST',
      headers: { host: 'localhost:8787' },
      body: repairForm(new Blob([new Uint8Array(64).fill(65)])),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain('invalid audio');
  });

  it('rejects a wrong-format WAV (stereo) with 400', async () => {
    const wav = new Uint8Array(encodeWav(new Int16Array(800), 16000));
    new DataView(wav.buffer).setUint16(22, 2, true); // stereo
    const res = await app.request('/api/repair', {
      method: 'POST',
      headers: { host: 'localhost:8787' },
      body: repairForm(new Blob([wav])),
    });
    expect(res.status).toBe(400);
  });

  it('forwards a valid WAV upstream and never echoes vendor error bodies', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response('secret vendor detail xyz', { status: 500 }),
      );
    try {
      const res = await app.request('/api/repair', {
        method: 'POST',
        headers: { host: 'localhost:8787' },
        body: repairForm(),
      });
      expect(fetchSpy).toHaveBeenCalledOnce();
      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://api.elevenlabs.io/v1/speech-to-text');
      expect(init.signal).toBeInstanceOf(AbortSignal); // upstream timeout wired
      expect(res.status).toBe(502);
      const text = await res.text();
      expect(text).not.toContain('secret vendor detail'); // generic error only
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns the vendor JSON on success', async () => {
    const vendorBody = { text: 'hi', words: [], language_code: 'eng' };
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify(vendorBody), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    try {
      const res = await app.request('/api/repair', {
        method: 'POST',
        headers: { host: 'localhost:8787' },
        body: repairForm(),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(vendorBody);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns a generic 502 when the upstream fetch throws', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('boom'));
    try {
      const res = await app.request('/api/repair', {
        method: 'POST',
        headers: { host: 'localhost:8787' },
        body: repairForm(),
      });
      expect(res.status).toBe(502);
      expect(((await res.json()) as { error: string }).error).toBe(
        'transcription service unreachable',
      );
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
