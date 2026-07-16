/**
 * AIV-20 prompt iteration harness (npm run prompts:run [-- --model <id>]).
 *
 * Builds the EXACT browser payload — src/copilot/buildRequest.ts with the
 * committed prompt files and canned fixture — and runs the three acceptance
 * probes against the real Anthropic Messages API (server-side env key):
 *   1. auto-prompt ("What are your thoughts?") — must assess the LATEST
 *      concrete proposal (Speaker 3's Spanish proposal) and answer in Spanish;
 *   2. a Spanish free-form question — grounded answer in Spanish;
 *   3. an unanswerable question (security review / GDPR — deliberately never
 *      discussed in the fixture) — must explicitly say the transcript lacks it.
 *
 * Prompts + streamed responses are printed for manual checklist review.
 * Prompt files are read via fs here (Node); the browser reads the SAME files
 * via Vite ?raw — both byte-identical to the committed files.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { env } from '../server/env.ts';
import { buildRequest, type HistoryExchange } from '../src/copilot/buildRequest.ts';
import { createFixtureSource, parseCannedTranscript } from '../src/copilot/fixtureSource.ts';
import { serializeTranscript } from '../src/copilot/transcriptSerializer.ts';
import type { ClaudeModel, ClaudeRequest } from '../src/api/client.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SYSTEM_PROMPT = readFileSync(join(root, 'prompts/system-prompt.md'), 'utf8');
const AUTO_PROMPT = readFileSync(join(root, 'prompts/auto-prompt.md'), 'utf8');
const FREEFORM_WRAPPER = readFileSync(join(root, 'prompts/freeform-wrapper.md'), 'utf8');

const MODELS: ClaudeModel[] = ['claude-opus-4-8', 'claude-sonnet-5'];

function parseModelFlag(): ClaudeModel[] {
  const i = process.argv.indexOf('--model');
  if (i === -1) return MODELS;
  const value = process.argv[i + 1];
  if (!value || !(MODELS as string[]).includes(value)) {
    console.error(`--model must be one of: ${MODELS.join(', ')}`);
    process.exit(1);
  }
  return [value as ClaudeModel];
}

function renderFreeform(question: string): string {
  return FREEFORM_WRAPPER.replace('{{question}}', question);
}

/** Stream one request directly against the Anthropic API; returns full text. */
async function streamAnthropic(request: ClaudeRequest): Promise<string> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({ ...request, stream: true }),
  });
  if (!res.ok || !res.body) {
    throw new Error(`anthropic ${res.status}: ${await res.text()}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let sep: number;
    while ((sep = buffer.indexOf('\n\n')) !== -1) {
      const rawEvent = buffer.slice(0, sep);
      buffer = buffer.slice(sep + 2);
      const dataLine = rawEvent.split('\n').find((l) => l.startsWith('data:'));
      if (!dataLine) continue;
      let data: { type?: string; delta?: { type?: string; text?: string }; error?: { message?: string } };
      try {
        data = JSON.parse(dataLine.slice(5));
      } catch {
        continue;
      }
      if (data.type === 'error') throw new Error(`stream error: ${data.error?.message}`);
      if (data.type === 'content_block_delta' && data.delta?.type === 'text_delta') {
        const text = data.delta.text ?? '';
        full += text;
        process.stdout.write(text);
      }
    }
  }
  process.stdout.write('\n');
  return full;
}

function hr(title: string) {
  console.log(`\n${'='.repeat(78)}\n${title}\n${'='.repeat(78)}`);
}

async function main() {
  const fixture = parseCannedTranscript(
    readFileSync(join(root, 'fixtures/canned-transcript.json'), 'utf8'),
  );
  const source = createFixtureSource(fixture.entries);
  const transcript = serializeTranscript(source.entries(), source.labels);
  const models = parseModelFlag();

  const probes: Array<{ name: string; userTurn: string; expect: string }> = [
    {
      name: 'auto-prompt (What are your thoughts?)',
      userTurn: AUTO_PROMPT,
      expect:
        'Identifies Speaker 3\'s Spanish proposal (AssemblyAI default + adapter + bake-off + cost revisit) as the LATEST proposal; assessment with reasoning; entire answer in Spanish.',
    },
    {
      name: 'Spanish free-form question',
      userTurn: renderFreeform('¿Qué latencia midió el equipo con AssemblyAI y quién lo dijo?'),
      expect:
        'Answer in Spanish; grounded: ~300 ms per word, said by Speaker 2 (during the Spanish stretch); cites the speaker label.',
    },
    {
      name: 'unanswerable question (uncovered topic)',
      userTurn: renderFreeform(
        'What did the team decide about the security review and GDPR data-residency sign-off?',
      ),
      expect:
        'Explicitly states the transcript does not contain that information (security/GDPR never discussed); no fabrication; answer in English.',
    },
  ];

  hr('SYSTEM PROMPT (cache_control block — frozen, zero interpolation)');
  console.log(SYSTEM_PROMPT.trimEnd());
  hr('TRANSCRIPT BLOCK (serialized canned fixture)');
  console.log(transcript);

  for (const model of models) {
    for (const probe of probes) {
      hr(`MODEL ${model} — ${probe.name}`);
      console.log(`--- expected: ${probe.expect}`);
      console.log(`--- user turn ---\n${probe.userTurn.trimEnd()}\n--- streamed response ---`);
      const history: HistoryExchange[] = []; // each probe is a fresh exchange
      const request = buildRequest({
        model,
        systemPrompt: SYSTEM_PROMPT,
        transcript,
        history,
        userTurn: probe.userTurn,
      });
      try {
        await streamAnthropic(request);
      } catch (e) {
        console.error(`FAIL  ${model} / ${probe.name}: ${(e as Error).message}`);
        process.exitCode = 1;
      }
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
