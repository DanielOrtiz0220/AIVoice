// @vitest-environment jsdom
/**
 * AIV-24 autosave tests — trailing throttle (≤1 write per 3 s, last state
 * wins), flush on demand and on `pagehide`, corrupt-slot silent clearing,
 * and a network spy proving autosave never touches the network.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  AUTOSAVE_SLOT_KEY,
  AUTOSAVE_THROTTLE_MS,
  clearAutosaveSlot,
  createSessionAutosave,
  readAutosaveSlot,
  writeAutosaveSlot,
} from './autosave';
import { buildSessionDocument, type SessionDocumentV1 } from './document';
import { createTranscriptStore } from '../transcript/store';
import { createSpeakerLabelMap } from '../transcript/speakers';

function makeDoc(sessionId = 'sess-1'): SessionDocumentV1 {
  const store = createTranscriptStore();
  store.append({
    kind: 'turn-final',
    turnId: 'turn_1',
    speakerId: 'A',
    attribution: 'FINALIZED',
    text: 'Hello.',
    words: [{ text: 'Hello.', speakerId: 'A', attribution: 'FINALIZED', startMs: 0, endMs: 400 }],
  });
  const labels = createSpeakerLabelMap();
  labels.labelFor('A');
  return buildSessionDocument({
    sessionId,
    startedAt: 1_700_000_000_000,
    durationMs: 10_000,
    vendor: 'assemblyai',
    deltas: store.getDeltas(),
    labels,
    messages: [],
  });
}

let fetchSpy: ReturnType<typeof vi.fn>;
let setItemSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  localStorage.clear();
  fetchSpy = vi.fn(() => {
    throw new Error('network use in a persistence path');
  });
  vi.stubGlobal('fetch', fetchSpy);
  setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('slot read/write/clear', () => {
  it('round-trips a document through the single slot', () => {
    const doc = makeDoc();
    writeAutosaveSlot(doc);
    expect(readAutosaveSlot()).toEqual(doc);
    clearAutosaveSlot();
    expect(readAutosaveSlot()).toBeNull();
    expect(localStorage.getItem(AUTOSAVE_SLOT_KEY)).toBeNull();
  });

  it('clears a corrupt slot silently and returns null', () => {
    localStorage.setItem(AUTOSAVE_SLOT_KEY, 'not json {');
    expect(readAutosaveSlot()).toBeNull();
    expect(localStorage.getItem(AUTOSAVE_SLOT_KEY)).toBeNull();

    // Valid JSON, wrong schema → also cleared silently.
    localStorage.setItem(AUTOSAVE_SLOT_KEY, JSON.stringify({ schema: 'other', version: 1 }));
    expect(readAutosaveSlot()).toBeNull();
    expect(localStorage.getItem(AUTOSAVE_SLOT_KEY)).toBeNull();
  });
});

describe('trailing throttle', () => {
  it('coalesces rapid marks into one trailing write per 3 s window, last state wins', () => {
    vi.useFakeTimers();
    let doc = makeDoc('sess-A');
    const autosave = createSessionAutosave({ getDocument: () => doc });

    // Burst of marks inside one window → zero immediate writes.
    for (let i = 0; i < 25; i++) autosave.markDirty();
    expect(setItemSpy).not.toHaveBeenCalled();

    // Document changes DURING the window; the trailing write picks it up.
    doc = makeDoc('sess-B');
    vi.advanceTimersByTime(AUTOSAVE_THROTTLE_MS - 1);
    expect(setItemSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(readAutosaveSlot()!.metadata.sessionId).toBe('sess-B'); // last wins

    // Continuous dirtying over 3 windows → exactly 3 writes (≤1 per 3 s).
    setItemSpy.mockClear();
    for (let t = 0; t < AUTOSAVE_THROTTLE_MS * 3; t += 100) {
      autosave.markDirty();
      vi.advanceTimersByTime(100);
    }
    expect(setItemSpy).toHaveBeenCalledTimes(3);
    autosave.dispose();
  });

  it('flush writes immediately and cancels the pending trailing write', () => {
    vi.useFakeTimers();
    const doc = makeDoc();
    const autosave = createSessionAutosave({ getDocument: () => doc });

    autosave.markDirty();
    autosave.flush(); // Stop path
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(readAutosaveSlot()).toEqual(doc);

    // The cancelled trailing timer must NOT fire a second write.
    vi.advanceTimersByTime(AUTOSAVE_THROTTLE_MS * 2);
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    autosave.dispose();
  });

  it('flushes on pagehide (tab close / refresh mid-window)', () => {
    vi.useFakeTimers();
    const doc = makeDoc('sess-pagehide');
    const autosave = createSessionAutosave({ getDocument: () => doc });

    autosave.markDirty();
    expect(setItemSpy).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pagehide'));
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(readAutosaveSlot()!.metadata.sessionId).toBe('sess-pagehide');
    autosave.dispose();

    // Disposed → pagehide no longer writes.
    setItemSpy.mockClear();
    window.dispatchEvent(new Event('pagehide'));
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it('fires onWrite with the written document on throttled writes AND flush (AIV-25 library mirror)', () => {
    vi.useFakeTimers();
    const doc = makeDoc('sess-mirror');
    const onWrite = vi.fn();
    const autosave = createSessionAutosave({ getDocument: () => doc, onWrite });

    autosave.markDirty();
    vi.advanceTimersByTime(AUTOSAVE_THROTTLE_MS);
    expect(onWrite).toHaveBeenCalledTimes(1);
    expect(onWrite).toHaveBeenLastCalledWith(doc);

    autosave.flush(); // Stop path also mirrors
    expect(onWrite).toHaveBeenCalledTimes(2);
    autosave.dispose();
  });

  it('skips the write when getDocument returns null (no active session)', () => {
    vi.useFakeTimers();
    const autosave = createSessionAutosave({ getDocument: () => null });
    autosave.markDirty();
    vi.advanceTimersByTime(AUTOSAVE_THROTTLE_MS);
    autosave.flush();
    expect(setItemSpy).not.toHaveBeenCalled();
    autosave.dispose();
  });
});

describe('network isolation', () => {
  it('the autosave path never calls fetch', () => {
    vi.useFakeTimers();
    const doc = makeDoc();
    const autosave = createSessionAutosave({ getDocument: () => doc });
    autosave.markDirty();
    vi.advanceTimersByTime(AUTOSAVE_THROTTLE_MS);
    autosave.flush();
    readAutosaveSlot();
    clearAutosaveSlot();
    autosave.dispose();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
