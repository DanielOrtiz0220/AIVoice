import { describe, it, expect } from 'vitest';
import {
  attributionAccuracy,
  percentile,
  refSpeakerAt,
  type RefSegment,
  type ScoredWord,
} from './bakeoff-metrics';

const segments: RefSegment[] = [
  { speakerId: 'spk1', startMs: 0, endMs: 1000 },
  { speakerId: 'spk2', startMs: 1500, endMs: 2500 },
  { speakerId: 'spk1', startMs: 3000, endMs: 4000 },
];

function w(speakerId: string | null, midMs: number): ScoredWord {
  return { speakerId, midMs };
}

describe('refSpeakerAt', () => {
  it('returns the segment speaker inside a segment, null in gaps', () => {
    expect(refSpeakerAt(segments, 500)).toBe('spk1');
    expect(refSpeakerAt(segments, 2000)).toBe('spk2');
    expect(refSpeakerAt(segments, 1200)).toBeNull(); // gap
    expect(refSpeakerAt(segments, 9999)).toBeNull(); // past end
  });
});

describe('attributionAccuracy', () => {
  it('perfect attribution under a label permutation scores 1.0', () => {
    // Vendor uses A/B where reference uses spk1/spk2 — mapping must fix it.
    const words = [w('A', 100), w('A', 500), w('B', 1600), w('B', 2400), w('A', 3500)];
    const r = attributionAccuracy(words, segments);
    expect(r.accuracy).toBe(1);
    expect(r.scored).toBe(5);
    expect(r.matched).toBe(5);
    expect(r.mapping).toEqual({ A: 'spk1', B: 'spk2' });
    expect(r.speakerCountDelta).toBe(0);
  });

  it('known confusion matrix gives the known score', () => {
    // 3 of A on spk1, 1 of A on spk2; 2 of B on spk2 → best mapping A→spk1,
    // B→spk2 matches 5 of 6.
    const words = [
      w('A', 100),
      w('A', 500),
      w('A', 3500),
      w('A', 2000), // A word inside spk2's segment (the one error)
      w('B', 1600),
      w('B', 2400),
    ];
    const r = attributionAccuracy(words, segments);
    expect(r.scored).toBe(6);
    expect(r.matched).toBe(5);
    expect(r.accuracy).toBeCloseTo(5 / 6, 10);
  });

  it('over-segmentation: vendor invents an extra speaker → positive delta, extra label unmapped', () => {
    const words = [w('A', 100), w('A', 500), w('B', 1600), w('C', 2400), w('A', 3500)];
    const r = attributionAccuracy(words, segments);
    expect(r.vendorSpeakerCount).toBe(3);
    expect(r.referenceSpeakerCount).toBe(2);
    expect(r.speakerCountDelta).toBe(1);
    // Best mapping keeps A→spk1 (3 hits) and one of B/C→spk2 (1 hit) = 4/5.
    expect(r.matched).toBe(4);
    expect(r.accuracy).toBeCloseTo(4 / 5, 10);
  });

  it('under-segmentation: vendor collapses speakers → negative delta', () => {
    const words = [w('A', 100), w('A', 500), w('A', 1600), w('A', 2400), w('A', 3500)];
    const r = attributionAccuracy(words, segments);
    expect(r.speakerCountDelta).toBe(-1);
    // A→spk1 matches 3; A→spk2 matches 2 → best is 3/5.
    expect(r.matched).toBe(3);
  });

  it('excludes unattributed words and gap words from scoring', () => {
    const words = [
      w('A', 100),
      w(null, 500), // unattributed → excluded
      w('A', 1200), // gap → excluded
      w('B', 1600),
    ];
    const r = attributionAccuracy(words, segments);
    expect(r.scored).toBe(2);
    expect(r.unattributed).toBe(1);
    expect(r.outOfReference).toBe(1);
    expect(r.accuracy).toBe(1);
  });

  it('handles empty input', () => {
    const r = attributionAccuracy([], segments);
    expect(r.accuracy).toBe(0);
    expect(r.scored).toBe(0);
    expect(r.vendorSpeakerCount).toBe(0);
  });
});

describe('percentile', () => {
  it('median of odd-length sample is the middle value', () => {
    expect(percentile([3, 1, 2], 50)).toBe(2);
  });

  it('median of even-length sample interpolates', () => {
    expect(percentile([1, 2, 3, 4], 50)).toBe(2.5);
  });

  it('p90 interpolates linearly', () => {
    // sorted 0..10 → p90 at index 9
    expect(percentile([...Array(11).keys()], 90)).toBe(9);
  });

  it('p0/p100 are min/max', () => {
    expect(percentile([5, 9, 1], 0)).toBe(1);
    expect(percentile([5, 9, 1], 100)).toBe(9);
  });

  it('empty sample → NaN', () => {
    expect(Number.isNaN(percentile([], 50))).toBe(true);
  });
});
