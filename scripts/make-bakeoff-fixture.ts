/**
 * Generates the AIV-25 bake-off reference fixture:
 *   fixtures/bakeoff/reference.wav   — 16 kHz mono s16le WAV, 3 distinct
 *                                      ElevenLabs voices, ~2.5 min
 *   fixtures/bakeoff/reference.json  — segment-level speaker ground truth
 *                                      (exact by construction: each utterance
 *                                      is TTS'd separately, so its speaker and
 *                                      sample range are known, then stitched
 *                                      with fixed silence gaps)
 *
 * Run: npx tsx scripts/make-bakeoff-fixture.ts
 * Requires ELEVENLABS_API_KEY (or ELEVENLABS_API_KEY__AIVOICE_V1).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { env } from '../server/env.ts';

const SAMPLE_RATE = 16000;
const GAP_MS = 900; // silence between utterances (lets diarizers segment)

// Three clearly distinct voices: female US, male UK, male US (laid-back).
const VOICES: Record<string, { voiceId: string; description: string }> = {
  spk1: { voiceId: 'EXAVITQu4vr4xnSDxMaL', description: 'Sarah — female, American' },
  spk2: { voiceId: 'JBFqnCBsd6RMkjVDRZzb', description: 'George — male, British' },
  spk3: { voiceId: 'CwhRBWXzGAHq8TQ4Fs17', description: 'Roger — male, American' },
};

// A three-person product planning discussion (~2.5 min of speech).
const SCRIPT: Array<{ speaker: keyof typeof VOICES; text: string }> = [
  { speaker: 'spk1', text: 'Alright, let us get started. Today we need to decide how we roll out the new transcription pipeline to our enterprise customers.' },
  { speaker: 'spk2', text: 'Before we dive in, I want to flag that the latency numbers from last week were not great. We saw spikes above two seconds during the load test.' },
  { speaker: 'spk1', text: 'That is a fair concern. My proposal is that we start with a staged rollout. Ten percent of traffic in the first week, then fifty, then everyone.' },
  { speaker: 'spk3', text: 'I like the staged approach, but ten percent feels too cautious. We already ran the pilot for a month without incidents.' },
  { speaker: 'spk2', text: 'The pilot only covered small workspaces though. Enterprise accounts push ten times the audio volume, and the diarization service has never seen that load.' },
  { speaker: 'spk1', text: 'Good point. So what if we keep ten percent for the first week, but we pick accounts that are representative of heavy usage instead of choosing randomly?' },
  { speaker: 'spk3', text: 'That works for me. We could take the top twenty accounts by streaming hours and invite them into an early access program.' },
  { speaker: 'spk2', text: 'Fine, but I want a hard rollback trigger. If the ninety fifth percentile latency crosses one and a half seconds for more than five minutes, we revert automatically.' },
  { speaker: 'spk1', text: 'Agreed. Can you own the alerting setup, George? You already have the dashboards from the load test.' },
  { speaker: 'spk2', text: 'Yes, I can have the alerts wired up by Thursday. I will also add a synthetic probe that streams a known audio file every ten minutes.' },
  { speaker: 'spk3', text: 'While we are at it, we should decide on pricing for the diarization add-on. Sales keeps asking, and we have been vague for two quarters.' },
  { speaker: 'spk1', text: 'Let us not mix topics. Pricing deserves its own meeting with the finance team in the room.' },
  { speaker: 'spk3', text: 'Fair enough, but can we at least commit to a date? I suggest we hold the pricing review next Tuesday.' },
  { speaker: 'spk1', text: 'Tuesday works. I will send the invite this afternoon and attach the usage report so everyone comes prepared.' },
  { speaker: 'spk2', text: 'One more thing on the rollout. The consent banner needs legal review before we enable recording for any European customer.' },
  { speaker: 'spk1', text: 'Legal already approved the banner copy last month. I will forward you the sign-off so we have a paper trail.' },
  { speaker: 'spk2', text: 'Perfect, that removes my last blocker. Then I am comfortable starting the rollout on Monday.' },
  { speaker: 'spk3', text: 'Monday it is. I will prepare the early access invitations for the top accounts and coordinate with support so they know what is coming.' },
  { speaker: 'spk1', text: 'Excellent. So to summarize, we start with the heavy usage cohort on Monday, alerts go live Thursday, and the automatic rollback fires at one and a half seconds.' },
  { speaker: 'spk2', text: 'Correct. And I will circulate the load test summary tonight so everyone can see the baseline before we begin.' },
  { speaker: 'spk3', text: 'Sounds like a plan. Thanks everyone, this was a productive one.' },
];

const apiKey = env.ELEVENLABS_API_KEY;
if (!apiKey) {
  console.error('ELEVENLABS_API_KEY missing');
  process.exit(1);
}

async function tts(voiceId: string, text: string): Promise<Int16Array> {
  const res = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=pcm_16000`,
    {
      method: 'POST',
      headers: { 'xi-api-key': apiKey!, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' }),
    },
  );
  if (!res.ok) throw new Error(`TTS failed ${res.status}: ${await res.text()}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  // pcm_16000 = raw s16le mono @16k
  return new Int16Array(buf.buffer, 0, Math.floor(buf.byteLength / 2));
}

function wavHeader(numSamples: number): Buffer {
  const dataBytes = numSamples * 2;
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); // PCM chunk size
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(SAMPLE_RATE, 24);
  h.writeUInt32LE(SAMPLE_RATE * 2, 28); // byte rate
  h.writeUInt16LE(2, 32); // block align
  h.writeUInt16LE(16, 34); // bits
  h.write('data', 36);
  h.writeUInt32LE(dataBytes, 40);
  return h;
}

const outDir = resolve(import.meta.dirname, '../fixtures/bakeoff');
mkdirSync(outDir, { recursive: true });

const gapSamples = Math.round((GAP_MS / 1000) * SAMPLE_RATE);
const chunks: Int16Array[] = [];
const segments: Array<{
  speakerId: string;
  startMs: number;
  endMs: number;
  text: string;
  words: string[];
}> = [];

let cursor = Math.round(0.5 * SAMPLE_RATE); // 500 ms lead-in silence
chunks.push(new Int16Array(cursor));

for (const [i, line] of SCRIPT.entries()) {
  const voice = VOICES[line.speaker];
  process.stdout.write(`[${i + 1}/${SCRIPT.length}] ${line.speaker} …`);
  const pcm = await tts(voice.voiceId, line.text);
  const startMs = Math.round((cursor / SAMPLE_RATE) * 1000);
  const endMs = Math.round(((cursor + pcm.length) / SAMPLE_RATE) * 1000);
  segments.push({
    speakerId: line.speaker,
    startMs,
    endMs,
    text: line.text,
    words: line.text.split(/\s+/),
  });
  chunks.push(pcm, new Int16Array(gapSamples));
  cursor += pcm.length + gapSamples;
  console.log(` ${(pcm.length / SAMPLE_RATE).toFixed(1)}s @ ${(startMs / 1000).toFixed(1)}s`);
}
chunks.push(new Int16Array(SAMPLE_RATE)); // 1 s tail silence
cursor += SAMPLE_RATE;

const all = new Int16Array(cursor);
let off = 0;
for (const c of chunks) {
  all.set(c, off);
  off += c.length;
}

const wavPath = resolve(outDir, 'reference.wav');
writeFileSync(wavPath, Buffer.concat([wavHeader(all.length), Buffer.from(all.buffer)]));

const refPath = resolve(outDir, 'reference.json');
writeFileSync(
  refPath,
  JSON.stringify(
    {
      description:
        'Ground truth for fixtures/bakeoff/reference.wav. Generated by ' +
        'scripts/make-bakeoff-fixture.ts: each segment is a separate ElevenLabs ' +
        'TTS utterance (distinct voice per speaker), so speaker labels and ' +
        'sample ranges are exact by construction.',
      sampleRate: SAMPLE_RATE,
      gapMs: GAP_MS,
      voices: Object.fromEntries(
        Object.entries(VOICES).map(([k, v]) => [k, v.description]),
      ),
      durationMs: Math.round((all.length / SAMPLE_RATE) * 1000),
      segments,
    },
    null,
    2,
  ),
);

console.log(`\nwrote ${wavPath} (${(all.length / SAMPLE_RATE).toFixed(1)}s, ${((all.length * 2 + 44) / 1e6).toFixed(1)} MB)`);
console.log(`wrote ${refPath} (${segments.length} segments, ${new Set(segments.map((s) => s.speakerId)).size} speakers)`);
