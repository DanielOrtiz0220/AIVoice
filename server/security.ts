/**
 * PoC server hardening helpers (review fix).
 *
 * Pure, unit-testable pieces used by the /api/* middleware in server/index.ts:
 *  - same-origin enforcement (Origin/Referer vs effective request host)
 *  - in-memory per-IP token-bucket rate limiter
 *  - WAV header validation for /api/repair uploads
 *
 * Posture: this is a PoC. These checks stop drive-by abuse of the key-backed
 * endpoints (cross-site calls, unbounded uploads, request floods); production
 * would need real auth — see the security note in README.md.
 */

// ---- Origin / Referer check ---------------------------------------------------

/**
 * Decide whether a request may hit /api/*.
 *
 * Policy (pragmatic PoC): requests without an Origin or Referer header are
 * allowed (curl, server-side scripts, some same-origin GETs). When either is
 * present, its host must equal the effective request host (X-Forwarded-Host
 * from the Vite/preview proxy, else Host) or the full origin must be listed
 * in ALLOWED_ORIGINS. Browsers always attach Origin to cross-site fetches,
 * so this blocks other sites scripting our key-backed endpoints.
 */
export function isOriginAllowed(args: {
  origin?: string;
  referer?: string;
  effectiveHost?: string;
  allowedOrigins: readonly string[];
}): boolean {
  const source = args.origin ?? args.referer;
  if (!source) return true; // no browser-attached provenance — not a cross-site call

  let url: URL;
  try {
    url = new URL(source);
  } catch {
    return false; // malformed Origin/Referer — reject
  }

  if (args.allowedOrigins.includes(url.origin)) return true;
  // Same-origin: the page was served from the same host the API call hits.
  // Protocol is ignored intentionally: the preview proxy terminates TLS and
  // forwards plain HTTP internally.
  return args.effectiveHost !== undefined && url.host === args.effectiveHost;
}

/** First X-Forwarded-Host value (proxies append with commas), else Host. */
export function effectiveHost(headers: {
  'x-forwarded-host'?: string;
  host?: string;
}): string | undefined {
  const xfh = headers['x-forwarded-host']?.split(',')[0]?.trim();
  return xfh && xfh.length > 0 ? xfh : headers.host;
}

// ---- Per-IP token-bucket rate limiter -------------------------------------------

export interface RateLimiter {
  /** True if the request is allowed; false → caller should return 429. */
  allow(key: string, nowMs?: number): boolean;
}

/**
 * Classic token bucket, one bucket per key (client IP). Generous defaults —
 * the goal is stopping floods against the key-backed endpoints, not shaping
 * legitimate single-user traffic.
 */
export function createRateLimiter(
  options: { capacity?: number; refillPerSecond?: number; maxKeys?: number } = {},
): RateLimiter {
  const capacity = options.capacity ?? 120;
  const refillPerSecond = options.refillPerSecond ?? 2;
  const maxKeys = options.maxKeys ?? 10_000;
  const buckets = new Map<string, { tokens: number; lastMs: number }>();

  return {
    allow(key, nowMs = Date.now()) {
      let bucket = buckets.get(key);
      if (!bucket) {
        // Bound memory: drop the oldest half when the map grows too large.
        if (buckets.size >= maxKeys) {
          const keys = [...buckets.keys()].slice(0, Math.floor(maxKeys / 2));
          for (const k of keys) buckets.delete(k);
        }
        bucket = { tokens: capacity, lastMs: nowMs };
        buckets.set(key, bucket);
      } else {
        const elapsed = Math.max(0, nowMs - bucket.lastMs) / 1000;
        bucket.tokens = Math.min(capacity, bucket.tokens + elapsed * refillPerSecond);
        bucket.lastMs = nowMs;
      }
      if (bucket.tokens < 1) return false;
      bucket.tokens -= 1;
      return true;
    },
  };
}

// ---- WAV validation for /api/repair ----------------------------------------------

/** 30 min of 16 kHz mono s16le ≈ 57.6 MB; cap at 60 MB. */
export const MAX_REPAIR_FILE_BYTES = 60 * 1024 * 1024;
/** Multipart overhead allowance on top of the file cap. */
export const MAX_REPAIR_REQUEST_BYTES = MAX_REPAIR_FILE_BYTES + 1024 * 1024;
/** Non-upload /api/* bodies (Claude prompts are the largest) cap at 5 MB. */
export const MAX_JSON_BODY_BYTES = 5 * 1024 * 1024;

export type WavValidation = { ok: true } | { ok: false; reason: string };

/**
 * Validate the RIFF/WAVE header our session buffer produces
 * (src/audio/session-buffer.ts): PCM (format 1), mono, 16 kHz, 16-bit.
 * `header` must contain at least the first 44 bytes of the upload.
 */
export function validateWavHeader(header: Uint8Array): WavValidation {
  if (header.byteLength < 44) return { ok: false, reason: 'file too small to be a WAV' };
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  const tag = (offset: number) =>
    String.fromCharCode(header[offset], header[offset + 1], header[offset + 2], header[offset + 3]);

  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') {
    return { ok: false, reason: 'not a RIFF/WAVE file' };
  }
  if (tag(12) !== 'fmt ') return { ok: false, reason: 'missing fmt chunk' };
  if (view.getUint16(20, true) !== 1) return { ok: false, reason: 'not PCM audio' };
  if (view.getUint16(22, true) !== 1) return { ok: false, reason: 'not mono audio' };
  if (view.getUint32(24, true) !== 16000) return { ok: false, reason: 'sample rate must be 16 kHz' };
  if (view.getUint16(34, true) !== 16) return { ok: false, reason: 'must be 16-bit PCM' };
  return { ok: true };
}
