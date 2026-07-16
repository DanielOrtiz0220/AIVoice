// @vitest-environment jsdom
/**
 * AIV-23 replay-mode E2E (plan Task 19) — the REAL component tree
 * (<App/> → SessionProvider → ReplayAdapter over the committed trace →
 * panes + copilot + download) with only the Claude proxy mocked via a
 * fetch stub. No mic, no sockets.
 *
 * Acceptance path:
 *   Start → panes appear and converge on the speaker-correction; the store
 *   delta count only grows. Stop → DOM retained, copilot still usable: the
 *   request body snapshot carries the FULL serialized live transcript with
 *   the cache_control block order intact. Restart → fresh sessionId, zero
 *   panes, empty store + copilot history.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act, fireEvent, waitFor } from '@testing-library/react';
import App from '../../App';
import type { ClaudeRequest } from '../../api/client';
import { SYSTEM_PROMPT } from '../../copilot/prompts';
import { TRANSCRIPT_BLOCK_HEADER } from '../../copilot/buildRequest';

/** Trace timeline: last event (session closed) at 5500 ms. */
const TRACE_MS = 6_000;

function setSearch(search: string) {
  window.history.replaceState(null, '', `/${search}`);
}

/** Claude proxy stub: records bodies, streams one text delta, completes. */
function stubClaudeFetch() {
  const encoder = new TextEncoder();
  const bodies: ClaudeRequest[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    if (!String(url).includes('/api/claude')) {
      throw new Error(`unexpected fetch in replay E2E: ${String(url)}`);
    }
    bodies.push(JSON.parse(init?.body as string) as ClaudeRequest);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: 'content_block_delta',
              delta: { type: 'text_delta', text: 'Grounded answer.' },
            })}\n\n`,
          ),
        );
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  return { fetchImpl, bodies };
}

let bodies: ClaudeRequest[];
const originalFetch = globalThis.fetch;

beforeEach(() => {
  const stub = stubClaudeFetch();
  bodies = stub.bodies;
  globalThis.fetch = stub.fetchImpl;
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
  setSearch('');
});

function paneIds(): string[] {
  return [...document.querySelectorAll('.pane')].map(
    (p) => p.getAttribute('data-speaker-id') ?? '',
  );
}

function paneText(speakerId: string): string {
  return (
    document.querySelector(`.pane[data-speaker-id="${speakerId}"] .pane-body`)?.textContent ?? ''
  );
}

function sessionIdAttr(): string {
  return document.querySelector('.app')?.getAttribute('data-session-id') ?? '';
}

const startButton = () => screen.getByRole('button', { name: /start recording/i });
const stopButton = () => screen.getByRole('button', { name: /stop recording/i });

describe('AIV-23 replay-mode E2E', () => {
  it('Start → panes appear and converge; delta count only grows; Stop retains; copilot carries the full transcript; Restart is clean', async () => {
    vi.useFakeTimers();
    setSearch('?source=replay');
    render(<App />);

    // ---- idle topbar state ----
    expect(screen.getByText('Idle')).toBeTruthy();
    expect(screen.getByTestId('session-timer').textContent).toBe('00:00');
    expect(screen.getByText('no session')).toBeTruthy();

    // ---- Start: replay drives the same lifecycle as live ----
    await act(async () => {
      fireEvent.click(startButton());
    });
    expect(screen.getByText('Recording')).toBeTruthy();
    const firstSessionId = sessionIdAttr();
    expect(firstSessionId).toBeTruthy();

    // Delta count only grows while the trace replays.
    let lastCount = 0;
    let midpointPanes = 0;
    for (let t = 0; t < TRACE_MS; t += 500) {
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      const count = document.querySelectorAll('.pane .line').length;
      expect(count).toBeGreaterThanOrEqual(lastCount);
      lastCount = count;
      if (t === 2_500) midpointPanes = paneIds().length;
    }
    expect(midpointPanes).toBeGreaterThan(0); // panes appeared DURING replay

    // ---- convergence on the speaker-correction ----
    // turn_3 arrives FINALIZED on A ("Yes, our second quarter…") then a
    // speaker-correction moves it to B: the line must sit in B's pane.
    expect(paneIds()).toEqual(['A', 'B']);
    expect(paneText('B')).toContain('Yes, our second quarter numbers support it.');
    expect(paneText('A')).not.toContain('Yes, our second quarter');
    expect(screen.getByText('2 discovered · live')).toBeTruthy();

    // ---- Stop: freeze + retain ----
    await act(async () => {
      fireEvent.click(stopButton());
    });
    expect(screen.getByText('Session ended')).toBeTruthy();
    expect(screen.getByText('2 speakers · final transcript')).toBeTruthy();
    // DOM retained: both panes and all four lines still there.
    expect(paneIds()).toEqual(['A', 'B']);
    expect(document.querySelectorAll('.pane .line').length).toBe(4);
    const frozenClock = screen.getByTestId('session-timer').textContent;
    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });
    expect(screen.getByTestId('session-timer').textContent).toBe(frozenClock);

    // ---- copilot on the RETAINED transcript ----
    vi.useRealTimers();
    fireEvent.click(screen.getByRole('button', { name: /what are your thoughts/i }));
    await waitFor(() => expect(bodies.length).toBe(1));
    await screen.findByText('Grounded answer.');

    const body = bodies[0];
    // cache_control block order intact: system[0] = frozen prompt WITH the
    // cache breakpoint, system[1] = transcript block WITHOUT one.
    expect(body.system).toHaveLength(2);
    expect(body.system[0].text).toBe(SYSTEM_PROMPT);
    expect(body.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(body.system[1].cache_control).toBeUndefined();
    // Full serialized live transcript, current labels, conversation order.
    expect(body.system[1].text).toBe(
      `${TRANSCRIPT_BLOCK_HEADER}\n\n` +
        [
          "Speaker 1: Thanks for joining, let's review the budget.",
          'Speaker 2: I propose we increase the marketing budget by twenty percent next quarter.',
          'Speaker 1: That sounds ambitious, can we afford it?',
          'Speaker 2: Yes, our second quarter numbers support it.', // correction folded
        ].join('\n'),
    );
    expect(screen.getByTestId('copilot-messages')).toBeTruthy();
    expect(document.querySelectorAll('.copilot .msg').length).toBeGreaterThan(0);

    // ---- Restart: clean by construction ----
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /start a new session/i }));
    });
    expect(screen.getByText('Recording')).toBeTruthy();
    expect(sessionIdAttr()).not.toBe(firstSessionId); // fresh sessionId
    expect(paneIds()).toEqual([]); // zero panes
    expect(screen.getByText('listening…')).toBeTruthy(); // empty store
    expect(document.querySelectorAll('.copilot .msg').length).toBe(0); // empty history
    expect(screen.getByTestId('copilot-empty')).toBeTruthy();

    // The new session replays the trace afresh — panes reappear from zero.
    await act(async () => {
      vi.advanceTimersByTime(TRACE_MS);
    });
    expect(paneIds()).toEqual(['A', 'B']);
    await act(async () => {
      fireEvent.click(stopButton());
    });
  });

  it('?source=replay&instant=1 renders the full converged end state synchronously on Start', async () => {
    setSearch('?source=replay&instant=1');
    render(<App />);
    await act(async () => {
      fireEvent.click(startButton());
    });
    expect(paneIds()).toEqual(['A', 'B']);
    expect(paneText('B')).toContain('Yes, our second quarter numbers support it.');
    await act(async () => {
      fireEvent.click(stopButton());
    });
    expect(screen.getByText('Session ended')).toBeTruthy();
  });
});
