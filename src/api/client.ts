/**
 * Typed fetch wrappers for the same-origin /api/* endpoints (server/index.ts).
 * No API key ever appears here — the server injects credentials.
 */

export interface AssemblyAITokenResponse {
  token: string;
  expiresInSeconds: number;
}

/** Mint a short-lived AssemblyAI streaming token via the server. */
export async function mintAssemblyAIToken(): Promise<string> {
  const res = await fetch('/api/assemblyai-token', { method: 'POST' });
  if (!res.ok) {
    throw new Error(`token mint failed: ${res.status} ${await res.text()}`);
  }
  const body = (await res.json()) as AssemblyAITokenResponse;
  if (!body.token) throw new Error('token mint returned no token');
  return body.token;
}

// ---- Claude SSE passthrough -------------------------------------------------

export type ClaudeModel = 'claude-opus-4-8' | 'claude-sonnet-5';

export interface ClaudeSystemBlock {
  type: 'text';
  text: string;
  cache_control?: { type: 'ephemeral' };
}

export interface ClaudeMessage {
  role: 'user' | 'assistant';
  content: string | Array<{ type: 'text'; text: string }>;
}

/** Request body per the pinned /api/claude contract. */
export interface ClaudeRequest {
  model: ClaudeModel;
  max_tokens?: number;
  system: ClaudeSystemBlock[];
  messages: ClaudeMessage[];
}

/**
 * POST /api/claude with stream:true and return the raw SSE byte stream.
 * SSE parsing into content_block_delta events lives in the copilot layer
 * (one isolated function, AIV-21) — this wrapper only owns transport typing.
 */
export async function streamClaude(
  request: ClaudeRequest,
  init?: { signal?: AbortSignal },
): Promise<ReadableStream<Uint8Array>> {
  const res = await fetch('/api/claude', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...request, stream: true }),
    signal: init?.signal,
  });
  if (!res.ok) {
    throw new Error(`claude request failed: ${res.status} ${await res.text()}`);
  }
  if (!res.body) throw new Error('claude response has no body');
  return res.body;
}
