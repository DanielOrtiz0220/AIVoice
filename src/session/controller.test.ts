/**
 * AIV-23 session controller unit tests — the pure lifecycle reducer and the
 * shared vendor-event → store/labels mapping.
 */
import { describe, it, expect } from 'vitest';
import {
  INITIAL_SESSION_STATE,
  applyTranscriptEvent,
  elapsedMs,
  formatClock,
  newSessionId,
  reduceSession,
  type SessionControllerState,
  type SessionWiring,
} from './controller';
import { createTranscriptStore } from '../transcript/store';
import { createSpeakerLabelMap } from '../transcript/speakers';
import type { TranscriptWord } from '../vendor/types';

const t0 = 1_000_000;

function started(): SessionControllerState {
  return reduceSession(INITIAL_SESSION_STATE, { type: 'start', sessionId: 'sid-1', at: t0 });
}

function recording(): SessionControllerState {
  return reduceSession(started(), { type: 'open' });
}

function stopped(): SessionControllerState {
  const stopping = reduceSession(recording(), { type: 'stop-requested' });
  return reduceSession(stopping, { type: 'stopped', at: t0 + 9_000 });
}

describe('reduceSession — lifecycle state machine', () => {
  it('idle → start mints session fields and enters connecting', () => {
    const s = started();
    expect(s).toEqual({
      phase: 'connecting',
      sessionId: 'sid-1',
      startedAt: t0,
      durationMs: null,
      error: null,
    });
  });

  it('connecting → open → recording; stop-requested → stopping → stopped freezes duration', () => {
    const rec = recording();
    expect(rec.phase).toBe('recording');
    const stopping = reduceSession(rec, { type: 'stop-requested' });
    expect(stopping.phase).toBe('stopping');
    const done = reduceSession(stopping, { type: 'stopped', at: t0 + 9_000 });
    expect(done.phase).toBe('stopped');
    expect(done.durationMs).toBe(9_000);
    // Everything else retained (transcript lives outside the reducer).
    expect(done.sessionId).toBe('sid-1');
    expect(done.startedAt).toBe(t0);
  });

  it('restart = start from stopped: fresh sessionId, cleared duration/error', () => {
    const again = reduceSession(stopped(), { type: 'start', sessionId: 'sid-2', at: t0 + 60_000 });
    expect(again).toEqual({
      phase: 'connecting',
      sessionId: 'sid-2',
      startedAt: t0 + 60_000,
      durationMs: null,
      error: null,
    });
  });

  it('start is also legal from error, but ignored mid-session', () => {
    const err = reduceSession(recording(), { type: 'error', message: 'boom', fatal: true });
    expect(err.phase).toBe('error');
    expect(reduceSession(err, { type: 'start', sessionId: 'sid-3', at: t0 + 1 }).phase).toBe(
      'connecting',
    );
    // Illegal: start while recording is a no-op.
    const rec = recording();
    expect(reduceSession(rec, { type: 'start', sessionId: 'sid-x', at: t0 + 1 })).toBe(rec);
  });

  it('non-fatal errors keep the phase; fatal errors move to error', () => {
    const rec = recording();
    const soft = reduceSession(rec, { type: 'error', message: 'blip', fatal: false });
    expect(soft.phase).toBe('recording');
    expect(soft.error).toBe('blip');
    const hard = reduceSession(soft, { type: 'error', message: 'dead', fatal: true });
    expect(hard.phase).toBe('error');
    expect(hard.error).toBe('dead');
  });

  it('out-of-order envelope events are no-ops (open when not connecting, stopped when not stopping)', () => {
    expect(reduceSession(INITIAL_SESSION_STATE, { type: 'open' })).toBe(INITIAL_SESSION_STATE);
    expect(reduceSession(INITIAL_SESSION_STATE, { type: 'stop-requested' })).toBe(
      INITIAL_SESSION_STATE,
    );
    const rec = recording();
    expect(reduceSession(rec, { type: 'stopped', at: t0 + 5 })).toBe(rec);
    // Duplicate open while already recording: no-op.
    expect(reduceSession(rec, { type: 'open' })).toBe(rec);
  });

  it('restore (AIV-24) lands directly in stopped with the document metadata', () => {
    const restored = reduceSession(INITIAL_SESSION_STATE, {
      type: 'restore',
      sessionId: 'restored-1',
      startedAt: t0,
      durationMs: 42_000,
    });
    expect(restored).toEqual({
      phase: 'stopped',
      sessionId: 'restored-1',
      startedAt: t0,
      durationMs: 42_000,
      error: null,
    });
    // Restart is legal from a restored session (stopped is STARTABLE).
    const next = reduceSession(restored, { type: 'start', sessionId: 's2', at: t0 + 100 });
    expect(next.phase).toBe('connecting');
    expect(next.durationMs).toBeNull();
  });
});

describe('elapsedMs / formatClock — the topbar timer', () => {
  it('is 0 idle, live while recording, frozen after stop', () => {
    expect(elapsedMs(INITIAL_SESSION_STATE, t0 + 5_000)).toBe(0);
    expect(elapsedMs(recording(), t0 + 5_000)).toBe(5_000);
    expect(elapsedMs(stopped(), t0 + 99_000)).toBe(9_000); // frozen, ignores now
  });

  it('formats mm:ss with 2-digit minutes', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(4_000)).toBe('00:04');
    expect(formatClock(767_000)).toBe('12:47');
  });
});

describe('newSessionId', () => {
  it('mints unique non-empty ids', () => {
    const a = newSessionId();
    const b = newSessionId();
    expect(a).toBeTruthy();
    expect(a).not.toBe(b);
  });
});

// ---- applyTranscriptEvent ---------------------------------------------------

