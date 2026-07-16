/**
 * AIV-25 vendor bake-off harness.
 *
 * Paces fixtures/bakeoff/reference.wav (16 kHz mono s16le) through each
 * VendorAdapter at real time (50 ms frames = 800 samples), records wall-clock
 * arrival of every finalized word, and scores against the hand-verified
 * ground truth in fixtures/bakeoff/reference.json:
 *
 *   - word-level attribution accuracy after optimal reference↔vendor label
 *     mapping (brute-force — label sets are tiny) + speaker-count delta
 *   - final-word latency median/p90 = wall-clock arrival − audio-time
 *     position of the word's end (both measured from stream start)
 *
 * Vendors without an API key render a SKIPPED row (Soniox is expected to be
 * skipped — no key was provisioned, user decision on AIV-25).
 *
 * Run: npm run bakeoff
 * Writes docs/bakeoff-report.md (and a copy to /code/.generated_artifacts/
 * bakeoff-report.md when that directory is writable).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { env } from '../server/env.ts';
import { AssemblyAIAdapter } from '../src/vendor/assemblyai.ts';
import { SpeechmaticsAdapter } from '../src/vendor/speechmatics.ts';
import { SonioxAdapter } from '../src/vendor/soniox.ts';
import type { TranscriptEvent, VendorAdapter } from '../src/vendor/types.ts';
import {
  attributionAccuracy,
  percentile,
  type AccuracyResult,
  type RefSegment,
  type ScoredWord,
} from './bakeoff-metrics.ts';

const FRAME = 800; // 50 ms @ 16 kHz
const FRAME_MS = 50;

// ---- Fixture -----------------------------------------------------------------

interface Reference {
  sampleRate: number;
  durationMs: number;
  segments: Array<RefSegment & { text: string }>;
}

const fixtureDir = resolve(import.meta.dirname, '../fixtures/bakeoff');
const reference = JSON.parse(
  readFileSync(resolve(fixtureDir, 'reference.json'), 'utf8'),
) as Reference;

function loadWavSamples(): Int16Array {
  const wav = readFileSync(resolve(fixtureDir, 'reference.wav'));
  // Minimal RIFF walk to find the data chunk (header written by our generator).
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('reference.wav is not a RIFF/WAVE file');
  }
  let off = 12;
  while (off + 8 <= wav.length) {
    const id = wav.toString('ascii', off, off + 4);
    const size = wav.readUInt32LE(off + 4);
    if (id === 'data') {
      return new Int16Array(wav.buffer, wav.byteOffset + off + 8, size / 2);
    }
    off += 8 + size + (size % 2);
  }
  throw new Error('reference.wav has no data chunk');
}

// ---- Token minting (server-side mints inlined — same endpoints as server/) ----

async function mintAssemblyAIToken(): Promise<string> {
  const res = await fetch('https://streaming.assemblyai.com/v3/token?expires_in_seconds=600', {
    method: 'GET',
    headers: { Authorization: env.ASSEMBLYAI_API_KEY },
  });
  if (!res.ok) throw new Error(`assemblyai token mint failed: ${res.status}`);
  return ((await res.json()) as { token: string }).token;
}

async function mintSpeechmaticsJwt(): Promise<string> {
  const res = await fetch('https://mp.speechmatics.com/v1/api_keys?type=rt', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.SPEECHMATICS_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ttl: 600 }),
  });
  if (!res.ok) throw new Error(`speechmatics jwt mint failed: ${res.status}`);
  return ((await res.json()) as { key_value: string }).key_value;
}

// ---- Per-vendor run -----------------------------------------------------------

interface VendorRun {
  vendor: string;
  status: 'ok' | 'skipped' | 'error';
  reason?: string;
  accuracy?: AccuracyResult;
  latencyMedianMs?: number;
  latencyP90Ms?: number;
  latencySamples?: number;
  finalEvents?: number;
  transcriptPreview?: string;
}

interface FinalizedWord extends ScoredWord {
  endMs: number; // audio-time end of the word
  arrivalMs: number; // wall-clock since stream start
  text: string;
}

async function runVendor(
  vendor: string,
  adapter: VendorAdapter,
  getToken: () => Promise<string>,
  samples: Int16Array,
): Promise<VendorRun> {
  console.log(`\n=== ${vendor} ===`);
  const words: FinalizedWord[] = [];
  const seenTurnIds = new Set<string>();
  let finalEvents = 0;
  let fatalError: Error | null = null;
  const transcriptParts: string[] = [];

  let streamStart = 0; // set right before the first frame

  const record = (e: TranscriptEvent): void => {
    const now = performance.now();
    if (e.type === 'error' && e.fatal) fatalError = e.error;
    if (e.type !== 'final' && e.type !== 'speaker-correction') return;
    if (e.type === 'final') {
      finalEvents++;
      transcriptParts.push(e.text);
      console.log(
        `[final +${((now - streamStart) / 1000).toFixed(1)}s] ` +
          `speakers=${JSON.stringify([...new Set(e.words.map((w) => w.speakerId))])} "${e.text.slice(0, 80)}"`,
      );
    }
    // Record each finalized word once (per turnId+index); corrections update
    // attribution in place (latency keeps the FIRST arrival).
    for (const [i, w] of e.words.entries()) {
      const key = `${e.turnId}:${i}`;
      if (seenTurnIds.has(key)) {
        // speaker-correction → update attribution only
        const existing = words.find((x) => x.text === w.text && x.endMs === w.endMs);
        if (existing) existing.speakerId = w.speakerId;
        continue;
      }
      seenTurnIds.add(key);
      words.push({
        text: w.text,
        speakerId: w.speakerId,
        midMs: (w.startMs + w.endMs) / 2,
        endMs: w.endMs,
        arrivalMs: now - streamStart,
      });
    }
  };

  const off = adapter.onEvent(record);
  try {
    await adapter.connect({ sampleRate: 16000, encoding: 'pcm_s16le', getToken });

    streamStart = performance.now();
    // Pace frames on the wall clock (absolute schedule → no drift).
    for (let i = 0, offSamples = 0; offSamples < samples.length; i++, offSamples += FRAME) {
      adapter.sendAudio(samples.subarray(offSamples, Math.min(offSamples + FRAME, samples.length)));
      const nextAt = streamStart + (i + 1) * FRAME_MS;
      const wait = nextAt - performance.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (fatalError) throw fatalError;
    }
    // Trailing silence so the last segment finalizes, then drain.
    const silence = new Int16Array(FRAME);
    for (let i = 0; i < 60; i++) {
      adapter.sendAudio(silence);
      await new Promise((r) => setTimeout(r, FRAME_MS));
    }
    await new Promise((r) => setTimeout(r, 2000));
    await adapter.disconnect();
  } catch (e) {
    off();
    try {
      await adapter.disconnect();
    } catch {
      /* already down */
    }
    return { vendor, status: 'error', reason: (e as Error).message };
  }
  off();

  const accuracy = attributionAccuracy(words, reference.segments);
  const latencies = words
    .map((w) => w.arrivalMs - w.endMs)
    .filter((x) => Number.isFinite(x));
  console.log(
    `${vendor}: ${words.length} finalized words, accuracy ${(accuracy.accuracy * 100).toFixed(1)}% ` +
      `(${accuracy.matched}/${accuracy.scored}), speakers ${accuracy.vendorSpeakerCount} vs ref ${accuracy.referenceSpeakerCount}, ` +
      `latency median ${percentile(latencies, 50).toFixed(0)} ms / p90 ${percentile(latencies, 90).toFixed(0)} ms`,
  );

  return {
    vendor,
    status: 'ok',
    accuracy,
    latencyMedianMs: percentile(latencies, 50),
    latencyP90Ms: percentile(latencies, 90),
    latencySamples: latencies.length,
    finalEvents,
    transcriptPreview: transcriptParts.join(' ').slice(0, 300),
  };
}

