import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAnthropicSSE, streamClaudeText } from './claudeClient';
import type { ClaudeRequest } from '../api/client';

function sseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

const delta = (text: string) =>
  `event: content_block_delta\ndata: ${JSON.stringify({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text },
  })}\n\n`;

async function collect(gen: AsyncGenerator<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const t of gen) out.push(t);
  return out;
}

describe('parseAnthropicSSE', () => {
  it('yields content_block_delta text_delta texts in order, ignoring other events', async () => {
    const stream = sseStream([
      'event: message_start\ndata: {"type":"message_start","message":{}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0}\n\n',
      delta('Hola'),
      'event: ping\ndata: {"type":"ping"}\n\n',
      delta(', equipo'),
      delta('.'),
      'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ]);
    expect(await collect(parseAnthropicSSE(stream))).toEqual(['Hola', ', equipo', '.']);
  });

  it('handles events split across arbitrary chunk boundaries', async () => {
    const full = delta('first') + delta('second');
    const chunks = [];
    for (let i = 0; i < full.length; i += 7) chunks.push(full.slice(i, i + 7));
    expect(await collect(parseAnthropicSSE(sseStream(chunks)))).toEqual(['first', 'second']);
  });

  it('throws on an anthropic error event', async () => {
    const stream = sseStream([
      'event: error\ndata: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n',
    ]);
    await expect(collect(parseAnthropicSSE(stream))).rejects.toThrow(/Overloaded/);
  });

  it('ignores non-JSON data lines (keep-alives)', async () => {
    const stream = sseStream(['data: not-json\n\n', delta('ok')]);
    expect(await collect(parseAnthropicSSE(stream))).toEqual(['ok']);
  });
});

describe('streamClaudeText', () => {
  afterEach(() => vi.restoreAllMocks());

  const request: ClaudeRequest = {
    model: 'claude-opus-4-8',
    system: [{ type: 'text', text: 's', cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: 'q' }],
  };

  it('POSTs to /api/claude with stream:true and yields parsed deltas', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(sseStream([delta('a'), delta('b')]), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    expect(await collect(streamClaudeText(request))).toEqual(['a', 'b']);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/claude');
    expect(JSON.parse(init?.body as string)).toMatchObject({
      model: 'claude-opus-4-8',
      stream: true,
    });
  });

  it('aborting the signal is passed to fetch (clean cancel path)', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        );
      });
    });
    const controller = new AbortController();
    const iterate = collect(streamClaudeText(request, { signal: controller.signal }));
    controller.abort();
    await expect(iterate).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('throws with status detail on non-OK responses', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{"error":"model must be one of: …"}', { status: 400 }),
    );
    await expect(collect(streamClaudeText(request))).rejects.toThrow(/400/);
  });
});
