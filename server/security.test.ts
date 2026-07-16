// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  isOriginAllowed,
  effectiveHost,
  createRateLimiter,
  validateWavHeader,
  MAX_REPAIR_FILE_BYTES,
} from './security';
import { encodeWav } from '../src/audio/session-buffer';

describe('isOriginAllowed', () => {
  const base = { allowedOrigins: [] as string[] };

  it('allows requests without Origin or Referer (curl, scripts)', () => {
    expect(isOriginAllowed({ ...base, effectiveHost: 'localhost:5173' })).toBe(true);
  });

  it('allows same-origin (Origin host equals effective host)', () => {
    expect(
      isOriginAllowed({
        ...base,
        origin: 'http://localhost:5173',
        effectiveHost: 'localhost:5173',
      }),
    ).toBe(true);
  });

  it('allows the preview proxy: https Origin vs X-Forwarded-Host, http internally', () => {
    expect(
      isOriginAllowed({
        ...base,
        origin: 'https://j8ph9b1dd2io.preview.us1.vorflux.com',
        effectiveHost: 'j8ph9b1dd2io.preview.us1.vorflux.com',
      }),
    ).toBe(true);
  });

  it('rejects cross-origin', () => {
    expect(
      isOriginAllowed({ ...base, origin: 'https://evil.example', effectiveHost: 'localhost:5173' }),
    ).toBe(false);
  });

  it('falls back to Referer when Origin is absent', () => {
    expect(
      isOriginAllowed({
        ...base,
        referer: 'http://localhost:5173/some/page',
        effectiveHost: 'localhost:5173',
      }),
    ).toBe(true);
    expect(
      isOriginAllowed({
        ...base,
        referer: 'https://evil.example/page',
        effectiveHost: 'localhost:5173',
      }),
    ).toBe(false);
  });

  it('honours the ALLOWED_ORIGINS allowlist', () => {
    expect(
      isOriginAllowed({
        allowedOrigins: ['https://app.example.com'],
        origin: 'https://app.example.com',
        effectiveHost: 'localhost:5173',
      }),
    ).toBe(true);
  });

  it('rejects malformed Origin values', () => {
    expect(isOriginAllowed({ ...base, origin: 'not a url', effectiveHost: 'x' })).toBe(false);
  });
});

describe('effectiveHost', () => {
  it('prefers the first X-Forwarded-Host hop', () => {
    expect(
      effectiveHost({ 'x-forwarded-host': 'pub.example.com, proxy.internal', host: 'localhost' }),
    ).toBe('pub.example.com');
  });
  it('falls back to Host', () => {
    expect(effectiveHost({ host: 'localhost:8787' })).toBe('localhost:8787');
  });
});

describe('createRateLimiter', () => {
  it('allows up to capacity, then rejects', () => {
    const limiter = createRateLimiter({ capacity: 3, refillPerSecond: 0 });
    const now = 1_000_000;
    expect(limiter.allow('a', now)).toBe(true);
    expect(limiter.allow('a', now)).toBe(true);
    expect(limiter.allow('a', now)).toBe(true);
    expect(limiter.allow('a', now)).toBe(false);
  });

  it('refills over time', () => {
    const limiter = createRateLimiter({ capacity: 1, refillPerSecond: 1 });
    const now = 1_000_000;
    expect(limiter.allow('a', now)).toBe(true);
    expect(limiter.allow('a', now)).toBe(false);
    expect(limiter.allow('a', now + 1100)).toBe(true); // ~1.1 tokens refilled
  });

  it('keys are independent per client', () => {
    const limiter = createRateLimiter({ capacity: 1, refillPerSecond: 0 });
    const now = 1_000_000;
    expect(limiter.allow('a', now)).toBe(true);
    expect(limiter.allow('b', now)).toBe(true);
    expect(limiter.allow('a', now)).toBe(false);
  });
});

describe('validateWavHeader', () => {
  it('accepts what the session buffer produces', () => {
    const wav = new Uint8Array(encodeWav(new Int16Array(800), 16000));
    expect(validateWavHeader(wav.slice(0, 44))).toEqual({ ok: true });
  });

  it('rejects tiny files', () => {
    expect(validateWavHeader(new Uint8Array(10)).ok).toBe(false);
  });

  it('rejects non-RIFF data', () => {
    const junk = new Uint8Array(44).fill(65);
    const result = validateWavHeader(junk);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('RIFF');
  });

  it('rejects the wrong sample rate / channel count / bit depth', () => {
    const base = new Uint8Array(encodeWav(new Int16Array(10), 16000)).slice(0, 44);

    const stereo = base.slice();
    new DataView(stereo.buffer).setUint16(22, 2, true);
    expect(validateWavHeader(stereo).ok).toBe(false);

    const rate48k = base.slice();
    new DataView(rate48k.buffer).setUint32(24, 48000, true);
    expect(validateWavHeader(rate48k).ok).toBe(false);

    const eightBit = base.slice();
    new DataView(eightBit.buffer).setUint16(34, 8, true);
    expect(validateWavHeader(eightBit).ok).toBe(false);
  });

  it('exposes a ~60 MB byte cap (≈30 min of 16 kHz mono s16le)', () => {
    expect(MAX_REPAIR_FILE_BYTES).toBe(60 * 1024 * 1024);
  });
});
