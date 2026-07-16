/**
 * Session library (AIV-25 stretch, plan Task 25) — IndexedDB store of PAST
 * sessions, strictly client-side.
 *
 * - DB `aivoice`, object store `sessions`, keyPath `metadata.sessionId`,
 *   index `startedAt` on `metadata.startedAt`.
 * - Records are UNCHANGED SessionDocumentV1 — the v1 export format is
 *   untouched (no version bump), so documents move freely between files,
 *   the autosave slot and the library.
 * - The localStorage single-slot autosave stays the crash-resume mechanism;
 *   the library is ADDITIVE (every autosave write also lands here via the
 *   provider's onWrite hook).
 * - One-time migration: on first load, a valid slot document not yet in the
 *   library is copied in (the slot itself stays); a localStorage marker
 *   prevents re-copying a session the user later deletes from the library.
 * - IndexedDB unavailable (private mode / storage blocked) → open resolves
 *   null and the UI disables the library entry; nothing throws, autosave is
 *   unaffected.
 */
import type { SessionDocumentV1 } from './document';
import { readAutosaveSlot, type SlotStorage } from './autosave';

export const LIBRARY_DB_NAME = 'aivoice';
export const LIBRARY_DB_VERSION = 1;
export const LIBRARY_STORE = 'sessions';
export const LIBRARY_STARTED_AT_INDEX = 'startedAt';
/** Set once the slot→library migration has run (slot content stays). */
export const LIBRARY_MIGRATED_KEY = 'aivoice.session.v1.libraryMigrated';

export interface SessionLibraryHandle {
  /** Insert or update (keyed by metadata.sessionId). */
  save(doc: SessionDocumentV1): Promise<void>;
  /** null when the session is not in the library. */
  load(sessionId: string): Promise<SessionDocumentV1 | null>;
  /** All stored documents, newest first (startedAt index, descending). */
  list(): Promise<SessionDocumentV1[]>;
  delete(sessionId: string): Promise<void>;
  close(): void;
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function defaultFactory(): IDBFactory | null {
  try {
    return typeof indexedDB === 'undefined' ? null : indexedDB;
  } catch {
    return null; // storage blocked (privacy mode/SSR) — library is best-effort
  }
}

/**
 * Open (creating/upgrading as needed) the session library. Resolves null —
 * never rejects — when IndexedDB is unavailable or the open fails, so the
 * caller can simply disable the library UI.
 */
export function openSessionLibrary(
  factory: IDBFactory | null = defaultFactory(),
): Promise<SessionLibraryHandle | null> {
  if (!factory) return Promise.resolve(null);
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = factory.open(LIBRARY_DB_NAME, LIBRARY_DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(LIBRARY_STORE)) {
        const store = db.createObjectStore(LIBRARY_STORE, { keyPath: 'metadata.sessionId' });
        store.createIndex(LIBRARY_STARTED_AT_INDEX, 'metadata.startedAt');
      }
    };
    req.onerror = () => resolve(null);
    req.onblocked = () => resolve(null);
    req.onsuccess = () => resolve(createHandle(req.result));
  });
}

function createHandle(db: IDBDatabase): SessionLibraryHandle {
  function store(mode: IDBTransactionMode): IDBObjectStore {
    return db.transaction(LIBRARY_STORE, mode).objectStore(LIBRARY_STORE);
  }
  return {
    async save(doc) {
      await requestToPromise(store('readwrite').put(doc));
    },
    async load(sessionId) {
      const record = await requestToPromise(store('readonly').get(sessionId));
      return (record as SessionDocumentV1 | undefined) ?? null;
    },
    list() {
      return new Promise((resolve, reject) => {
        const docs: SessionDocumentV1[] = [];
        const req = store('readonly')
          .index(LIBRARY_STARTED_AT_INDEX)
          .openCursor(null, 'prev'); // startedAt descending = newest first
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) {
            resolve(docs);
            return;
          }
          docs.push(cursor.value as SessionDocumentV1);
          cursor.continue();
        };
        req.onerror = () => reject(req.error ?? new Error('IndexedDB cursor failed'));
      });
    },
    async delete(sessionId) {
      await requestToPromise(store('readwrite').delete(sessionId));
    },
    close() {
      db.close();
    },
  };
}

function defaultSlotStorage(): SlotStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * One-time slot→library migration (first load after the library ships): a
 * valid autosave-slot document not yet in the library is copied in. The slot
 * itself stays — it remains the crash-resume mechanism. A marker key makes
 * this run once, so deleting the session from the library later doesn't
 * resurrect it on the next reload. Returns true when a copy happened.
 */
export async function migrateAutosaveSlotToLibrary(
  library: SessionLibraryHandle,
  storage: SlotStorage | null = defaultSlotStorage(),
): Promise<boolean> {
  if (!storage) return false;
  try {
    if (storage.getItem(LIBRARY_MIGRATED_KEY)) return false;
  } catch {
    return false;
  }
  const doc = readAutosaveSlot(storage);
  if (!doc) return false;
  try {
    const existing = await library.load(doc.metadata.sessionId);
    if (!existing) await library.save(doc);
    storage.setItem(LIBRARY_MIGRATED_KEY, '1');
    return existing === null;
  } catch {
    return false; // IDB write failed — try again next load (marker unset)
  }
}
