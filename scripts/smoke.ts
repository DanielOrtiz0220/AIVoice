/**
 * Provisioning smoke test (npm run smoke).
 *
 * Verifies the connected accounts work with real keys:
 *  1. AssemblyAI: mints a temp streaming token (asserts 200 + non-empty token).
 *  2. Anthropic: minimal Messages call with claude-sonnet-5, falling back to
 *     claude-opus-4-8. If BOTH are rejected, prints the account's available
 *     model list and flags the ticket model IDs as "verify against live
 *     account" — that is NOT a scaffold failure (exit 0), per plan Task 3.
 *
 * Key values are never printed.
 */
import { env } from '../server/env.ts';

let failures = 0;

function pass(msg: string) {
  console.log(`PASS  ${msg}`);
}
function fail(msg: string) {
  failures += 1;
  console.error(`FAIL  ${msg}`);
}
function warn(msg: string) {
  console.warn(`WARN  ${msg}`);
}

async function smokeAssemblyAI(): Promise<void> {
  try {
    // NOTE: verified live 2026-07-15 — the v3 token mint is a GET (POST → 405).
    const res = await fetch(
      'https://streaming.assemblyai.com/v3/token?expires_in_seconds=60',
      { method: 'GET', headers: { Authorization: env.ASSEMBLYAI_API_KEY } },
    );
    if (res.status !== 200) {
      fail(`AssemblyAI token mint returned ${res.status}: ${await res.text()}`);
      return;
    }
    const body = (await res.json()) as { token?: string };
    if (typeof body.token === 'string' && body.token.length > 0) {
      pass(`AssemblyAI temp token minted (length ${body.token.length})`);
    } else {
      fail('AssemblyAI token mint returned 200 but no token field');
    }
  } catch (e) {
    fail(`AssemblyAI token mint threw: ${(e as Error).message}`);
  }
}

async function tryClaudeModel(model: string): Promise<{ ok: boolean; status: number; detail: string }> {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 16,
      messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
    }),
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, detail: text };
}

async function listClaudeModels(): Promise<string[]> {
  const res = await fetch('https://api.anthropic.com/v1/models?limit=50', {
    headers: {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
  });
  if (!res.ok) return [];
  const body = (await res.json()) as { data?: Array<{ id: string }> };
  return (body.data ?? []).map((m) => m.id);
}

async function smokeClaude(): Promise<void> {
  const primary = 'claude-sonnet-5';
  const fallback = 'claude-opus-4-8';
  try {
    const first = await tryClaudeModel(primary);
    if (first.ok) {
      pass(`Anthropic Messages call succeeded with ${primary}`);
      return;
    }
    warn(`Anthropic rejected ${primary} (${first.status}); trying ${fallback}`);
    const second = await tryClaudeModel(fallback);
    if (second.ok) {
      pass(`Anthropic Messages call succeeded with ${fallback}`);
      return;
    }
    if (first.status === 401 || second.status === 401) {
      fail(`Anthropic key rejected (401): ${second.detail}`);
      return;
    }
    // Both ticket model IDs rejected — verify against live account, per plan.
    warn(`Anthropic rejected both ticket model IDs (${primary}, ${fallback}).`);
    const models = await listClaudeModels();
    if (models.length > 0) {
      console.log('Available models on this account:');
      for (const id of models) console.log(`  - ${id}`);
    } else {
      console.log('Could not list available models.');
    }
    warn(
      'VERIFY-AGAINST-LIVE-ACCOUNT: ticket model IDs not available; ' +
        'confirm the intended model IDs with the account owner. ' +
        '(Not treated as a scaffold failure.)',
    );
  } catch (e) {
    fail(`Anthropic call threw: ${(e as Error).message}`);
  }
}

await smokeAssemblyAI();
await smokeClaude();

if (failures > 0) {
  console.error(`\nSmoke test finished with ${failures} failure(s).`);
  process.exit(1);
}
console.log('\nSmoke test finished: all checks passed (see WARN lines for verify-live items).');