// ---- Report -------------------------------------------------------------------

function fmtPct(x: number | undefined): string {
  return x === undefined ? '—' : `${(x * 100).toFixed(1)}%`;
}
function fmtMs(x: number | undefined): string {
  return x === undefined || Number.isNaN(x) ? '—' : `${x.toFixed(0)} ms`;
}

function renderReport(runs: VendorRun[]): string {
  const now = new Date().toISOString();
  const lines: string[] = [
    '# AIV-25 Vendor Bake-off Report',
    '',
    `Generated ${now} by \`npm run bakeoff\` (scripts/bakeoff.ts).`,
    '',
    `Fixture: \`fixtures/bakeoff/reference.wav\` — ${(reference.durationMs / 1000).toFixed(0)} s, ` +
      `16 kHz mono, ${reference.segments.length} utterances, ` +
      `${new Set(reference.segments.map((s) => s.speakerId)).size} distinct ElevenLabs voices. ` +
      'Ground truth (`reference.json`) is exact by construction: each utterance was TTS\u2019d separately and stitched at known offsets.',
    '',
    'Method: PCM paced at real time (50 ms frames). **Accuracy** = word-level speaker attribution vs ground truth after the optimal one-to-one reference↔vendor label mapping (brute-force); words in inter-utterance gaps or left unattributed by the vendor are excluded from the denominator (unattributed counted separately). **Latency** = wall-clock arrival of each finalized word minus the word\u2019s audio-time end position.',
    '',
    '| Vendor | Status | Word attribution accuracy | Speakers (found/ref) | Unattributed words | Final-word latency median | p90 | Finalized words |',
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const r of runs) {
    if (r.status !== 'ok') {
      const label = r.status === 'skipped' ? `SKIPPED (${r.reason})` : `ERROR (${r.reason})`;
      lines.push(`| ${r.vendor} | ${label} | — | — | — | — | — | — |`);
      continue;
    }
    const a = r.accuracy!;
    lines.push(
      `| ${r.vendor} | ok | ${fmtPct(a.accuracy)} (${a.matched}/${a.scored}) | ` +
        `${a.vendorSpeakerCount}/${a.referenceSpeakerCount} (Δ${a.speakerCountDelta >= 0 ? '+' : ''}${a.speakerCountDelta}) | ` +
        `${a.unattributed} | ${fmtMs(r.latencyMedianMs)} | ${fmtMs(r.latencyP90Ms)} | ${r.latencySamples} |`,
    );
  }
  lines.push('', '## Notes', '');
  for (const r of runs) {
    if (r.status === 'ok') {
      lines.push(
        `- **${r.vendor}**: label mapping ${JSON.stringify(r.accuracy!.mapping)}; ` +
          `${r.finalEvents} final events. Transcript preview: “${r.transcriptPreview}…”`,
      );
    } else {
      lines.push(`- **${r.vendor}**: ${r.status} — ${r.reason}`);
    }
  }
  lines.push(
    '',
    '- Latency includes each vendor\u2019s finalization delay by design (Speechmatics pinned to `max_delay: 1`; AssemblyAI end-of-turn detection).',
    '- Soniox: adapter (`src/vendor/soniox.ts`) is built and unit-tested against the documented message shapes, but no API key was provisioned (user decision), so it is skipped and its field names remain unverified live.',
    '',
  );
  return lines.join('\n');
}

