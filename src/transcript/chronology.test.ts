/**
 * Two-stream chronological fold (AIV-25 stretch, Task 24) — pure tests over
 * `chronologicalDeltas` / `speakerIdSource`:
 *   - single-source logs (unstamped, all-mic, all-tab) pass through IDENTICAL
 *     (same reference — append-stability / cache guarantees intact);
 *   - multi-source logs merge by wallclock-offset word startMs even when the
 *     append order interleaves by skewed network latency;
 *   - corrections never precede their turn-final and inherit its anchor;
 *   - ties keep arrival order (stable).
 */
import { describe, it, expect } from 'vitest';
import { createTranscriptStore, type TranscriptDelta } from './store';
import {
  chronologicalDeltas,
  isMultiSource,
  prefixSpeakerId,
  speakerIdSource,
} from './chronology';
import type { TranscriptWord } from '../vendor/types';

function word(text: string, speakerId: string, startMs: number): TranscriptWord {
  return { text, speakerId, attribution: 'FINALIZED', startMs, endMs: startMs + 200 };
}

interface FinalSpec {
  turnId: string;
  speakerId: string;
  startMs: number;
  source?: 'mic' | 'tab';
}

/** Build a store log by appending finals (and optional corrections) in order. */
function logOf(specs: FinalSpec[]): readonly TranscriptDelta[] {
  const store = createTranscriptStore();
  for (const s of specs) {
    store.append({
      kind: 'turn-final',
      turnId: s.turnId,
      speakerId: s.speakerId,
      attribution: 'FINALIZED',
      text: `text of ${s.turnId}`,
      words: [word('w', s.speakerId, s.startMs)],
      ...(s.source ? { source: s.source } : {}),
    });
  }
  return store.getDeltas();
}

describe('speakerIdSource / prefixSpeakerId', () => {
  it('round-trips mic/tab prefixes and returns null for unprefixed ids', () => {
    expect(prefixSpeakerId('mic', 'speaker_A')).toBe('mic:speaker_A');
    expect(prefixSpeakerId('tab', 'speaker_A')).toBe('tab:speaker_A');
    expect(speakerIdSource('mic:speaker_A')).toBe('mic');
    expect(speakerIdSource('tab:speaker_B')).toBe('tab');
    expect(speakerIdSource('speaker_A')).toBeNull();
  });

  it('mic:X and tab:X are distinct ids (no label-space collision)', () => {
    expect(prefixSpeakerId('mic', 'speaker_A')).not.toBe(prefixSpeakerId('tab', 'speaker_A'));
  });
});

describe('chronologicalDeltas — single-source identity', () => {
  it('returns the SAME reference for unstamped (legacy) logs', () => {
    const deltas = logOf([
      { turnId: 't1', speakerId: 'A', startMs: 0 },
      { turnId: 't2', speakerId: 'B', startMs: 900 },
    ]);
    expect(chronologicalDeltas(deltas)).toBe(deltas);
    expect(isMultiSource(deltas)).toBe(false);
  });

  it('returns the SAME reference when every final is one source, even out of time order', () => {
    const deltas = logOf([
      { turnId: 'mic:t2', speakerId: 'mic:B', startMs: 900, source: 'mic' },
      { turnId: 'mic:t1', speakerId: 'mic:A', startMs: 0, source: 'mic' },
    ]);
    expect(chronologicalDeltas(deltas)).toBe(deltas);
  });
});

