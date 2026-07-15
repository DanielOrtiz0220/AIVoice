import { describe, it, expect } from 'vitest';
import { createTranscriptStore } from './store';
import { createSpeakerLabelMap } from './speakers';
import { serializeForPrompt } from './serialize';
import type { TranscriptWord } from '../vendor/types';

function word(text: string, speakerId: string | null): TranscriptWord {
  return {
    text,
    speakerId,
    attribution: speakerId === null ? 'PENDING' : 'FINALIZED',
    startMs: 0,
    endMs: 100,
  };
}

function turnFinal(
  turnId: string,
  speakerId: string | null,
  text: string,
  attribution: 'PENDING' | 'FINALIZED' = 'FINALIZED',
) {
  return {
    kind: 'turn-final' as const,
    turnId,
    speakerId,
    attribution,
    text,
    words: [word(text, speakerId)],
  };
}

describe('serializeForPrompt', () => {
  it('renders "Speaker N: text" lines in delta order with current labels', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    store.append(turnFinal('t1', 'a', 'Hello everyone.'));
    store.append(turnFinal('t2', 'b', 'Hi there.'));
    expect(serializeForPrompt(store.getDeltas(), labels)).toBe(
      'Speaker 1: Hello everyone.\nSpeaker 2: Hi there.',
    );
  });

  it('is deterministic for the same inputs', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    store.append(turnFinal('t1', 'a', 'one'));
    store.append(turnFinal('t2', 'b', 'two'));
    const first = serializeForPrompt(store.getDeltas(), labels);
    const second = serializeForPrompt(store.getDeltas(), labels);
    expect(second).toBe(first);
  });

  it('appending with unchanged labels keeps the previous output as a byte-identical prefix', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    store.append(turnFinal('t1', 'a', 'First line.'));
    store.append(turnFinal('t2', 'b', 'Second line.'));
    const before = serializeForPrompt(store.getDeltas(), labels);
    store.append(turnFinal('t3', 'a', 'Third line.'));
    const after = serializeForPrompt(store.getDeltas(), labels);
    expect(after.startsWith(before)).toBe(true);
    expect(after).toBe(`${before}\nSpeaker 1: Third line.`);
  });

  it('speaker-correction rewrites only from the divergence point onward', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    store.append(turnFinal('t1', 'a', 'Intro.'));
    store.append(turnFinal('t2', 'a', 'Misattributed.'));
    store.append(turnFinal('t3', 'b', 'Closing.'));
    const before = serializeForPrompt(store.getDeltas(), labels).split('\n');

    store.append({ kind: 'speaker-correction', turnId: 't2', speakerId: 'b' });
    const after = serializeForPrompt(store.getDeltas(), labels).split('\n');

    expect(after).toHaveLength(before.length); // never reorders or deletes
    expect(after[0]).toBe(before[0]); // prefix before divergence untouched
    expect(after[1]).toBe('Speaker 2: Misattributed.'); // divergence point rewritten
    expect(after[2]).toBe(before[2]);
  });

  it('rename rewrites only that speaker’s lines (divergence points), keeping order', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    store.append(turnFinal('t1', 'a', 'one'));
    store.append(turnFinal('t2', 'b', 'two'));
    store.append(turnFinal('t3', 'a', 'three'));
    const before = serializeForPrompt(store.getDeltas(), labels).split('\n');
    labels.rename('b', 'Bianca');
    const after = serializeForPrompt(store.getDeltas(), labels).split('\n');
    expect(after[0]).toBe(before[0]);
    expect(after[1]).toBe('Bianca: two');
    expect(after[2]).toBe(before[2]);
  });

  it('merge folds merged-away ids into the target label', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    store.append(turnFinal('t1', 'a', 'one'));
    store.append(turnFinal('t2', 'b', 'two'));
    labels.labelFor('a');
    labels.labelFor('b');
    labels.merge('b', 'a');
    expect(serializeForPrompt(store.getDeltas(), labels)).toBe(
      'Speaker 1: one\nSpeaker 1: two',
    );
  });

  it('PENDING attribution renders "Speaker ?" marked as attributing', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    store.append(turnFinal('t1', null, 'Who said this?', 'PENDING'));
    expect(serializeForPrompt(store.getDeltas(), labels)).toBe(
      'Speaker ?[attributing…]: Who said this?'.replace('?[', '? ['),
    );
    // a PENDING estimate id also renders as "Speaker ?" (no premature numbering)
    const store2 = createTranscriptStore();
    store2.append(turnFinal('t1', 'a', 'Maybe a?', 'PENDING'));
    expect(serializeForPrompt(store2.getDeltas(), createSpeakerLabelMap())).toBe(
      'Speaker ? [attributing…]: Maybe a?',
    );
  });

  it('a later speaker-correction finalizes a PENDING line', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    store.append(turnFinal('t1', null, 'Pending words.', 'PENDING'));
    store.append({ kind: 'speaker-correction', turnId: 't1', speakerId: 'a' });
    expect(serializeForPrompt(store.getDeltas(), labels)).toBe('Speaker 1: Pending words.');
  });

  it('text-correction (stretch) replaces the turn text in place', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    store.append(turnFinal('t1', 'a', 'teh transcript'));
    store.append({
      kind: 'text-correction',
      turnId: 't1',
      text: 'the transcript',
      origin: 'batch-repair',
    });
    expect(serializeForPrompt(store.getDeltas(), labels)).toBe('Speaker 1: the transcript');
  });

  it('text-correction rewrites only from the divergence point: the prefix before the corrected turn stays byte-identical', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    store.append(turnFinal('t1', 'a', 'First line.'));
    store.append(turnFinal('t2', 'b', 'Second lime.')); // live mis-recognition
    store.append(turnFinal('t3', 'a', 'Third line.'));
    const before = serializeForPrompt(store.getDeltas(), labels);

    // Batch repair corrects t2's text (AIV-25).
    store.append({
      kind: 'text-correction',
      turnId: 't2',
      text: 'Second line.',
      origin: 'batch-repair',
    });
    const after = serializeForPrompt(store.getDeltas(), labels);

    const beforeLines = before.split('\n');
    const afterLines = after.split('\n');
    // Everything before the corrected turn is byte-identical (cache_control
    // prefix up to the divergence point survives the repair pass) …
    expect(afterLines[0]).toBe(beforeLines[0]);
    // … the corrected line changed in place …
    expect(afterLines[1]).toBe('Speaker 2: Second line.');
    // … and later lines are untouched too (order preserved, none dropped).
    expect(afterLines[2]).toBe(beforeLines[2]);
    expect(afterLines).toHaveLength(3);
  });

  it('empty delta list serializes to an empty string', () => {
    expect(serializeForPrompt([], createSpeakerLabelMap())).toBe('');
  });
});
