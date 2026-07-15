/**
 * AIV-24 SessionDocumentV1 tests — round-trip deep-equal (deltas incl.
 * seq/at, merges/renames, per-message model, metadata), typed rejection of
 * wrong schema / newer version, tolerance of unknown extra fields, and a
 * network spy proving the document paths never touch the network.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  SESSION_SCHEMA,
  SessionDocumentError,
  buildSessionDocument,
  exchangesToMessages,
  messagesToExchanges,
  parseSessionDocument,
  restoreSessionDocument,
  serializeSessionDocument,
  type SessionDocumentV1,
} from './document';
import { createTranscriptStore, type TranscriptStore } from '../transcript/store';
import { createSpeakerLabelMap } from '../transcript/speakers';
import { renderFreeform } from '../copilot/prompts';
import type { CopilotMessage } from '../copilot/types';

function seedStore(): TranscriptStore {
  const store = createTranscriptStore();
  store.append({
    kind: 'turn-final',
    turnId: 'turn_1',
    speakerId: 'A',
    attribution: 'FINALIZED',
    text: 'Hello there.',
    words: [{ text: 'Hello there.', speakerId: 'A', attribution: 'FINALIZED', startMs: 0, endMs: 900 }],
  });
  store.append({
    kind: 'turn-final',
    turnId: 'turn_2',
    speakerId: 'B',
    attribution: 'FINALIZED',
    text: 'Hi, I propose we ship it.',
    words: [{ text: 'Hi, I propose we ship it.', speakerId: 'B', attribution: 'FINALIZED', startMs: 1000, endMs: 2500 }],
  });
  store.append({ kind: 'speaker-correction', turnId: 'turn_1', speakerId: 'C' });
  return store;
}

function seedMessages(): CopilotMessage[] {
  return [
    {
      id: 'a-1',
      role: 'assistant',
      text: 'Auto thoughts.',
      modelUsed: 'claude-opus-4-8',
      isAutoPrompt: true,
      streaming: false,
      promptText: 'What are your thoughts?',
      atMs: 1000,
    },
    {
      id: 'u-2',
      role: 'user',
      text: 'Summarize the proposal',
      modelUsed: 'claude-sonnet-5',
      isAutoPrompt: false,
      streaming: false,
      atMs: 2000,
    },
    {
      id: 'a-2',
      role: 'assistant',
      text: 'They propose shipping it.',
      modelUsed: 'claude-sonnet-5',
      isAutoPrompt: false,
      streaming: false,
      promptText: renderFreeform('Summarize the proposal'),
      atMs: 2000,
    },
  ];
}

function buildDoc(): SessionDocumentV1 {
  const store = seedStore();
  const labels = createSpeakerLabelMap();
  labels.labelFor('A');
  labels.labelFor('B');
  labels.rename('A', 'Alice');
  labels.merge('C', 'B');
  return buildSessionDocument({
    sessionId: 'sess-42',
    startedAt: 1_700_000_000_000,
    durationMs: 65_000,
    vendor: 'assemblyai',
    deltas: store.getDeltas(),
    labels,
    messages: seedMessages(),
  });
}

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchSpy = vi.fn(() => {
    throw new Error('network use in a persistence path');
  });
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildSessionDocument', () => {
  it('captures metadata, deltas verbatim, speakers overlay and settled exchanges', () => {
    const doc = buildDoc();
    expect(doc.schema).toBe(SESSION_SCHEMA);
    expect(doc.version).toBe(1);
    expect(doc.metadata).toEqual({
      sessionId: 'sess-42',
      startedAt: 1_700_000_000_000,
      durationMs: 65_000,
      vendor: 'assemblyai',
      models: ['claude-opus-4-8', 'claude-sonnet-5'], // first-use order
    });
    // Deltas verbatim: kinds, seq and at preserved, never flattened.
    expect(doc.transcript.deltas.map((d) => d.kind)).toEqual([
      'turn-final',
      'turn-final',
      'speaker-correction',
    ]);
    expect(doc.transcript.deltas.map((d) => d.seq)).toEqual([0, 1, 2]);
    expect(doc.speakers.labels).toEqual({ A: 'Alice', B: 'Speaker 2' });
    expect(doc.speakers.merges).toEqual([{ from: 'C', into: 'B' }]);
    expect(doc.copilot.exchanges).toEqual([
      {
        kind: 'auto',
        prompt: 'What are your thoughts?',
        response: 'Auto thoughts.',
        model: 'claude-opus-4-8',
        atMs: 1000,
      },
      {
        kind: 'freeform',
        prompt: 'Summarize the proposal',
        response: 'They propose shipping it.',
        model: 'claude-sonnet-5',
        atMs: 2000,
      },
    ]);
  });

  it('excludes streaming and errored exchanges', () => {
    const messages: CopilotMessage[] = [
      ...seedMessages(),
      {
        id: 'a-3',
        role: 'assistant',
        text: 'partial…',
        modelUsed: 'claude-opus-4-8',
        isAutoPrompt: true,
        streaming: true,
        promptText: 'What are your thoughts?',
        atMs: 3000,
      },
      {
        id: 'a-4',
        role: 'assistant',
        text: '',
        modelUsed: 'claude-opus-4-8',
        isAutoPrompt: true,
        streaming: false,
        promptText: 'What are your thoughts?',
        error: 'boom',
        atMs: 4000,
      },
    ];
    expect(messagesToExchanges(messages)).toHaveLength(2);
  });
});

describe('serialize → parse → restore round-trip', () => {
  it('deep-equals the original document (both pretty and compact)', () => {
    const doc = buildDoc();
    expect(parseSessionDocument(serializeSessionDocument(doc))).toEqual(doc);
    expect(parseSessionDocument(serializeSessionDocument(doc, { pretty: false }))).toEqual(doc);
  });

  it('restore reproduces deltas (incl. seq/at), labels/merges and copilot messages exactly', () => {
    const doc = buildDoc();
    const restored = restoreSessionDocument(parseSessionDocument(serializeSessionDocument(doc)));

    // Deltas deep-equal, seq/at verbatim.
    expect(restored.store.getDeltas()).toEqual(doc.transcript.deltas);
    // The restored store continues appending AFTER the max restored seq.
    const next = restored.store.append({
      kind: 'speaker-correction',
      turnId: 'turn_2',
      speakerId: 'A',
    });
    expect(next.seq).toBe(3);

    // Labels: rename + merge overlay reproduced.
    expect(restored.labels.labelFor('A')).toBe('Alice');
    expect(restored.labels.labelFor('C')).toBe('Speaker 2'); // merged into B
    expect(restored.labels.toJSON()).toEqual(doc.speakers);
    // Auto-numbering continues after the highest restored "Speaker N".
    expect(restored.labels.labelFor('D')).toBe('Speaker 3');

    // Copilot messages: per-message model, kinds and prompt replay text.
    expect(restored.messages.map((m) => [m.role, m.text, m.modelUsed])).toEqual([
      ['assistant', 'Auto thoughts.', 'claude-opus-4-8'],
      ['user', 'Summarize the proposal', 'claude-sonnet-5'],
      ['assistant', 'They propose shipping it.', 'claude-sonnet-5'],
    ]);
    const freeform = restored.messages[2];
    expect(freeform.promptText).toBe(renderFreeform('Summarize the proposal'));
    expect(restored.messages[0].isAutoPrompt).toBe(true);

    // Metadata verbatim.
    expect(restored.metadata).toEqual(doc.metadata);

    // Round-tripping restored state back out deep-equals the original doc.
    const rebuilt = buildSessionDocument({
      sessionId: doc.metadata.sessionId,
      startedAt: doc.metadata.startedAt,
      durationMs: doc.metadata.durationMs,
      vendor: doc.metadata.vendor,
      deltas: restored.store.getDeltas().slice(0, doc.transcript.deltas.length),
      labels: restored.labels,
      messages: restored.messages,
    });
    // labelFor('D') above registered Speaker 3 — drop it for the comparison.
    delete (rebuilt.speakers.labels as Record<string, string>).D;
    expect(rebuilt).toEqual(doc);
  });

  it('exchangesToMessages → messagesToExchanges is the identity on exchanges', () => {
    const doc = buildDoc();
    expect(messagesToExchanges(exchangesToMessages(doc.copilot.exchanges))).toEqual(
      doc.copilot.exchanges,
    );
  });
});

describe('parseSessionDocument — rejection and tolerance', () => {
  it('rejects non-JSON with a typed error', () => {
    expect(() => parseSessionDocument('not json {')).toThrowError(SessionDocumentError);
    try {
      parseSessionDocument('not json {');
    } catch (e) {
      expect((e as SessionDocumentError).code).toBe('invalid-json');
      expect((e as SessionDocumentError).message).toMatch(/not valid JSON/);
    }
  });

  it('rejects a wrong schema with a typed, user-visible error', () => {
    const bad = JSON.stringify({ schema: 'other.app', version: 1 });
    try {
      parseSessionDocument(bad);
      expect.unreachable('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(SessionDocumentError);
      expect((e as SessionDocumentError).code).toBe('wrong-schema');
      expect((e as SessionDocumentError).message).toMatch(/not an AIVoice session export/);
    }
  });

  it('rejects version > 1 with a typed error naming both versions', () => {
    const doc = buildDoc();
    const newer = JSON.stringify({ ...doc, version: 2 });
    try {
      parseSessionDocument(newer);
      expect.unreachable('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(SessionDocumentError);
      expect((e as SessionDocumentError).code).toBe('unsupported-version');
      expect((e as SessionDocumentError).message).toContain('v2');
      expect((e as SessionDocumentError).message).toContain('v1');
    }
  });

  it('rejects structurally malformed documents (missing sections)', () => {
    const doc = buildDoc();
    for (const key of ['metadata', 'transcript', 'speakers', 'copilot'] as const) {
      const { [key]: _dropped, ...rest } = doc;
      expect(() => parseSessionDocument(JSON.stringify(rest))).toThrowError(SessionDocumentError);
    }
  });

  it('tolerates unknown extra fields at every level (dropped on parse)', () => {
    const doc = buildDoc();
    const withExtras = {
      ...doc,
      futureTopLevel: { anything: true },
      metadata: { ...doc.metadata, futureMeta: 'x' },
      transcript: { ...doc.transcript, futureTranscript: [1, 2, 3] },
      speakers: { ...doc.speakers, futureSpeakers: 'y' },
      copilot: {
        exchanges: doc.copilot.exchanges.map((ex) => ({ ...ex, futureField: 42 })),
        futureCopilot: null,
      },
    };
    expect(parseSessionDocument(JSON.stringify(withExtras))).toEqual(doc);
  });
});

describe('network isolation', () => {
  it('build/serialize/parse/restore never call fetch', () => {
    const doc = buildDoc();
    restoreSessionDocument(parseSessionDocument(serializeSessionDocument(doc)));
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