describe('chronologicalDeltas — two-stream merge', () => {
  it('orders turns by wallclock-offset startMs across sources despite skewed arrival', () => {
    // Spoken order: mic@0, tab@500, mic@1200, tab@1800 — but the tab socket is
    // fast and the mic socket slow, so APPEND order interleaves wrongly.
    const deltas = logOf([
      { turnId: 'tab:t0', speakerId: 'tab:A', startMs: 500, source: 'tab' },
      { turnId: 'mic:t0', speakerId: 'mic:A', startMs: 0, source: 'mic' },
      { turnId: 'tab:t1', speakerId: 'tab:A', startMs: 1800, source: 'tab' },
      { turnId: 'mic:t1', speakerId: 'mic:A', startMs: 1200, source: 'mic' },
    ]);
    expect(isMultiSource(deltas)).toBe(true);
    const ordered = chronologicalDeltas(deltas);
    expect(ordered.map((d) => (d.kind === 'turn-final' ? d.turnId : '?'))).toEqual([
      'mic:t0',
      'tab:t0',
      'mic:t1',
      'tab:t1',
    ]);
    // Pure: input untouched.
    expect(deltas.map((d) => (d.kind === 'turn-final' ? d.turnId : '?'))).toEqual([
      'tab:t0',
      'mic:t0',
      'tab:t1',
      'mic:t1',
    ]);
  });

  it('handles heavily skewed per-stream epochs (offsets already folded into startMs)', () => {
    // tab connected 3s after mic: the tagger added +3000 to tab startMs, so a
    // tab word "0ms into its own stream" lands at 3000 on the session line.
    const deltas = logOf([
      { turnId: 'tab:t0', speakerId: 'tab:A', startMs: 3000, source: 'tab' },
      { turnId: 'mic:t0', speakerId: 'mic:A', startMs: 100, source: 'mic' },
      { turnId: 'mic:t1', speakerId: 'mic:A', startMs: 5000, source: 'mic' },
    ]);
    const ordered = chronologicalDeltas(deltas).map((d) =>
      d.kind === 'turn-final' ? d.turnId : '?',
    );
    expect(ordered).toEqual(['mic:t0', 'tab:t0', 'mic:t1']);
  });

  it('keeps arrival order on exact timestamp ties (stable sort)', () => {
    const deltas = logOf([
      { turnId: 'mic:t0', speakerId: 'mic:A', startMs: 1000, source: 'mic' },
      { turnId: 'tab:t0', speakerId: 'tab:A', startMs: 1000, source: 'tab' },
    ]);
    const ordered = chronologicalDeltas(deltas).map((d) =>
      d.kind === 'turn-final' ? d.turnId : '?',
    );
    expect(ordered).toEqual(['mic:t0', 'tab:t0']);
  });

  it('corrections inherit their turn anchor and never precede the turn-final', () => {
    const store = createTranscriptStore();
    store.append({
      kind: 'turn-final',
      turnId: 'tab:t0',
      speakerId: 'tab:A',
      attribution: 'FINALIZED',
      text: 'tab first-arrived',
      words: [word('w', 'tab:A', 2000)],
      source: 'tab',
    });
    store.append({
      kind: 'turn-final',
      turnId: 'mic:t0',
      speakerId: 'mic:A',
      attribution: 'FINALIZED',
      text: 'mic spoken earlier',
      words: [word('w', 'mic:A', 100)],
      source: 'mic',
    });
    // Correction to the TAB turn appended last (e.g. batch repair / vendor).
    store.append({ kind: 'speaker-correction', turnId: 'tab:t0', speakerId: 'tab:B' });

    const ordered = chronologicalDeltas(store.getDeltas());
    expect(ordered.map((d) => `${d.kind}:${d.turnId}`)).toEqual([
      'turn-final:mic:t0',
      'turn-final:tab:t0',
      'speaker-correction:tab:t0',
    ]);
  });

  it('a correction for an unknown turn keeps its arrival position (last anchor)', () => {
    const store = createTranscriptStore();
    store.append({
      kind: 'turn-final',
      turnId: 'mic:t0',
      speakerId: 'mic:A',
      attribution: 'FINALIZED',
      text: 'x',
      words: [word('w', 'mic:A', 0)],
      source: 'mic',
    });
    store.append({ kind: 'speaker-correction', turnId: 'ghost', speakerId: 'mic:B' });
    store.append({
      kind: 'turn-final',
      turnId: 'tab:t0',
      speakerId: 'tab:A',
      attribution: 'FINALIZED',
      text: 'y',
      words: [word('w', 'tab:A', 50)],
      source: 'tab',
    });
    const ordered = chronologicalDeltas(store.getDeltas());
    expect(ordered.map((d) => d.turnId)).toEqual(['mic:t0', 'ghost', 'tab:t0']);
  });
});

describe('micOnlyDeltas — repair pass targets the mic stream only', () => {
  it('is identity for single-source logs; strips tab finals AND their corrections otherwise', async () => {
    const { micOnlyDeltas } = await import('./chronology');
    const single = logOf([{ turnId: 't1', speakerId: 'A', startMs: 0 }]);
    expect(micOnlyDeltas(single)).toBe(single);

    const store = createTranscriptStore();
    store.append({
      kind: 'turn-final',
      turnId: 'mic:t0',
      speakerId: 'mic:A',
      attribution: 'FINALIZED',
      text: 'm',
      words: [word('m', 'mic:A', 0)],
      source: 'mic',
    });
    store.append({
      kind: 'turn-final',
      turnId: 'tab:t0',
      speakerId: 'tab:A',
      attribution: 'FINALIZED',
      text: 't',
      words: [word('t', 'tab:A', 100)],
      source: 'tab',
    });
    store.append({ kind: 'speaker-correction', turnId: 'tab:t0', speakerId: 'tab:B' });
    store.append({ kind: 'speaker-correction', turnId: 'mic:t0', speakerId: 'mic:B' });
    const micOnly = micOnlyDeltas(store.getDeltas());
    expect(micOnly.map((d) => `${d.kind}:${d.turnId}`)).toEqual([
      'turn-final:mic:t0',
      'speaker-correction:mic:t0',
    ]);
  });
});
