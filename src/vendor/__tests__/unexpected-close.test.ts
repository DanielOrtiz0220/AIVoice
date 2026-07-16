/**
 * Unexpected WebSocket close handling across all three live adapters
 * (review Major 3): a close that was NOT user-initiated (disconnect())
 * and NOT a graceful vendor end (Termination / EndOfTranscript /
 * { finished }) must surface as a FATAL `error` event — never a silent
 * `session closed` — so the provider can leave "recording" instead of
 * silently dropping audio frames. Auth failures (1008), network drops
 * (1006) and unclean closes are the real-world cases.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AssemblyAIAdapter } from '../assemblyai';
import { SpeechmaticsAdapter } from '../speechmatics';
import { SonioxAdapter } from '../soniox';
import type { TranscriptEvent, VendorAdapterConfig } from '../types';
import { FakeWebSocket } from './fake-websocket';

const config: VendorAdapterConfig = {
  sampleRate: 16000,
  encoding: 'pcm_s16le',
  getToken: async () => 'tok',
};

function collect(adapter: { onEvent(fn: (e: TranscriptEvent) => void): () => void }) {
  const events: TranscriptEvent[] = [];
  adapter.onEvent((e) => events.push(e));
  return events;
}

const fatalErrors = (events: TranscriptEvent[]) =>
  events.filter((e): e is Extract<TranscriptEvent, { type: 'error' }> => e.type === 'error');

/** The adapters `await getToken()` before opening the socket — wait for it. */
async function socket(index = 0): Promise<FakeWebSocket> {
  for (let i = 0; i < 20 && FakeWebSocket.instances.length <= index; i++) {
    await Promise.resolve();
  }
  const ws = FakeWebSocket.instances[index];
  if (!ws) throw new Error('socket was never created');
  return ws;
}

beforeEach(() => {
  FakeWebSocket.reset();
  vi.stubGlobal('WebSocket', FakeWebSocket);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('AssemblyAIAdapter unexpected close', () => {
  async function connect() {
    const adapter = new AssemblyAIAdapter();
    const events = collect(adapter);
    const connecting = adapter.connect(config);
    const ws = await socket();
    ws.serverOpen();
    await connecting;
    return { adapter, events, ws };
  }

  it('1008 policy close (auth failure) → fatal error, then session closed', async () => {
    const { events, ws } = await connect();
    ws.serverClose(1008, 'Unauthorized', false);
    const errs = fatalErrors(events);
    expect(errs).toHaveLength(1);
    expect(errs[0].fatal).toBe(true);
    expect(errs[0].error.message).toContain('1008');
    expect(errs[0].error.message).toContain('Unauthorized');
    expect(events.at(-1)).toEqual({ type: 'session', state: 'closed' });
  });

  it('1006 abnormal close (network drop) → fatal error', async () => {
    const { events, ws } = await connect();
    ws.serverClose(1006, '', false);
    expect(fatalErrors(events)).toHaveLength(1);
  });

  it('user-initiated disconnect() → NO error event', async () => {
    const { adapter, events, ws } = await connect();
    const disconnecting = adapter.disconnect();
    ws.serverClose(1000, '', true);
    await disconnecting;
    expect(fatalErrors(events)).toHaveLength(0);
    expect(events.at(-1)).toEqual({ type: 'session', state: 'closed' });
  });

  it('server Termination followed by close → NO error event (graceful end)', async () => {
    const { events, ws } = await connect();
    ws.serverMessage(JSON.stringify({ type: 'Termination' }));
    ws.serverClose(1000, '', true);
    expect(fatalErrors(events)).toHaveLength(0);
  });
});

describe('SpeechmaticsAdapter unexpected close', () => {
  async function connect() {
    const adapter = new SpeechmaticsAdapter();
    const events = collect(adapter);
    const connecting = adapter.connect(config);
    const ws = await socket();
    ws.serverOpen();
    ws.serverMessage(JSON.stringify({ message: 'RecognitionStarted', id: 's1' }));
    await connecting;
    return { adapter, events, ws };
  }

  it('unexpected close → fatal error; disconnect() close does not', async () => {
    const { events, ws } = await connect();
    ws.serverClose(1011, 'internal error', false);
    const errs = fatalErrors(events);
    expect(errs).toHaveLength(1);
    expect(errs[0].error.message).toContain('speechmatics');
    expect(errs[0].error.message).toContain('1011');

    // Second session: clean user-initiated stop emits no error.
    FakeWebSocket.reset();
    const second = new SpeechmaticsAdapter();
    const events2 = collect(second);
    const connecting = second.connect(config);
    const ws2 = await socket();
    ws2.serverOpen();
    ws2.serverMessage(JSON.stringify({ message: 'RecognitionStarted' }));
    await connecting;
    const disconnecting = second.disconnect();
    ws2.serverClose(1000, '', true);
    await disconnecting;
    expect(fatalErrors(events2)).toHaveLength(0);
  });
});

describe('SonioxAdapter unexpected close', () => {
  async function connect() {
    const adapter = new SonioxAdapter();
    const events = collect(adapter);
    const connecting = adapter.connect(config);
    const ws = await socket();
    ws.serverOpen();
    await connecting;
    return { adapter, events, ws };
  }

  it('unexpected close → fatal error; { finished } end close does not', async () => {
    const { events, ws } = await connect();
    ws.serverClose(1006, '', false);
    const errs = fatalErrors(events);
    expect(errs).toHaveLength(1);
    expect(errs[0].error.message).toContain('soniox');

    // Graceful vendor end: { finished: true } then close → no error.
    FakeWebSocket.reset();
    const second = new SonioxAdapter();
    const events2 = collect(second);
    const connecting = second.connect(config);
    const ws2 = await socket();
    ws2.serverOpen();
    await connecting;
    ws2.serverMessage(JSON.stringify({ tokens: [], finished: true }));
    ws2.serverClose(1000, '', true);
    expect(fatalErrors(events2)).toHaveLength(0);
  });
});