function word(text: string, speakerId: string | null, finalized = true): TranscriptWord {
  return {
    text,
    speakerId,
    attribution: finalized ? 'FINALIZED' : 'PENDING',
    startMs: 0,
    endMs: 100,
  };
}

function wiring(overrides?: Partial<SessionWiring>): SessionWiring {
  return {
    store: createTranscriptStore(),
    labels: createSpeakerLabelMap(),
    partials: new Map(),
    ...overrides,
  };
}

describe('applyTranscriptEvent — vendor event → store/labels mapping', () => {
  it('partial only populates the in-flight map (never the store)', () => {
    const w = wiring();
    applyTranscriptEvent(
      { type: 'partial', turnId: 't1', words: [word('hey', null, false)] },
      w,
    );
    expect(w.store.getDeltas()).toHaveLength(0);
    expect(w.partials.get('t1')?.[0].text).toBe('hey');
  });

  it('final appends a turn-final delta, clears the partial, registers the speaker', () => {
    const w = wiring();
    applyTranscriptEvent(
      { type: 'partial', turnId: 't1', words: [word('hi', null, false)] },
      w,
    );
    applyTranscriptEvent(
      { type: 'final', turnId: 't1', text: 'hi there', words: [word('hi', 'A'), word('there', 'A')] },
      w,
    );
    expect(w.partials.has('t1')).toBe(false);
    const deltas = w.store.getDeltas();
    expect(deltas).toHaveLength(1);
    expect(deltas[0]).toMatchObject({
      kind: 'turn-final',
      turnId: 't1',
      speakerId: 'A',
      attribution: 'FINALIZED',
      text: 'hi there',
    });
    expect(w.labels.labelFor('A')).toBe('Speaker 1');
  });

  it('a final with any PENDING word stays PENDING with a null speaker', () => {
    const w = wiring();
    applyTranscriptEvent(
      {
        type: 'final',
        turnId: 't2',
        text: 'not sure',
        words: [word('not', 'A'), word('sure', null, false)],
      },
      w,
    );
    expect(w.store.getDeltas()[0]).toMatchObject({
      kind: 'turn-final',
      speakerId: null,
      attribution: 'PENDING',
    });
  });

  it('speaker-correction appends a correction delta; no-speaker corrections are dropped', () => {
    const w = wiring();
    applyTranscriptEvent(
      { type: 'speaker-correction', turnId: 't3', words: [word('yes', 'B')] },
      w,
    );
    expect(w.store.getDeltas()[0]).toMatchObject({
      kind: 'speaker-correction',
      turnId: 't3',
      speakerId: 'B',
    });
    const changed = applyTranscriptEvent(
      { type: 'speaker-correction', turnId: 't4', words: [word('??', null, false)] },
      w,
    );
    expect(changed).toBe(false);
    expect(w.store.getDeltas()).toHaveLength(1);
  });

  it('vendor text-correction appends a text-correction delta with origin vendor-refinement', () => {
    const w = wiring();
    applyTranscriptEvent(
      { type: 'final', turnId: 't1', words: [word('twenty percent', 'A')], text: 'twenty percent' },
      w,
    );
    const changed = applyTranscriptEvent(
      {
        type: 'text-correction',
        turnId: 't1',
        words: [word('twenty percent.', 'A')],
        text: 'twenty percent.',
      },
      w,
    );
    expect(changed).toBe(true);
    expect(w.store.getDeltas()[1]).toMatchObject({
      kind: 'text-correction',
      turnId: 't1',
      text: 'twenty percent.',
      origin: 'vendor-refinement',
    });
  });

  it('stamps turn-final deltas with wiring.source (two-stream); unstamped otherwise', () => {
    const tab = wiring({ source: 'tab' });
    applyTranscriptEvent(
      { type: 'final', turnId: 'tab:t1', words: [word('hi', 'tab:A')], text: 'hi' },
      tab,
    );
    const tabDelta = tab.store.getDeltas()[0];
    expect(tabDelta.kind === 'turn-final' && tabDelta.source).toBe('tab');

    const legacy = wiring();
    applyTranscriptEvent(
      { type: 'final', turnId: 't1', words: [word('hi', 'A')], text: 'hi' },
      legacy,
    );
    const legacyDelta = legacy.store.getDeltas()[0];
    expect(legacyDelta.kind === 'turn-final' && 'source' in legacyDelta).toBe(false);
  });

  it('identity events go to the label overlay only — never store deltas', () => {
    const w = wiring();
    w.labels.labelFor('A');
    w.labels.labelFor('B');
    applyTranscriptEvent({ type: 'speaker-merge', fromId: 'B', intoId: 'A' }, w);
    applyTranscriptEvent({ type: 'speaker-relabel', fromId: 'A', toId: 'A2' }, w);
    expect(w.store.getDeltas()).toHaveLength(0);
    expect(w.labels.labelFor('B')).toBe(w.labels.labelFor('A2'));
  });

  it('vendor merges route through onVendorMerge when provided (shared merge pipeline)', () => {
    const seen: Array<[string, string]> = [];
    const w = wiring({ onVendorMerge: (f, i) => seen.push([f, i]) });
    applyTranscriptEvent({ type: 'speaker-merge', fromId: 'B', intoId: 'A' }, w);
    expect(seen).toEqual([['B', 'A']]);
    // Not applied directly — the pipeline lands it after the ghost phase.
    expect(w.labels.toJSON().merges).toHaveLength(0);
  });

  it('session/error envelope events change nothing here', () => {
    const w = wiring();
    expect(applyTranscriptEvent({ type: 'session', state: 'open' }, w)).toBe(false);
    expect(
      applyTranscriptEvent({ type: 'error', error: new Error('x'), fatal: true }, w),
    ).toBe(false);
    expect(w.store.getDeltas()).toHaveLength(0);
  });
});
