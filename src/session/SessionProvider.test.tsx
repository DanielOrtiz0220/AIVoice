// @vitest-environment jsdom
/**
 * AIV-23 SessionProvider tests — replay-mode lifecycle over the REAL
 * ReplayAdapter + committed trace (no mic, no network): Start populates a
 * fresh store, events append (count only grows), Stop freezes duration and
 * retains everything, Restart constructs new instances with zero carryover.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act, waitFor } from '@testing-library/react';
import { SessionProvider, useSession } from './SessionProvider';
import { AUTOSAVE_SLOT_KEY } from './autosave';

function setSearch(search: string) {
  window.history.replaceState(null, '', `/${search}`);
}

/** Probe surface: exposes the context as DOM + a live handle for assertions. */
let session: ReturnType<typeof useSession>;
function Probe() {
  session = useSession();
  return (
    <div>
      <span data-testid="phase">{session.phase}</span>
      <span data-testid="sid">{session.sessionId ?? ''}</span>
      <span data-testid="deltas">{session.store?.getDeltas().length ?? -1}</span>
    </div>
  );
}

function renderProvider() {
  return render(
    <SessionProvider>
      <Probe />
    </SessionProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  setSearch('');
});

describe('SessionProvider — replay mode (?source=replay&instant=1)', () => {
  it('start → recording with a fresh store; delta count only grows; stop freezes and retains', async () => {
    setSearch('?source=replay&instant=1');
    renderProvider();

    expect(screen.getByTestId('phase').textContent).toBe('idle');
    expect(session.store).toBeNull();

    localStorage.setItem(AUTOSAVE_SLOT_KEY, '{"stale":true}');
    await act(() => session.start());

    // instant replay: whole trace applied synchronously inside connect().
    expect(screen.getByTestId('phase').textContent).toBe('recording');
    expect(session.sessionId).toBeTruthy();
    expect(session.startedAt).not.toBeNull();
    expect(session.durationMs).toBeNull();
    // Task 20 stub: Start clears the autosave slot.
    expect(localStorage.getItem(AUTOSAVE_SLOT_KEY)).toBeNull();

    const store = session.store!;
    const deltas = store.getDeltas();
    // Trace: 4 finals + 1 speaker-correction; partials never touch the store.
    expect(deltas.map((d) => d.kind)).toEqual([
      'turn-final',
      'turn-final',
      'turn-final',
      'turn-final',
      'speaker-correction',
    ]);
    expect(deltas.every((d) => Object.isFrozen(d))).toBe(true);

    const sid = session.sessionId;
    const count = deltas.length;
    await act(() => session.stop());

    expect(screen.getByTestId('phase').textContent).toBe('stopped');
    expect(session.durationMs).not.toBeNull();
    // Everything retained: same store instance, same deltas, same sessionId.
    expect(session.store).toBe(store);
    expect(store.getDeltas().length).toBe(count);
    expect(session.sessionId).toBe(sid);
  });

  it('timed replay grows the store monotonically (never shrinks/reorders)', async () => {
    vi.useFakeTimers();
    setSearch('?source=replay');
    renderProvider();
    await act(() => session.start());
    expect(screen.getByTestId('phase').textContent).toBe('recording');

    const store = session.store!;
    let last = 0;
    const seen: number[] = [];
    for (let t = 0; t <= 6000; t += 500) {
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      const len = store.getDeltas().length;
      expect(len).toBeGreaterThanOrEqual(last);
      last = len;
      seen.push(len);
    }
    expect(last).toBe(5);
    // seq strictly increasing (append-only, never spliced).
    const seqs = store.getDeltas().map((d) => d.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    await act(() => session.stop());
    vi.useRealTimers();
  });

  it('restart = start from stopped: NEW store/labels, fresh sessionId, zero deltas', async () => {
    setSearch('?source=replay&instant=1');
    renderProvider();
    await act(() => session.start());
    const firstStore = session.store!;
    const firstLabels = session.labels!;
    const firstSid = session.sessionId!;
    firstLabels.rename('A', 'Alice'); // session-scoped state that must NOT carry over
    await act(() => session.stop());

    await act(() => session.start());
    expect(screen.getByTestId('phase').textContent).toBe('recording');
    expect(session.sessionId).not.toBe(firstSid);
    expect(session.store).not.toBe(firstStore);
    expect(session.labels).not.toBe(firstLabels);
    // New label map knows nothing about the old rename.
    expect(session.labels!.labelFor('A')).not.toBe('Alice');
    // The old store is untouched by the restart (retained, not reset).
    expect(firstStore.getDeltas().length).toBe(5);
    await act(() => session.stop());
  });

  it('unknown trace name → fatal error phase', async () => {
    setSearch('?source=replay&trace=nope&instant=1');
    renderProvider();
    await act(() => session.start());
    expect(screen.getByTestId('phase').textContent).toBe('error');
    expect(session.error).toContain('unknown replay trace');
    // Start is legal from error (restart path).
    await act(() => session.start());
    expect(screen.getByTestId('phase').textContent).toBe('error'); // same bad trace again
  });
});

describe('SessionProvider — fixture mode (?source=fixture&instant=1)', () => {
  it('auto-starts on mount, applies the demo conversation, stop pauses and resume continues', async () => {
    setSearch('?source=fixture&instant=1');
    renderProvider();
    await waitFor(() => expect(screen.getByTestId('phase').textContent).toBe('recording'));
    const store = session.store!;
    expect(store.getDeltas().length).toBeGreaterThan(0);
    const count = store.getDeltas().length;

    await act(() => session.stop());
    expect(screen.getByTestId('phase').textContent).toBe('stopped');
    // Resume (fixture demo behavior): same session, same store.
    await act(() => session.start());
    expect(screen.getByTestId('phase').textContent).toBe('recording');
    expect(session.store).toBe(store);
    expect(store.getDeltas().length).toBe(count); // instant run already done
    await act(() => session.stop());
  });
});

describe('useSession outside the provider', () => {
  it('throws a clear error', () => {
    function Naked() {
      useSession();
      return null;
    }
    expect(() => render(<Naked />)).toThrow(/inside <SessionProvider>/);
  });
});
