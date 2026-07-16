import { describe, it, expect, vi } from 'vitest';
import { createTranscriptStore, type TranscriptDelta } from './store';
import type { TranscriptWord } from '../vendor/types';

function word(text: string, speakerId: string | null = 'A'): TranscriptWord {
  return {
    text,
    speakerId,
    attribution: speakerId === null ? 'PENDING' : 'FINALIZED',
    startMs: 0,
    endMs: 100,
  };
}

function turnFinal(turnId: string, speakerId: string | null, text: string) {
  return {
    kind: 'turn-final' as const,
    turnId,
    speakerId,
    attribution: 'FINALIZED' as const,
    text,
    words: [word(text, speakerId)],
  };
}

describe('createTranscriptStore', () => {
  it('append assigns monotonically increasing seq and a timestamp', () => {
    const store = createTranscriptStore();
    const a = store.append(turnFinal('t1', 'A', 'hello'));
    const b = store.append(turnFinal('t2', 'B', 'world'));
    expect(a.seq).toBe(0);
    expect(b.seq).toBe(1);
    expect(typeof a.at).toBe('number');
    expect(b.at).toBeGreaterThanOrEqual(a.at);
  });

  it('freezes appended deltas — mutation throws in strict mode', () => {
    const store = createTranscriptStore();
    const d = store.append(turnFinal('t1', 'A', 'hello'));
    expect(Object.isFrozen(d)).toBe(true);
    expect(() => {
      (d as { text: string }).text = 'mutated';
    }).toThrow(TypeError);
    // deep-frozen: nested words are frozen too
    if (d.kind === 'turn-final') {
      expect(Object.isFrozen(d.words)).toBe(true);
      expect(Object.isFrozen(d.words[0])).toBe(true);
      expect(() => {
        (d.words[0] as { text: string }).text = 'mutated';
      }).toThrow(TypeError);
    }
  });

  it('getDeltas returns entries in append order and never splices', () => {
    const store = createTranscriptStore();
    store.append(turnFinal('t1', 'A', 'one'));
    store.append(turnFinal('t2', 'B', 'two'));
    store.append({ kind: 'speaker-correction', turnId: 't1', speakerId: 'B' });
    const deltas = store.getDeltas();
    expect(deltas.map((d) => d.seq)).toEqual([0, 1, 2]);
    expect(deltas.map((d) => d.kind)).toEqual(['turn-final', 'turn-final', 'speaker-correction']);
    // corrections are appended, never edits: the original delta is intact
    const first = deltas[0];
    expect(first.kind === 'turn-final' && first.speakerId).toBe('A');
  });

  it('length only grows across appends', () => {
    const store = createTranscriptStore();
    let last = store.getDeltas().length;
    for (let i = 0; i < 5; i++) {
      store.append(turnFinal(`t${i}`, 'A', `w${i}`));
      const len = store.getDeltas().length;
      expect(len).toBe(last + 1);
      last = len;
    }
  });

  it('getDeltasSince returns only deltas with seq strictly greater', () => {
    const store = createTranscriptStore();
    store.append(turnFinal('t1', 'A', 'one'));
    store.append(turnFinal('t2', 'A', 'two'));
    store.append(turnFinal('t3', 'A', 'three'));
    expect(store.getDeltasSince(0).map((d) => d.seq)).toEqual([1, 2]);
    expect(store.getDeltasSince(2)).toEqual([]);
    expect(store.getDeltasSince(-1).map((d) => d.seq)).toEqual([0, 1, 2]);
  });

  it('subscribe delivers each appended delta; unsubscribe stops delivery', () => {
    const store = createTranscriptStore();
    const fn = vi.fn();
    const off = store.subscribe(fn);
    const a = store.append(turnFinal('t1', 'A', 'one'));
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(a);
    off();
    store.append(turnFinal('t2', 'A', 'two'));
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('accepts initialDeltas and continues seq numbering after them', () => {
    const seed: TranscriptDelta[] = [
      { ...turnFinal('t1', 'A', 'restored'), seq: 0, at: 123 },
      { ...turnFinal('t2', 'B', 'session'), seq: 1, at: 456 },
    ];
    const store = createTranscriptStore(seed);
    expect(store.getDeltas()).toHaveLength(2);
    expect(store.getDeltas()[0]).toMatchObject({ seq: 0, at: 123 });
    const next = store.append(turnFinal('t3', 'A', 'new'));
    expect(next.seq).toBe(2);
    // restored deltas are frozen too
    expect(Object.isFrozen(store.getDeltas()[0])).toBe(true);
  });

  it('has no reset — restart means constructing a new store', () => {
    const store = createTranscriptStore();
    expect('reset' in store).toBe(false);
  });
});
