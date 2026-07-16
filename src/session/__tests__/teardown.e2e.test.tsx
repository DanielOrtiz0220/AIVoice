// @vitest-environment jsdom
/**
 * SessionProvider teardown paths (review Major 3 provider-side + Major 6):
 *
 *  - a FATAL mic-stream error (the adapters now surface unexpected socket
 *    closes as fatal errors) moves the session to phase 'error' AND tears
 *    down capture + adapters, so no mic/socket stays alive while the UI
 *    shows the error;
 *  - unmounting the provider while recording (hot reload / root unmount)
 *    stops mic + tab capture and disconnects both adapters.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act, waitFor } from '@testing-library/react';
import type { TranscriptEvent, VendorAdapterConfig } from '../../vendor/types';

const { adapters, captureState } = vi.hoisted(() => {
  interface FakeAdapter {
    handlers: Set<(e: TranscriptEvent) => void>;
    disconnected: boolean;
    emit(e: TranscriptEvent): void;
  }
  return {
    adapters: [] as FakeAdapter[],
    captureState: { started: 0, stopped: 0 },
  };
});

vi.mock('../../vendor/assemblyai', () => {
  class AssemblyAIAdapter {
    vendorName = 'assemblyai';
    handlers = new Set<(e: TranscriptEvent) => void>();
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
      this.emit({ type: 'session', state: 'open', sessionId: 's1' });
    }
    async disconnect() {
      this.disconnected = true;
    }
    sendAudio() {}
    emit(e: TranscriptEvent) {
      for (const fn of this.handlers) fn(e);
    }
  }
  return { AssemblyAIAdapter };
});

vi.mock('../../api/client', () => ({ mintAssemblyAIToken: vi.fn(async () => 'tok') }));

vi.mock('../../audio/capture', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../audio/capture')>();
  return {
    ...original,
    startCapture: vi.fn(async () => {
      captureState.started += 1;
      return {
        contextSampleRate: 48000,
        stop: vi.fn(async () => {
          captureState.stopped += 1;
        }),
      };
    }),
    stopCapture: vi.fn(async () => {}),
  };
});

import { SessionProvider, useSession } from '../SessionProvider';

let session: ReturnType<typeof useSession>;
function Probe() {
  session = useSession();
  return (
    <div>
      <span data-testid="phase">{session.phase}</span>
      <span data-testid="error">{session.error ?? ''}</span>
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

beforeEach(() => {
  localStorage.clear();
  adapters.length = 0;
  captureState.started = 0;
  captureState.stopped = 0;
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('fatal mic-stream error (unexpected socket close)', () => {
  it('moves to phase error and tears down capture + adapter', async () => {
    renderProvider();
    await act(() => session.start());
    expect(screen.getByTestId('phase').textContent).toBe('recording');
    expect(captureState.started).toBe(1);

    // The adapter surfaces an unexpected close (e.g. 1008 auth failure) as a
    // fatal error event.
    await act(async () => {
      adapters[0].emit({
        type: 'error',
        error: new Error('assemblyai connection closed unexpectedly (code 1008: Unauthorized)'),
        fatal: true,
      });
    });

    expect(screen.getByTestId('phase').textContent).toBe('error');
    expect(screen.getByTestId('error').textContent).toContain('1008');
    await waitFor(() => expect(captureState.stopped).toBe(1)); // mic released
    await waitFor(() => expect(adapters[0].disconnected).toBe(true));

    // Start is legal again from the error phase.
    await act(() => session.start());
    expect(screen.getByTestId('phase').textContent).toBe('recording');
  });

  it('a NON-fatal error keeps recording and keeps resources alive', async () => {
    renderProvider();
    await act(() => session.start());
    await act(async () => {
      adapters[0].emit({ type: 'error', error: new Error('transient hiccup'), fatal: false });
    });
    expect(screen.getByTestId('phase').textContent).toBe('recording');
    expect(captureState.stopped).toBe(0);
    expect(adapters[0].disconnected).toBe(false);
    await act(() => session.stop());
  });
});

describe('provider unmount while recording (review Major 6)', () => {
  it('stops capture and disconnects the adapter', async () => {
    const view = renderProvider();
    await act(() => session.start());
    expect(screen.getByTestId('phase').textContent).toBe('recording');
    expect(captureState.started).toBe(1);
    expect(captureState.stopped).toBe(0);

    view.unmount();

    await waitFor(() => expect(captureState.stopped).toBe(1));
    await waitFor(() => expect(adapters[0].disconnected).toBe(true));
  });
});
