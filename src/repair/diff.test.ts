import { describe, it, expect } from 'vitest';
import {
  computeRepairDeltas,
  normalizeBatchResponse,
  normalizeText,
  type ScribeResponse,
  type BatchWord,
} from './diff';
import type { TranscriptDelta } from '../transcript/store';
import batchFixture from '../../fixtures/repair/batch-response.json';
import liveFixture from '../../fixtures/repair/live-transcript.json';

/** Fixture deltas → full store deltas (seq/at as the store would assign). */
function fixtureDeltas(): TranscriptDelta[] {
  return (liveFixture.deltas as Omit<TranscriptDelta, 'seq' | 'at'>[]).map(
    (d, i) => ({ ...d, seq: i, at: 1700000000000 + i }) as TranscriptDelta,
  );
}

function batchWords(): BatchWord[] {
  return normalizeBatchResponse(batchFixture as unknown as ScribeResponse);
}

function makeTurn(
  turnId: string,
  speakerId: string | null,
  words: { text: string; startMs: number; endMs: number }[],
  seq: number,
): TranscriptDelta {
  return {
    seq,
    at: 1700000000000 + seq,
    kind: 'turn-final',
    turnId,
    speakerId,
    attribution: 'FINALIZED',
    text: words.map((w) => w.text).join(' '),
    words: words.map((w) => ({
      ...w,
      speakerId,
      attribution: 'FINALIZED' as const,
    })),
  };
}

describe('normalizeText', () => {
  it('ignores case, punctuation and whitespace', () => {
    expect(normalizeText('  That is a fair concern.')).toBe(normalizeText('that is a FAIR concern'));
    expect(normalizeText('Ten percent, then fifty!')).toBe('ten percent then fifty');
  });

  it('distinguishes materially different text', () => {
    expect(normalizeText('a fair concern')).not.toBe(normalizeText('a fair concert'));
  });
});

describe('normalizeBatchResponse', () => {
  it('keeps only word tokens and converts seconds → ms', () => {
    const words = batchWords();
    expect(words.length).toBeGreaterThan(100);
    expect(words.every((w) => w.text.trim().length > 0)).toBe(true);
    // fixture's first word: "Alright," start=0.7s end=1.02s speaker_0
    expect(words[0]).toEqual({
      text: 'Alright,',
      startMs: 700,
      endMs: 1020,
      speaker: 'speaker_0',
    });
    // no spacing tokens survive
    expect(words.some((w) => /^\s*$/.test(w.text))).toBe(false);
  });
});

describe('computeRepairDeltas (committed fixture pair)', () => {
  it('emits exactly the seeded corrections: t6 speaker fix + t3 text fix', () => {
    const deltas = computeRepairDeltas(fixtureDeltas(), batchWords());

    const speaker = deltas.filter((d) => d.kind === 'speaker-correction');
    const text = deltas.filter((d) => d.kind === 'text-correction');

    // t6 was live-misattributed to B; batch (speaker_0) majority-maps to A.
    expect(speaker).toEqual([{ kind: 'speaker-correction', turnId: 't6', speakerId: 'A' }]);

    // t3 live said "concert", batch says "concern" — material difference.
    expect(text).toHaveLength(1);
    expect(text[0].turnId).toBe('t3');
    expect((text[0] as { text: string }).text).toContain('concern');
    expect(deltas).toHaveLength(2);
  });

  it('t5 (case/punctuation-only differences) produces no delta', () => {
    const deltas = computeRepairDeltas(fixtureDeltas(), batchWords());
    expect(deltas.some((d) => d.turnId === 't5')).toBe(false);
  });

  it('does not mutate its inputs', () => {
    const live = fixtureDeltas();
    const batch = batchWords();
    const liveSnapshot = JSON.parse(JSON.stringify(live));
    const batchSnapshot = JSON.parse(JSON.stringify(batch));
    computeRepairDeltas(live, batch);
    expect(live).toEqual(liveSnapshot);
    expect(batch).toEqual(batchSnapshot);
  });

  it('is deterministic', () => {
    const a = computeRepairDeltas(fixtureDeltas(), batchWords());
    const b = computeRepairDeltas(fixtureDeltas(), batchWords());
    expect(a).toEqual(b);
  });
});

