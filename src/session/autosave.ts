/**
 * Autosave (AIV-24, plan Task 20) — single localStorage slot holding the
 * current session as a compact SessionDocumentV1.
 *
 * - Trailing-throttled writes: markDirty() schedules ONE write `throttleMs`
 *   (3 s) out; further marks inside the window coalesce, so there is ≤1
 *   write per 3 s and the last state always wins (the document is built at
 *   write time, not mark time).
 * - flush(): immediate write (Stop and `pagehide` both flush — pagehide is
 *   wired here so a tab close/refresh mid-window never loses the tail).
 * - Single slot `aivoice.session.v1`; Start clears it (SessionProvider).
 * - Corrupt/unparseable slot contents are cleared silently on read.
 * - Strictly client-side: localStorage only, zero network.
 */
import {
  parseSessionDocument,
  serializeSessionDocument,
  type SessionDocumentV1,
} from './document';

export const AUTOSAVE_SLOT_KEY = 'aivoice.session.v1';
export const AUTOSAVE_THROTTLE_MS = 3_000;

/** The storage surface we use (injectable for tests; guarded everywhere). */
export type SlotStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function defaultStorage(): SlotStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // storage disabled (privacy mode/SSR) — autosave is best-effort
  }
}

/** Read + parse the slot; a corrupt slot is cleared silently (no prompt). */
export function readAutosaveSlot(storage: SlotStorage | null = defaultStorage()): SessionDocumentV1 | null {
  if (!storage) return null;
  let text: string | null = null;
  try {
    text = storage.getItem(AUTOSAVE_SLOT_KEY);
  } catch {
    return null;
  }
  if (!text) return null;
  try {
    return parseSessionDocument(text);
  } catch {
    clearAutosaveSlot(storage); // corrupt → clear silently
    return null;
  }
}

export function writeAutosaveSlot(
  doc: SessionDocumentV1,
  storage: SlotStorage | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(AUTOSAVE_SLOT_KEY, serializeSessionDocument(doc, { pretty: false }));
  } catch {
    /* quota exceeded / storage disabled — autosave is best-effort */
  }
}

export function clearAutosaveSlot(storage: SlotStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(AUTOSAVE_SLOT_KEY);
  } catch {
    /* best-effort */
  }
}

export interface SessionAutosave {
  /** Something changed — schedule the trailing write (coalesces in-window). */
  markDirty(): void;
  /** Write NOW (Stop / pagehide) and cancel any pending trailing write. */
  flush(): void;
  /** Remove the pagehide listener and cancel any pending write. */
  dispose(): void;
}

export interface CreateSessionAutosaveOptions {
  /**
   * Built at WRITE time so the last state wins. Return null to skip the
   * write (no active session — e.g. dirty marks after the slot was cleared).
   */
  getDocument(): SessionDocumentV1 | null;
  storage?: SlotStorage | null;
  throttleMs?: number;
  /**
   * AIV-25 library: called with the document after EVERY write (throttled
   * and flush) — the provider mirrors it into the IndexedDB session library.
   * The slot itself stays the crash-resume mechanism.
   */
  onWrite?(doc: SessionDocumentV1): void;
}

export function createSessionAutosave(options: CreateSessionAutosaveOptions): SessionAutosave {
  const storage = options.storage === undefined ? defaultStorage() : options.storage;
  const throttleMs = options.throttleMs ?? AUTOSAVE_THROTTLE_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  function write(): void {
    const doc = options.getDocument();
    if (!doc) return;
    writeAutosaveSlot(doc, storage);
    options.onWrite?.(doc);
  }

  function flush(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (!disposed) write();
  }

  function markDirty(): void {
    if (disposed || timer !== null) return; // trailing write already scheduled
    timer = setTimeout(() => {
      timer = null;
      write();
    }, throttleMs);
  }

  const onPageHide = () => flush();
  if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide);

  return {
    markDirty,
    flush,
    dispose() {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide);
    },
  };
}