// ---- Main ----------------------------------------------------------------------

const samples = loadWavSamples();
console.log(
  `fixture: ${(samples.length / 16000).toFixed(1)} s, ` +
    `${reference.segments.length} reference segments, ` +
    `${new Set(reference.segments.map((s) => s.speakerId)).size} speakers`,
);

const runs: VendorRun[] = [];

// AssemblyAI
if (env.ASSEMBLYAI_API_KEY) {
  runs.push(
    await runVendor('AssemblyAI (universal-3-5-pro)', new AssemblyAIAdapter(), mintAssemblyAIToken, samples),
  );
} else {
  runs.push({ vendor: 'AssemblyAI (universal-3-5-pro)', status: 'skipped', reason: 'no API key' });
}

// Speechmatics
if (env.SPEECHMATICS_API_KEY) {
  runs.push(
    await runVendor('Speechmatics (RT, max_delay 1s)', new SpeechmaticsAdapter(), mintSpeechmaticsJwt, samples),
  );
} else {
  runs.push({ vendor: 'Speechmatics (RT, max_delay 1s)', status: 'skipped', reason: 'no API key' });
}

// Soniox — expected SKIPPED (no key provisioned; user decision on AIV-25).
if (env.SONIOX_API_KEY) {
  runs.push(
    await runVendor('Soniox (stt-rt-v5)', new SonioxAdapter(), async () => env.SONIOX_API_KEY!, samples),
  );
} else {
  runs.push({ vendor: 'Soniox (stt-rt-v5)', status: 'skipped', reason: 'no API key' });
}

const report = renderReport(runs);
const docsPath = resolve(import.meta.dirname, '../docs/bakeoff-report.md');
writeFileSync(docsPath, report);
console.log(`\nwrote ${docsPath}`);
try {
  mkdirSync('/code/.generated_artifacts', { recursive: true });
  writeFileSync('/code/.generated_artifacts/bakeoff-report.md', report);
  console.log('wrote /code/.generated_artifacts/bakeoff-report.md');
} catch {
  console.warn('could not write /code/.generated_artifacts copy (non-fatal)');
}

if (runs.some((r) => r.status === 'error')) process.exit(1);
