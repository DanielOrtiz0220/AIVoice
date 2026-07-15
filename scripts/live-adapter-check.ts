/**
 * Live AssemblyAI adapter integration check (Task 6 verify-live items).
 *
 * Streams the bundled 16 kHz PCM fixture (fixtures/audio/two-speaker-16k.pcm,
 * two ElevenLabs TTS voices) through the REAL v3 WebSocket using a temp token
 * minted with the real key, and asserts:
 *   - ≥1 `final` TranscriptEvent arrives
 *   - words carry speaker fields (or the run records that they don't)
 * It also records which `speech_model` param value the live account accepted
 * and whether diarization params were accepted — results go in the README
 * ("Live wire findings").
 *
 * Run: npx tsx scripts/live-adapter-check.ts [--speech-model <value>|--omit-diarization]
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { env } from '../server/env.ts';
import { AssemblyAIAdapter, SPEECH_MODEL } from '../src/vendor/assemblyai.ts';
import type { TranscriptEvent } from '../src/vendor/types.ts';

const argv = process.argv.slice(2);
const omitDiarization = argv.includes('--omit-diarization');
const modelFlag = argv.indexOf('--speech-model');
const speechModel = modelFlag >= 0 ? argv[modelFlag + 1] : undefined;

async function mintToken(): Promise<string> {
  const res = await fetch('https://streaming.assemblyai.com/v3/token?expires_in_seconds=60', {
    method: 'GET',
    headers: { Authorization: env.ASSEMBLYAI_API_KEY },
  });
  if (!res.ok) throw new Error(`token mint failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { token: string };
  return body.token;
}

const pcmPath = resolve(import.meta.dirname, '../fixtures/audio/two-speaker-16k.pcm');
const pcm = readFileSync(pcmPath);
const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2);
console.log(
  `fixture: ${pcmPath} (${(samples.length / 16000).toFixed(1)}s of 16 kHz mono PCM)`,
);
console.log(
  `params: speech_model=${omitDiarization ? '<omitted>' : (speechModel ?? SPEECH_MODEL)} ` +
    `speaker_labels=${omitDiarization ? '<omitted>' : 'true'}`,
);

const adapter = new AssemblyAIAdapter({ speechModel, omitDiarizationParams: omitDiarization });
const events: TranscriptEvent[] = [];
let closedByServer = false;

adapter.onEvent((e) => {
  events.push(e);
  if (e.type === 'session') {
    console.log(`[session] ${e.state}${e.sessionId ? ` id=${e.sessionId}` : ''}`);
    if (e.state === 'closed') closedByServer = true;
  } else if (e.type === 'error') {
    console.error(`[error] fatal=${e.fatal} ${e.error.message}`);
  } else if (e.type === 'final') {
    const speakers = [...new Set(e.words.map((w) => w.speakerId))];
    console.log(
      `[final] ${e.turnId} speakers=${JSON.stringify(speakers)} text="${e.text}"`,
    );
  } else if (e.type === 'speaker-correction') {
    console.log(`[speaker-correction] ${e.turnId}`);
  } else if (e.type === 'speaker-merge') {
    console.log(`[speaker-merge] ${e.fromId} -> ${e.intoId}`);
  }
});

try {
  await adapter.connect({ sampleRate: 16000, encoding: 'pcm_s16le', getToken: mintToken });
} catch (e) {
  console.error(`CONNECT FAILED: ${(e as Error).message}`);
  process.exit(1);
}

// Pace 50 ms frames (800 samples) in near-real-time.
const FRAME = 800;
for (let offset = 0; offset < samples.length; offset += FRAME) {
  adapter.sendAudio(samples.subarray(offset, Math.min(offset + FRAME, samples.length)));
  await new Promise((r) => setTimeout(r, 48));
  if (closedByServer) {
    console.error('server closed the socket mid-stream');
    break;
  }
}
// Send 2s of trailing silence so the last turn finalizes, then wait a moment.
const silence = new Int16Array(FRAME);
for (let i = 0; i < 40 && !closedByServer; i++) {
  adapter.sendAudio(silence);
  await new Promise((r) => setTimeout(r, 48));
}
await new Promise((r) => setTimeout(r, 2000));
await adapter.disconnect();

// ---- Report ----------------------------------------------------------------
const finals = events.filter((e) => e.type === 'final');
const rawWords = finals.flatMap((e) => (e.type === 'final' ? e.words : []));
const speakerIds = [...new Set(rawWords.map((w) => w.speakerId).filter((s) => s !== null))];
const pendingCount = rawWords.filter((w) => w.attribution === 'PENDING').length;

console.log('\n===== RESULT =====');
console.log(`final events: ${finals.length}`);
console.log(`distinct finalized speaker ids: ${JSON.stringify(speakerIds)}`);
console.log(`words with PENDING attribution: ${pendingCount}/${rawWords.length}`);
console.log(
  `transcript: ${finals.map((e) => (e.type === 'final' ? e.text : '')).join(' | ')}`,
);

if (finals.length === 0) {
  console.error('FAIL: no final events received');
  process.exit(1);
}
if (speakerIds.length === 0 && pendingCount === 0) {
  console.warn(
    'WARN: finals arrived but no speaker fields at all — diarization params may not be accepted on this account',
  );
}
console.log('PASS: >=1 final event received');
