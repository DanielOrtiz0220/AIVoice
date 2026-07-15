/**
 * AIV-23 liveSource tests — the session store + label overlay folded into
 * the copilot's TranscriptSource shape, matching serializeForPrompt.
 */
import { describe, it, expect } from 'vitest';
import { createLiveSource } from './liveSource';
import { serializeTranscript } from './transcriptSerializer';
import { serializeForPrompt } from '../transcript/serialize';
import { createTranscriptStore } from '../transcript/store';
import { createSpeakerLabelMap } from '../transcript/speakers';
import type { TranscriptWord } from '../vendor/types';

function words(text: string, speakerId: string | null): TranscriptWord[] {
  return text.split(' ').map((t, i) => ({
    text: t,
    speakerId,
    attribution: speakerId === null ? 'PENDING' : 'FINALIZED',
    startMs: i * 100,
    endMs: i * 100 + 80,
  }));
}

function setup() {
  const store = createTranscriptStore();
  const labels = createSpeakerLabelMap();
  return { store, labels, source: createLiveSource(store, labels) };
}

describe('createLiveSource', () => {
  it('folds turn-finals into entries in order with current labels', () => {
    const { store, labels, source } = setup();
    store.append({
      kind: 'turn-final',
      turnId: 't0',
      speakerId: 'A',
      attribution: 'FINALIZED',
      text: 'hello there',
      words: words('hello there', 'A'),
    });
    store.append({
      kind: 'turn-final',
      turnId: 't1',
      speakerId: 'B',
      attribution: 'FINALIZED',
      text: 'hi',
      words: words('hi', 'B'),
    });
    expect(source.entries()).toEqual([
      { speakerId: 'A', text: 'hello there' },
      { speakerId: 'B', text: 'hi' },
    ]);
    expect(serializeTranscript(source.entries(), source.labels)).toBe(
      serializeForPrompt(store.getDeltas(), labels).replace(/ \[attributing…\]/g, ''),
    );
  });

  it('re-serializes at each call: corrections, renames and merges fold in', () => {
    const { store, labels, source } = setup();
    store.append({
      kind: 'turn-final',
      turnId: 't0',
      speakerId: 'A',
      attribution: 'FINALIZED',
      text: 'first',
      words: words('first', 'A'),
    });
    store.append({
      kind: 'turn-final',
      turnId: 't1',
      speakerId: 'A',
      attribution: 'FINALIZED',
      text: 'second',
      words: words('second', 'A'),
    });
    const before = serializeTranscript(source.entries(), source.labels);
    expect(before).toBe('Speaker 1: first\nSpeaker 1: second');

    // speaker-correction re-attributes t1; rename changes the display label.
    store.append({ kind: 'speaker-correction', turnId: 't1', speakerId: 'B' });
    labels.rename('A', 'Alice');
    const after = serializeTranscript(source.entries(), source.labels);
    expect(after).toBe('Alice: first\nSpeaker 2: second');

    // text-correction (batch repair) replaces the text in place.
    store.append({ kind: 'text-correction', turnId: 't0', text: 'first!', origin: 'batch-repair' });
    expect(source.entries()[0]).toEqual({ speakerId: 'A', text: 'first!' });
  });

  it('PENDING turns serialize as "Speaker ?" without claiming a numbered label', () => {
    const { store, source } = setup();
    store.append({
      kind: 'turn-final',
      turnId: 't0',
      speakerId: null,
      attribution: 'PENDING',
      text: 'not yet attributed',
      words: words('not yet attributed', null),
    });
    expect(serializeTranscript(source.entries(), source.labels)).toBe(
      'Speaker ?: not yet attributed',
    );
  });

  it('appending with unchanged labels only appends lines (append-stable prefix)', () => {
    const { store, source } = setup();
    store.append({
      kind: 'turn-final',
      turnId: 't0',
      speakerId: 'A',
      attribution: 'FINALIZED',
      text: 'alpha',
      words: words('alpha', 'A'),
    });
    const before = serializeTranscript(source.entries(), source.labels);
    store.append({
      kind: 'turn-final',
      turnId: 't1',
      speakerId: 'A',
      attribution: 'FINALIZED',
      text: 'beta',
      words: words('beta', 'A'),
    });
    const after = serializeTranscript(source.entries(), source.labels);
    expect(after.startsWith(before)).toBe(true);
  });
});
