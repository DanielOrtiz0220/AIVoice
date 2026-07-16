/**
 * Streaming Claude client for the copilot: POSTs the request through the
 * same-origin /api/claude passthrough and parses the Anthropic Messages SSE
 * stream. ALL SSE parsing lives in parseAnthropicSSE below — one isolated
 * function, per the plan.
 */
import { streamClaude, type ClaudeRequest } from '../api/client';

interface AnthropicSSEData {
  type?: string;
  delta?: { type?: string; text?: string };
  error?: { type?: string; message?: string };
}

/**
 * Parse an Anthropic Messages SSE byte stream into text deltas.
 * Yields the `delta.text` of every `content_block_delta` / `text_delta`
 * event in order; throws on an `error` event. Everything else
 * (message_start, ping, content_block_start/stop, message_delta, …) is
 * ignored by design.
 */
export async function* parseAnthropicSSE(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<string, void, void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      // SSE events are separated by a blank line.
      let sep: number;
      while ((sep = buffer.indexOf('\n\n')) !== -1) {
        const rawEvent = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        const text = handleEvent(rawEvent);
        if (text !== undefined) yield text;
      }
    }
  } finally {
    reader.releaseLock();
  }

  function handleEvent(rawEvent: string): string | undefined {
    const dataLines = rawEvent
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart());
    if (dataLines.length === 0) return undefined;
    let data: AnthropicSSEData;
    try {
      data = JSON.parse(dataLines.join('\n')) as AnthropicSSEData;
    } catch {
      return undefined; // tolerate non-JSON keep-alives
    }
    if (data.type === 'error') {
      throw new Error(`anthropic stream error: ${data.error?.message ?? 'unknown'}`);
    }
    if (data.type === 'content_block_delta' && data.delta?.type === 'text_delta') {
      return data.delta.text ?? '';
    }
    return undefined;
  }
}

/**
 * POST the request and yield assistant text deltas as they stream in.
 * Aborting the signal cancels the fetch/stream cleanly (the generator
 * finishes; an AbortError is swallowed as normal termination upstream).
 */
export async function* streamClaudeText(
  request: ClaudeRequest,
  opts?: { signal?: AbortSignal },
): AsyncGenerator<string, void, void> {
  const body = await streamClaude(request, { signal: opts?.signal });
  yield* parseAnthropicSSE(body);
}
