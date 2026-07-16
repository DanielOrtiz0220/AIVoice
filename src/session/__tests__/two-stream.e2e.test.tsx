// @vitest-environment jsdom
/**
 * AIV-25 two-stream SessionProvider tests (Task 24) — the live path with
 * "Capture remote call" over mocked adapter/capture/tab modules:
 *
 *  - toggle ON → TWO adapter instances (two sockets) and TWO token mints
 *    (temp tokens are single-use); deltas stamped source:'mic'|'tab' with
 *    prefixed speaker/turn ids (no label-space collisions);
 *  - tab word timestamps are wallclock-offset onto the session timeline;
 *  - picker denied → mic-only session + dismissible notice;
 *  - tab share ends mid-session → mic continues + notice, tab torn down;
 *  - toggle OFF → single adapter, single mint, legacy untagged deltas;
 *  - the session buffer tees MIC frames only (repair pass input).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import type { TranscriptEvent, VendorAdapterConfig } from '../../vendor/types';

// ---- module mocks (hoisted) --------------------------------------------------

const { adapters, mintMock, tabState } = vi.hoisted(() => {
  interface FakeAdapter {
    vendorName: string;
    handlers: Set<(e: TranscriptEvent) => void>;
    frames: Int16Array[];
    connected: boolean;
    disconnected: boolean;
    emit(e: TranscriptEvent): void;
  }
  return {
    adapters: [] as FakeAdapter[],
    mintMock: vi.fn(async () => `token-${Math.random()}`),
    tabState: {
      denyPicker: false,
      onEnded: null as (() => void) | null,
      tabFrames: [] as Int16Array[],
      pipelineStopped: false,
    },
  };
});

vi.mock('../../vendor/assemblyai', () => {
  class AssemblyAIAdapter {
    vendorName = 'assemblyai';
    handlers = new Set<(e: TranscriptEvent) => void>();
    frames: Int16Array[] = [];
    connected = false;
    disconnected = false;
    constructor() {
      adapters.push(this as never);
    }
    onEvent(fn: (e: TranscriptEvent) => void) {
      this.handlers.add(fn);
      return () => this.handlers.delete(fn);
    }
    async connect(config: VendorAdapterConfig) {
      await config.getToken();
      this.connected = true;
      this.emit({ type: 'session', state: 'open', sessionId: `s${adapters.length}` });
    }
    async disconnect() {
      this.disconnected = true;
      this.emit({ type: 'session', state: 'closed' });
    }
    sendAudio(frame: Int16Array) {
      this.frames.push(frame);
    }
    emit(e: TranscriptEvent) {
      for (const fn of this.handlers) fn(e);
    }
  }
  return { AssemblyAIAdapter };
});

vi.mock('../../api/client', () => ({ mintAssemblyAIToken: mintMock }));

const micFrameSink: { onFrame: ((f: Int16Array) => void) | null } = { onFrame: null };
vi.mock('../../audio/capture', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../audio/capture')>();
  return {
    ...original,
    startCapture: vi.fn(async (onFrame: (f: Int16Array) => void) => {
      micFrameSink.onFrame = onFrame;
      return { contextSampleRate: 48000, stop: vi.fn(async () => {}) };
    }),
    stopCapture: vi.fn(async () => {}),
  };
});

vi.mock('../../capture/two-stream', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../capture/two-stream')>();
  return {
    ...original, // tagTranscriptEvent etc. stay REAL
    requestTabAudio: vi.fn(async () => {
      if (tabState.denyPicker) throw new original.TabCaptureDeniedError();
      return { getTracks: () => [] } as unknown as MediaStream;
    }),
    startTabPipeline: vi.fn(
      async (
        _stream: MediaStream,
        onFrame: (f: Int16Array) => void,
        opts?: { onEnded?: () => void },
      ) => {
        tabState.onEnded = opts?.onEnded ?? null;
        tabState.tabFrames = [];
        const push = (f: Int16Array) => {
          tabState.tabFrames.push(f);
          onFrame(f);
        };
        (tabState as { push?: typeof push }).push = push;
        return {
          contextSampleRate: 48000,
          stop: vi.fn(async () => {
            tabState.pipelineStopped = true;
          }),
        };
      },
    ),
  };
});

import { SessionProvider, useSession } from '../SessionProvider';

// ---- harness -----------------------------------------------------------------

let session: ReturnType<typeof useSession>;
function Probe() {
  session = useSession();
  return (
    <div>
      <span data-testid="phase">{session.phase}</span>
      <span data-testid="tab-notice">{session.tabNotice ?? ''}</span>
    </div>
  );
}

function renderProvider() {
  window.history.replaceState(null, '', '/?source=live');
  return render(
    <SessionProvider>
      <Probe />
    </SessionProvider>,
  );
}

function finalEvent(turnId: string, speakerId: string, startMs: number, text: string): TranscriptEvent {
  return {
    type: 'final',
    turnId,
    text,
    words: [
      { text, speakerId, attribution: 'FINALIZED', startMs, endMs: startMs + 300 },
    ],
  };
}

beforeEach(() => {
  localStorage.clear();
  adapters.length = 0;
  mintMock.mockClear();
  tabState.denyPicker = false;
  tabState.onEnded = null;
  tabState.pipelineStopped = false;
  micFrameSink.onFrame = null;
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('two-stream live session (captureTab on)', () => {
  it('opens two sockets with two token mints; deltas stamped + ids prefixed; buffer tees mic only', async () => {
    renderProvider();
    act(() => session.setCaptureTab(true));
    await act(() => session.start());

    expect(screen.getByTestId('phase').textContent).toBe('recording');
    expect(adapters).toHaveLength(2); // mic + tab adapters
    expect(mintMock).toHaveBeenCalledTimes(2); // single-use tokens: one each

    const [mic, tab] = adapters;
    // Both vendors emit ids from the SAME space — prefixing keeps them apart.
    act(() => {
      mic.emit(finalEvent('turn_0', 'speaker_A', 100, 'local hello'));
      tab.emit(finalEvent('turn_0', 'speaker_A', 50, 'remote hello'));
    });

    const deltas = session.store!.getDeltas();
    expect(deltas).toHaveLength(2);
    const [d0, d1] = deltas;
    if (d0.kind !== 'turn-final' || d1.kind !== 'turn-final') throw new Error('kinds');
    expect(d0.source).toBe('mic');
    expect(d0.turnId).toBe('mic:turn_0');
    expect(d0.speakerId).toBe('mic:speaker_A');
    expect(d1.source).toBe('tab');
    expect(d1.turnId).toBe('tab:turn_0');
    expect(d1.speakerId).toBe('tab:speaker_A');
    expect(d0.speakerId).not.toBe(d1.speakerId); // no collision
    // Distinct labels in the shared map.
    expect(session.labels!.labelFor('mic:speaker_A')).not.toBe(
      session.labels!.labelFor('tab:speaker_A'),
    );
    // Tab timestamps are wallclock-offset (tab connected after session start,
    // so its 50ms word lands at >= 50 on the session timeline).
    expect(d1.words[0].startMs).toBeGreaterThanOrEqual(50);

    // Mic frames reach the mic adapter; tab frames never reach it (and the
    // session buffer only sees mic frames — repair pass stays mic-only).
    micFrameSink.onFrame?.(new Int16Array(800));
    expect(mic.frames).toHaveLength(1);
    expect(tab.frames).toHaveLength(0);

    await act(() => session.stop());
    expect(mic.disconnected).toBe(true);
    expect(tab.disconnected).toBe(true);
    expect(tabState.pipelineStopped).toBe(true);
  });

  it('picker denied → mic-only session + dismissible notice', async () => {
    tabState.denyPicker = true;
    renderProvider();
    act(() => session.setCaptureTab(true));
    await act(() => session.start());

    expect(screen.getByTestId('phase').textContent).toBe('recording');
    expect(adapters).toHaveLength(1); // mic only
    expect(mintMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('tab-notice').textContent).toContain('declined');

    // Mic-only sessions keep the LEGACY untagged delta shape.
    act(() => adapters[0].emit(finalEvent('turn_0', 'speaker_A', 0, 'hi')));
    const d = session.store!.getDeltas()[0];
    if (d.kind !== 'turn-final') throw new Error('kind');
    expect('source' in d).toBe(false);
    expect(d.speakerId).toBe('speaker_A');

    act(() => session.dismissTabNotice());
    expect(screen.getByTestId('tab-notice').textContent).toBe('');
    await act(() => session.stop());
  });

  it('tab share ends mid-session → mic continues + notice; tab adapter torn down', async () => {
    renderProvider();
    act(() => session.setCaptureTab(true));
    await act(() => session.start());
    const [mic, tab] = adapters;

    await act(async () => {
      tabState.onEnded?.(); // user hit Chrome's "Stop sharing"
    });

    expect(screen.getByTestId('phase').textContent).toBe('recording'); // mic unaffected
    expect(screen.getByTestId('tab-notice').textContent).toContain('Tab sharing ended');
    expect(tab.disconnected).toBe(true);
    expect(mic.disconnected).toBe(false);

    // Mic keeps appending after the tab ends.
    act(() => mic.emit(finalEvent('turn_1', 'speaker_A', 9000, 'still here')));
    expect(session.store!.getDeltas().length).toBeGreaterThan(0);
    await act(() => session.stop());
  });

  it('non-fatal tab adapter error → notice + tab teardown, mic keeps recording', async () => {
    renderProvider();
    act(() => session.setCaptureTab(true));
    await act(() => session.start());
    const [mic, tab] = adapters;

    await act(async () => {
      tab.emit({ type: 'error', error: new Error('socket died'), fatal: true });
    });

    expect(screen.getByTestId('phase').textContent).toBe('recording');
    expect(screen.getByTestId('tab-notice').textContent).toContain('socket died');
    expect(tab.disconnected).toBe(true);
    expect(mic.disconnected).toBe(false);
    await act(() => session.stop());
  });
});

describe('single-stream live session (captureTab off — default)', () => {
  it('one socket, one mint, legacy untagged deltas', async () => {
    renderProvider();
    expect(session.captureTab).toBe(false);
    await act(() => session.start());

    expect(adapters).toHaveLength(1);
    expect(mintMock).toHaveBeenCalledTimes(1);
    act(() => adapters[0].emit(finalEvent('turn_0', 'speaker_A', 0, 'hello')));
    const d = session.store!.getDeltas()[0];
    if (d.kind !== 'turn-final') throw new Error('kind');
    expect(d.turnId).toBe('turn_0');
    expect(d.speakerId).toBe('speaker_A');
    expect('source' in d).toBe(false);
    await act(() => session.stop());
  });
});
