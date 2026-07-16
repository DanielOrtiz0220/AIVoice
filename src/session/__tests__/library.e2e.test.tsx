// @vitest-environment jsdom
/**
 * AIV-25 session library E2E (plan Task 25) — the REAL component tree over
 * replay mode with fake-indexeddb standing in for the browser's IndexedDB:
 *
 *  - Stop lands the session in the library (same document as the slot).
 *  - The library panel lists sessions newest-first (date + duration +
 *    speakers); Open restores identical DOM/labels/messages via the v1
 *    resume path; confirm-overwrite when a session is active.
 *  - Delete requires a confirm and removes the row + the IDB record.
 *  - Empty state when the library has no sessions.
 *  - One-time slot→IDB migration on first load (the slot stays).
 *  - IndexedDB unavailable → the entry is disabled with a warning while
 *    autosave keeps working.
 *  - The committed v1 fixture imports into the app, lands in the library
 *    and re-exports deep-equal — the v1 format is unchanged.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act, fireEvent, waitFor, within } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import App from '../../App';
import type { ClaudeRequest } from '../../api/client';
import { AUTOSAVE_SLOT_KEY, writeAutosaveSlot } from '../autosave';
import { parseSessionDocument, type SessionDocumentV1 } from '../document';
import { LIBRARY_MIGRATED_KEY, openSessionLibrary } from '../persistence-idb';
import fixtureRaw from '../../../fixtures/session-document-v1.json?raw';

function setSearch(search: string) {
  window.history.replaceState(null, '', `/${search}`);
}

/** Claude proxy stub: streams one delta, completes. */
function stubFetch() {
  const encoder = new TextEncoder();
  const bodies: ClaudeRequest[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    if (!String(url).includes('/api/claude')) {
      throw new Error(`unexpected fetch in library E2E: ${String(url)}`);
    }
    bodies.push(JSON.parse(init?.body as string) as ClaudeRequest);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: 'content_block_delta',
              delta: { type: 'text_delta', text: 'Grounded answer.' },
            })}\n\n`,
          ),
        );
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  return { fetchImpl, bodies };
}

let bodies: ClaudeRequest[];
const originalFetch = globalThis.fetch;
/** Fresh fake-indexeddb per test — openSessionLibrary picks up the global. */
let idbFactory: IDBFactory;
/** Captured export blobs (URL.createObjectURL is stubbed in jsdom). */
let exportedBlobs: Blob[];

function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

beforeEach(() => {
  const stub = stubFetch();
  bodies = stub.bodies;
  globalThis.fetch = stub.fetchImpl;
  localStorage.clear();
  idbFactory = new IDBFactory();
  vi.stubGlobal('indexedDB', idbFactory);
  exportedBlobs = [];
  vi.stubGlobal(
    'URL',
    Object.assign(Object.create(URL), {
      createObjectURL: vi.fn((blob: Blob) => {
        exportedBlobs.push(blob);
        return 'blob:mock-url';
      }),
      revokeObjectURL: vi.fn(),
    }),
  );
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  setSearch('');
});

function paneIds(): string[] {
  return [...document.querySelectorAll('.pane')].map(
    (p) => p.getAttribute('data-speaker-id') ?? '',
  );
}

function paneLines(): string[] {
  return [...document.querySelectorAll('.pane .line')].map((l) => l.textContent ?? '');
}

const startButton = () => screen.getByRole('button', { name: /start recording/i });
const stopButton = () => screen.getByRole('button', { name: /stop recording/i });
const libraryButton = () => screen.getByTestId('library-button');

/** Wait for the async IDB open — the Library entry enables once it settles. */
async function libraryReady() {
  await waitFor(() => expect(libraryButton()).not.toHaveProperty('disabled', true));
}

/** Run a full replay session (instant trace + one copilot exchange) and stop. */
async function runSession() {
  await act(async () => {
    fireEvent.click(startButton());
  });
  expect(paneIds()).toEqual(['A', 'B']);
  fireEvent.click(screen.getByRole('button', { name: /what are your thoughts/i }));
  await waitFor(() => expect(bodies.length).toBeGreaterThan(0));
  await screen.findByText('Grounded answer.');
  await act(async () => {
    fireEvent.click(stopButton());
  });
  expect(screen.getByText('Session ended')).toBeTruthy();
}

async function listLibraryDocs(): Promise<SessionDocumentV1[]> {
  const lib = (await openSessionLibrary(idbFactory))!;
  const docs = await lib.list();
  lib.close();
  return docs;
}

describe('AIV-25 session library E2E (replay mode)', () => {
  it('Stop lands the session in the library; Open restores identical state via the v1 path', async () => {
    setSearch('?source=replay&instant=1');
    render(<App />);
    await libraryReady();
    await runSession();

    // Stop flushed slot AND library with the same document.
    const slot = parseSessionDocument(localStorage.getItem(AUTOSAVE_SLOT_KEY)!);
    await waitFor(async () => {
      const docs = await listLibraryDocs();
      expect(docs).toHaveLength(1);
      expect(docs[0]).toEqual(slot);
    });

    const linesBefore = paneLines();
    const sessionIdBefore = slot.metadata.sessionId;

    // Reload simulation: fresh app, discard the resume prompt (the library
    // record must survive independently of the slot).
    cleanup();
    render(<App />);
    await screen.findByTestId('resume-prompt');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    });
    expect(paneIds()).toEqual([]);
    await libraryReady();

    // Open the library: one row with date + duration + speakers.
    fireEvent.click(libraryButton());
    const panel = await screen.findByTestId('library-panel');
    const rows = await within(panel).findAllByRole('listitem');
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute('data-session-id')).toBe(sessionIdBefore);
    expect(rows[0].textContent).toContain('2 speakers');

    // Open (idle → no confirm): exact restore into 'stopped'.
    await act(async () => {
      fireEvent.click(within(rows[0]).getByRole('button', { name: /^Open session/ }));
    });
    expect(screen.queryByTestId('library-panel')).toBeNull();
    await waitFor(() => expect(screen.getByText('Session ended')).toBeTruthy());
    expect(paneIds()).toEqual(['A', 'B']);
    expect(paneLines()).toEqual(linesBefore);
    expect(document.querySelector('.app')?.getAttribute('data-session-id')).toBe(sessionIdBefore);
    expect(screen.getByText(/Grounded answer\./)).toBeTruthy();

    // The reopened session re-exports deep-equal to what Stop stored.
    fireEvent.click(screen.getByRole('button', { name: 'Export session' }));
    expect(parseSessionDocument(await blobText(exportedBlobs.at(-1)!))).toEqual(slot);
  });

  it('lists multiple sessions newest-first; Open over an ACTIVE session requires confirm', async () => {
    // Seed two older sessions straight into IDB (v1 documents, unchanged format).
    const older = parseSessionDocument(fixtureRaw);
    const oldest: SessionDocumentV1 = {
      ...older,
      metadata: { ...older.metadata, sessionId: 'fixture-oldest', startedAt: 1 },
    };
    const lib = (await openSessionLibrary(idbFactory))!;
    await lib.save(older);
    await lib.save(oldest);
    lib.close();

    setSearch('?source=replay&instant=1');
    render(<App />);
    await libraryReady();
    await runSession(); // newest session — startedAt = now

    fireEvent.click(libraryButton());
    const panel = await screen.findByTestId('library-panel');
    const rows = await within(panel).findAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-session-id'))).toEqual([
      document.querySelector('.app')!.getAttribute('data-session-id'),
      'fixture-v1-0001',
      'fixture-oldest',
    ]);

    // Start a NEW recording (active session), then Open from the library.
    fireEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /start a new session/i }));
    });
    expect(screen.getByText('Recording')).toBeTruthy();

    fireEvent.click(libraryButton());
    const panel2 = await screen.findByTestId('library-panel');
    fireEvent.click(
      within(within(panel2).getAllByRole('listitem')[1]).getByRole('button', {
        name: /^Open session/,
      }),
    );

    // Confirm dialog; Cancel keeps recording.
    await screen.findByTestId('library-open-confirm');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('library-open-confirm')).toBeNull();
    expect(screen.getByText('Recording')).toBeTruthy();

    // Replace: the library session takes over, state 'stopped'.
    fireEvent.click(
      within(within(screen.getByTestId('library-panel')).getAllByRole('listitem')[1]).getByRole(
        'button',
        { name: /^Open session/ },
      ),
    );
    await screen.findByTestId('library-open-confirm');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Replace session' }));
    });
    await waitFor(() => expect(screen.getByText('Session ended')).toBeTruthy());
    expect(document.querySelector('.app')?.getAttribute('data-session-id')).toBe(
      'fixture-v1-0001',
    );
    expect(screen.getAllByText(/Alice/).length).toBeGreaterThan(0); // fixture label restored
  });

  it('Delete requires a confirm and removes the row + record; empty state shows after', async () => {
    const doc = parseSessionDocument(fixtureRaw);
    const lib = (await openSessionLibrary(idbFactory))!;
    await lib.save(doc);
    lib.close();

    setSearch('?source=replay&instant=1');
    render(<App />);
    await libraryReady();

    fireEvent.click(libraryButton());
    const panel = await screen.findByTestId('library-panel');
    fireEvent.click(await within(panel).findByRole('button', { name: /^Delete session/ }));

    // Cancel keeps the row.
    await screen.findByTestId('library-delete-confirm');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('library-delete-confirm')).toBeNull();
    expect(within(panel).getAllByRole('listitem')).toHaveLength(1);

    // Confirm deletes: row gone, empty state, IDB record gone.
    fireEvent.click(within(panel).getByRole('button', { name: /^Delete session/ }));
    await screen.findByTestId('library-delete-confirm');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete session' }));
    });
    await screen.findByTestId('library-empty');
    expect(await listLibraryDocs()).toEqual([]);
  });

  it('shows the empty state when the library has no sessions', async () => {
    setSearch('?source=replay&instant=1');
    render(<App />);
    await libraryReady();
    fireEvent.click(libraryButton());
    await screen.findByTestId('library-panel');
    expect((await screen.findByTestId('library-empty')).textContent).toMatch(/No saved sessions/);
  });

  it('migrates the autosave slot into the library ONCE on first load (slot stays)', async () => {
    const doc = parseSessionDocument(fixtureRaw);
    writeAutosaveSlot(doc);

    setSearch('?source=replay&instant=1');
    render(<App />);
    await libraryReady();

    await waitFor(async () => {
      const docs = await listLibraryDocs();
      expect(docs).toHaveLength(1);
      expect(docs[0]).toEqual(doc);
    });
    // Slot untouched (crash resume) + one-time marker set.
    expect(localStorage.getItem(AUTOSAVE_SLOT_KEY)).toBeTruthy();
    expect(localStorage.getItem(LIBRARY_MIGRATED_KEY)).toBe('1');

    // Delete from the library, reload: NOT resurrected (marker).
    const lib = (await openSessionLibrary(idbFactory))!;
    await lib.delete(doc.metadata.sessionId);
    lib.close();
    cleanup();
    render(<App />);
    await screen.findByTestId('resume-prompt'); // slot still resumable
    await libraryReady();
    expect(await listLibraryDocs()).toEqual([]);
  });

  it('disables the library entry with a warning when IndexedDB is unavailable; autosave unaffected', async () => {
    vi.stubGlobal('indexedDB', undefined);
    setSearch('?source=replay&instant=1');
    render(<App />);

    await waitFor(() =>
      expect((libraryButton() as HTMLButtonElement).disabled).toBe(true),
    );
    await screen.findByTestId('library-unavailable');
    expect(libraryButton().getAttribute('title')).toMatch(/unavailable/i);

    // Autosave keeps working without IDB: run a session, the slot fills.
    await runSession();
    expect(parseSessionDocument(localStorage.getItem(AUTOSAVE_SLOT_KEY)!)).toBeTruthy();
  });
});
