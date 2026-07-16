import 'dotenv/config';

/**
 * Server-side key loading with fail-fast validation.
 * Values are NEVER logged — only presence/absence.
 *
 * Platform note: in some environments integration keys are exported under
 * suffixed names (e.g. ASSEMBLYAI_API_KEY__AIVOICE). We accept those as
 * fallbacks so `npm run dev` works in fresh shells without a .env file.
 */
function read(name: string, suffixedFallbacks: string[] = []): string | undefined {
  const direct = process.env[name];
  if (direct && direct.length > 0) return direct;
  for (const alt of suffixedFallbacks) {
    const v = process.env[alt];
    if (v && v.length > 0) return v;
  }
  return undefined;
}

function require_(name: string, suffixedFallbacks: string[] = []): string {
  const v = read(name, suffixedFallbacks);
  if (!v) {
    throw new Error(
      `Missing required env var ${name}. Copy .env.example to .env and fill it in.`,
    );
  }
  return v;
}

export const env = {
  ASSEMBLYAI_API_KEY: require_('ASSEMBLYAI_API_KEY', ['ASSEMBLYAI_API_KEY__AIVOICE']),
  ANTHROPIC_API_KEY: require_('ANTHROPIC_API_KEY', ['ANTHROPIC_API_KEY__AIVOICE']),
  // Optional until the stretch tasks that use them:
  ELEVENLABS_API_KEY: read('ELEVENLABS_API_KEY', ['ELEVENLABS_API_KEY__AIVOICE_V1']),
  SPEECHMATICS_API_KEY: read('SPEECHMATICS_API_KEY'),
  SONIOX_API_KEY: read('SONIOX_API_KEY'),
  // Extra origins allowed to call /api/* (comma-separated full origins,
  // e.g. "https://app.example.com"). Same-origin requests are always allowed;
  // see server/security.ts.
  ALLOWED_ORIGINS: (read('ALLOWED_ORIGINS') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0),
} as const;