describe('computeRepairDeltas (synthetic cases)', () => {
  const w = (text: string, startMs: number, endMs: number) => ({ text, startMs, endMs });

  it('returns zero deltas when transcripts agree', () => {
    const live = [
      makeTurn('t1', 'A', [w('Hello', 0, 400), w('there.', 450, 800)], 0),
      makeTurn('t2', 'B', [w('Hi.', 1200, 1500)], 1),
    ];
    const batch: BatchWord[] = [
      { text: 'Hello', startMs: 0, endMs: 400, speaker: 'speaker_0' },
      { text: 'there.', startMs: 450, endMs: 800, speaker: 'speaker_0' },
      { text: 'Hi.', startMs: 1200, endMs: 1500, speaker: 'speaker_1' },
    ];
    expect(computeRepairDeltas(live, batch)).toEqual([]);
  });

  it('returns zero deltas for an empty batch (no evidence → no touch)', () => {
    const live = [makeTurn('t1', 'A', [w('Hello', 0, 400)], 0)];
    expect(computeRepairDeltas(live, [])).toEqual([]);
  });

  it('sequence-alignment fallback matches drifted words by token text', () => {
    // live timestamps drifted far beyond any overlap window
    const live = [
      makeTurn('t1', 'A', [w('alpha', 0, 300), w('beta', 400, 700)], 0),
      makeTurn('t2', 'B', [w('gamma', 900, 1200)], 1),
    ];
    const batch: BatchWord[] = [
      { text: 'Alpha', startMs: 5000, endMs: 5300, speaker: 'speaker_1' },
      { text: 'beta,', startMs: 5400, endMs: 5700, speaker: 'speaker_1' },
      { text: 'gamma.', startMs: 5900, endMs: 6200, speaker: 'speaker_0' },
    ];
    // No overlap at all → fallback matches all three by normalized token.
    // Majority vote: speaker_1→A, speaker_0→B, so attributions agree.
    expect(computeRepairDeltas(live, batch)).toEqual([]);
  });

  it('folds prior corrections before diffing (already-corrected turn stays quiet)', () => {
    const live: TranscriptDelta[] = [
      makeTurn('t1', 'A', [w('Hello', 0, 400)], 0),
      {
        seq: 1,
        at: 1700000000001,
        kind: 'speaker-correction',
        turnId: 't1',
        speakerId: 'B',
      },
      makeTurn('t2', 'B', [w('World', 600, 900)], 2),
    ];
    const batch: BatchWord[] = [
      { text: 'Hello', startMs: 0, endMs: 400, speaker: 'speaker_0' },
      { text: 'World', startMs: 600, endMs: 900, speaker: 'speaker_0' },
    ];
    // Effective live speaker for t1 is already B; batch agrees both turns are
    // the same speaker (majority speaker_0→B) → nothing to correct.
    expect(computeRepairDeltas(live, batch)).toEqual([]);
  });

  it('maps an unknown batch speaker to a batch:-prefixed id', () => {
    // Live attributed everything to A, but the batch splits the second turn
    // to a different speaker with no live counterpart anywhere.
    const live = [
      makeTurn('t1', 'A', [w('one', 0, 300), w('two', 400, 700)], 0),
      makeTurn('t2', null, [w('three', 900, 1200)], 1), // PENDING, no speaker
    ];
    const batch: BatchWord[] = [
      { text: 'one', startMs: 0, endMs: 300, speaker: 'speaker_0' },
      { text: 'two', startMs: 400, endMs: 700, speaker: 'speaker_0' },
      { text: 'three', startMs: 900, endMs: 1200, speaker: 'speaker_1' },
    ];
    // speaker_1 got no votes (t2 had no live speaker) → batch:speaker_1.
    expect(computeRepairDeltas(live, batch)).toEqual([
      { kind: 'speaker-correction', turnId: 't2', speakerId: 'batch:speaker_1' },
    ]);
  });
});
