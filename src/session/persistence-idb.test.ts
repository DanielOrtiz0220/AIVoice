/**
 * AIV-25 session library unit tests (fake-indexeddb, fresh factory per test):
 * save/load round-trip deep-equals, list newest-first, delete, upsert,
 * v1 fixture import → re-export deep-equal, one-time slot→IDB migration,
 * graceful null when IndexedDB is unavailable.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import {
  LIBRARY_MIGRATED_KEY,
  migrateAutosaveSlotToLibrary,
  openSessionLibrary,
  type SessionLibraryHandle,
} from './persistence-idb';
import {
  parseSessionDocument,
  serializeSessionDocument,
  type SessionDocumentV1,
} from './document';
import { AUTOSAVE_SLOT_KEY, type SlotStorage } from './autosave';
import fixtureRaw from '../../fixtures/session-document-v1.json?raw';

function makeDoc(overrides: {
  sessionId: string;
  startedAt: number;
  durationMs?: number;
}): SessionDocumentV1 {
  return {
    schema: 'aivoice.session',
    version: 1,
    metadata: {
      sessionId: overrides.sessionId,
      startedAt: overrides.startedAt,
      durationMs: overrides.durationMs ?? 60_000,
      vendor: 'replay',
      models: ['claude-opus-4-8'],
    },
    transcript: {
      deltas: [
        {
          seq: 0,
          at: overrides.startedAt + 1000,
          kind: 'turn-final',
          turnId: 't1',
          speakerId: 'A',
          attribution: 'FINALIZED',
          text: 'hello there',
          words: [
            { text: 'hello', speakerId: 'A', attribution: 'FINALIZED', startMs: 0, endMs: 400 },
            { text: 'there', speakerId: 'A', attribution: 'FINALIZED', startMs: 400, endMs: 800 },
          ],
        },
      ],
    },
    speakers: { labels: { A: 'Speaker 1' }, merges: [] },
    copilot: {
      exchanges: [
        {
          kind: 'auto',
          prompt: 'What are your thoughts?',
          response: 'Grounded answer.',
          model: 'claude-opus-4-8',
          atMs: overrides.startedAt + 5000,
        },
      ],
    },
  };
}

/** In-memory SlotStorage for the migration tests. */
function memoryStorage(): SlotStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

async function openFresh(): Promise<SessionLibraryHandle> {
  const library = await openSessionLibrary(new IDBFactory());
  expect(library).not.toBeNull();
  return library!;
}

describe('session library (IndexedDB)', () => {
  let library: SessionLibraryHandle;
  beforeEach(async () => {
    library = await openFresh();
  });

  it('save → load round-trips a deep-equal document', async () => {
    const doc = makeDoc({ sessionId: 's-1', startedAt: 1_000 });
    await library.save(doc);
    const loaded = await library.load('s-1');
    expect(loaded).toEqual(doc);
    expect(loaded).not.toBe(doc); // structured clone, not the same object
  });

  it('load of an unknown session resolves null', async () => {
    expect(await library.load('nope')).toBeNull();
  });

  it('save is an upsert keyed by sessionId', async () => {
    await library.save(makeDoc({ sessionId: 's-1', startedAt: 1_000, durationMs: 10 }));
    await library.save(makeDoc({ sessionId: 's-1', startedAt: 1_000, durationMs: 99 }));
    expect(await library.list()).toHaveLength(1);
    expect((await library.load('s-1'))!.metadata.durationMs).toBe(99);
  });

  it('list returns sessions newest-first by startedAt', async () => {
    // Insert out of order to prove the index drives the ordering.
    await library.save(makeDoc({ sessionId: 'mid', startedAt: 2_000 }));
    await library.save(makeDoc({ sessionId: 'new', startedAt: 3_000 }));
    await library.save(makeDoc({ sessionId: 'old', startedAt: 1_000 }));
    const listed = await library.list();
    expect(listed.map((d) => d.metadata.sessionId)).toEqual(['new', 'mid', 'old']);
  });

  it('delete removes exactly the targeted session', async () => {
    await library.save(makeDoc({ sessionId: 'a', startedAt: 1_000 }));
    await library.save(makeDoc({ sessionId: 'b', startedAt: 2_000 }));
    await library.delete('a');
    const listed = await library.list();
    expect(listed.map((d) => d.metadata.sessionId)).toEqual(['b']);
    expect(await library.load('a')).toBeNull();
  });

  it('the committed v1 fixture imports into the library and re-exports deep-equal', async () => {
    const doc = parseSessionDocument(fixtureRaw); // v1 file → document (unchanged format)
    await library.save(doc);
    const loaded = await library.load(doc.metadata.sessionId);
    expect(loaded).toEqual(doc);
    // Re-export path: the stored record serializes/parses back deep-equal.
    expect(parseSessionDocument(serializeSessionDocument(loaded!))).toEqual(doc);
  });
});

describe('openSessionLibrary fallback', () => {
  it('resolves null when IndexedDB is unavailable', async () => {
    expect(await openSessionLibrary(null)).toBeNull();
  });

  it('resolves null when open throws synchronously', async () => {
    const broken = {
      open() {
        throw new Error('blocked');
      },
    } as unknown as IDBFactory;
    expect(await openSessionLibrary(broken)).toBeNull();
  });
});

describe('slot→library migration', () => {
  it('copies a valid slot document into the library once; the slot stays', async () => {
    const library = await openFresh();
    const storage = memoryStorage();
    const doc = makeDoc({ sessionId: 'slot-1', startedAt: 5_000 });
    storage.setItem(AUTOSAVE_SLOT_KEY, serializeSessionDocument(doc, { pretty: false }));

    expect(await migrateAutosaveSlotToLibrary(library, storage)).toBe(true);
    expect(await library.load('slot-1')).toEqual(doc);
    // The slot itself is untouched — it stays the crash-resume mechanism.
    expect(storage.getItem(AUTOSAVE_SLOT_KEY)).not.toBeNull();
    expect(storage.getItem(LIBRARY_MIGRATED_KEY)).toBe('1');

    // Second run is a no-op — even after the user deletes it from the library.
    await library.delete('slot-1');
    expect(await migrateAutosaveSlotToLibrary(library, storage)).toBe(false);
    expect(await library.load('slot-1')).toBeNull();
  });

  it('does not overwrite a session already in the library', async () => {
    const library = await openFresh();
    const storage = memoryStorage();
    const newer = makeDoc({ sessionId: 's-1', startedAt: 1_000, durationMs: 999 });
    await library.save(newer);
    const stale = makeDoc({ sessionId: 's-1', startedAt: 1_000, durationMs: 1 });
    storage.setItem(AUTOSAVE_SLOT_KEY, serializeSessionDocument(stale, { pretty: false }));

    expect(await migrateAutosaveSlotToLibrary(library, storage)).toBe(false);
    expect((await library.load('s-1'))!.metadata.durationMs).toBe(999);
    expect(storage.getItem(LIBRARY_MIGRATED_KEY)).toBe('1'); // still marked done
  });

  it('is a no-op with an empty or corrupt slot / no storage', async () => {
    const library = await openFresh();
    expect(await migrateAutosaveSlotToLibrary(library, memoryStorage())).toBe(false);
    expect(await migrateAutosaveSlotToLibrary(library, null)).toBe(false);

    const corrupt = memoryStorage();
    corrupt.setItem(AUTOSAVE_SLOT_KEY, '{"broken');
    expect(await migrateAutosaveSlotToLibrary(library, corrupt)).toBe(false);
    expect(await library.list()).toEqual([]);
  });
});
