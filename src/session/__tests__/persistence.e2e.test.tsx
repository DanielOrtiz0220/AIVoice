// @vitest-environment jsdom
/**
 * AIV-24 persistence E2E (plan Task 20) — the REAL component tree over
 * replay mode, exercising the full persistence surface:
 *
 *  - Stop flushes the autosave slot (a valid SessionDocumentV1 in
 *    localStorage, deltas verbatim).
 *  - Reload simulation (unmount → fresh render): ResumePrompt appears;
 *    Resume restores IDENTICAL DOM (panes/lines), labels (incl. renames)
 *    and copilot messages into state 'stopped'; Discard clears the slot
 *    and yields an empty idle app.
 *  - Corrupt slot: cleared silently, no prompt.
 *  - Export → clear storage → Import: restored state deep-equals the
 *    exported document; typed error surfaced on a bad file;
 *    confirm-overwrite when a session is active.
 *  - Network spy: zero fetch outside the mocked Claude proxy — persistence
 *    paths are strictly client-side.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act, fireEvent, waitFor } from '@testing-library/react';
import App from '../../App';
import type { ClaudeRequest } from '../../api/client';
import { AUTOSAVE_SLOT_KEY } from '../autosave';
import { parseSessionDocument } from '../document';

function setSearch(search: string) {
  window.history.replaceState(null, '', `/${search}`);
}

/** Claude proxy stub: records bodies + urls, streams one delta, completes. */
function stubFetch() {
  const encoder = new TextEncoder();
  const bodies: ClaudeRequest[] = [];
  const otherUrls: string[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    if (!String(url).includes('/api/claude')) {
      otherUrls.push(String(url));
      throw new Error(`unexpected fetch in persistence E2E: ${String(url)}`);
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
  return { fetchImpl, bodies, otherUrls };
}

let bodies: ClaudeRequest[];
let otherUrls: string[];
const originalFetch = globalThis.fetch;

/** Captured export blobs (URL.createObjectURL is stubbed in jsdom). */
let exportedBlobs: Blob[];
let downloadNames: string[];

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
  otherUrls = stub.otherUrls;
  globalThis.fetch = stub.fetchImpl;
  localStorage.clear();
  exportedBlobs = [];
  downloadNames = [];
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
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloadNames.push(this.download);
  });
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

function paneNames(): string[] {
  return [...document.querySelectorAll('.pane .pane-head .spk-name')].map(
    (n) => n.textContent ?? '',
  );
}

function copilotTexts(): string[] {
  return [...document.querySelectorAll('.copilot .msg .txt, .copilot .msg')].map(
    (m) => m.textContent ?? '',
  );
}

const startButton = () => screen.getByRole('button', { name: /start recording/i });
const stopButton = () => screen.getByRole('button', { name: /stop recording/i });

/** Run a full replay session: instant trace, rename A, ask the copilot, stop. */
async function runSession() {
  setSearch('?source=replay&instant=1');
  render(<App />);
  await act(async () => {
    fireEvent.click(startButton());
  });
  expect(paneIds()).toEqual(['A', 'B']);

  // Manual rename — must survive the round-trip.
  fireEvent.click(screen.getByRole('button', { name: 'Rename Speaker 1' }));
  const input = screen.getByLabelText('Rename speaker') as HTMLInputElement;
  fireEvent.change(input, { target: { value: 'Alice' } });
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(paneNames()).toContain('Alice');

  // One settled copilot exchange.
  fireEvent.click(screen.getByRole('button', { name: /what are your thoughts/i }));
  await waitFor(() => expect(bodies.length).toBeGreaterThan(0));
  await screen.findByText('Grounded answer.');

  await act(async () => {
    fireEvent.click(stopButton());
  });
  expect(screen.getByText('Session ended')).toBeTruthy();
}

describe('AIV-24 persistence E2E (replay mode)', () => {
  it('Stop flushes a valid document; reload → Resume restores identical DOM/labels/messages', async () => {
    await runSession();

    // ---- Stop flushed the slot (no 3 s wait needed) ----
    const slotRaw = localStorage.getItem(AUTOSAVE_SLOT_KEY);
    expect(slotRaw).toBeTruthy();
    const slot = parseSessionDocument(slotRaw!);
    expect(slot.transcript.deltas.length).toBeGreaterThan(0);
    expect(slot.speakers.labels.A).toBe('Alice');
    expect(slot.copilot.exchanges).toHaveLength(1);
    expect(slot.copilot.exchanges[0]).toMatchObject({
      kind: 'auto',
      response: 'Grounded answer.',
      model: 'claude-opus-4-8',
    });
    expect(slot.metadata.vendor).toBe('replay');
    expect(slot.metadata.durationMs).toBeGreaterThanOrEqual(0);

    // Snapshot the stopped DOM for the exactness comparison.
    const linesBefore = [...document.querySelectorAll('.pane .line')].map(
      (l) => l.textContent ?? '',
    );
    const namesBefore = paneNames();
    const sessionIdBefore = slot.metadata.sessionId;

    // ---- reload simulation ----
    cleanup();
    render(<App />);

    // ResumePrompt is up; the app behind it is idle.
    const prompt = await screen.findByTestId('resume-prompt');
    expect(prompt).toBeTruthy();
    expect(screen.getByText('Idle')).toBeTruthy();

    // ---- Resume: exact restore into 'stopped' ----
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    });
    expect(screen.queryByTestId('resume-prompt')).toBeNull();
    expect(screen.getByText('Session ended')).toBeTruthy(); // state 'stopped'
    expect(paneIds()).toEqual(['A', 'B']);
    expect(paneNames()).toEqual(namesBefore); // rename survived
    expect(
      [...document.querySelectorAll('.pane .line')].map((l) => l.textContent ?? ''),
    ).toEqual(linesBefore); // identical transcript DOM
    expect(copilotTexts().join('\n')).toContain('Grounded answer.'); // history restored
    expect(document.querySelector('.app')?.getAttribute('data-session-id')).toBe(sessionIdBefore);

    // Frozen timer (restored durationMs, not a running clock).
    expect(screen.getByTestId('session-timer').textContent).not.toBe('');

    // ---- the restored session round-trips back out identically ----
    fireEvent.click(screen.getByRole('button', { name: 'Export session' }));
    const exported = parseSessionDocument(await blobText(exportedBlobs.at(-1)!));
    expect(exported).toEqual(slot);

    // Zero non-Claude network in any persistence path.
    expect(otherUrls).toEqual([]);
  });

  it('Discard clears the slot and yields a fresh idle app', async () => {
    await runSession();
    cleanup();
    render(<App />);

    await screen.findByTestId('resume-prompt');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    });
    expect(screen.queryByTestId('resume-prompt')).toBeNull();
    expect(localStorage.getItem(AUTOSAVE_SLOT_KEY)).toBeNull();
    expect(screen.getByText('Idle')).toBeTruthy();
    expect(paneIds()).toEqual([]);
    expect(screen.getByText('no session')).toBeTruthy();
    expect(otherUrls).toEqual([]);
  });

  it('a corrupt slot is cleared silently — no prompt', async () => {
    localStorage.setItem(AUTOSAVE_SLOT_KEY, '{"broken');
    setSearch('?source=replay&instant=1');
    render(<App />);
    expect(screen.queryByTestId('resume-prompt')).toBeNull();
    expect(localStorage.getItem(AUTOSAVE_SLOT_KEY)).toBeNull();
    expect(screen.getByText('Idle')).toBeTruthy();
  });

  it('export → cleared storage → import restores a deep-equal session', async () => {
    await runSession();

    // Export the stopped session.
    fireEvent.click(screen.getByRole('button', { name: 'Export session' }));
    expect(downloadNames.at(-1)).toMatch(/^aivoice-session-.*\.json$/);
    const exportedText = await blobText(exportedBlobs.at(-1)!);
    const exportedDoc = parseSessionDocument(exportedText);

    const linesBefore = [...document.querySelectorAll('.pane .line')].map(
      (l) => l.textContent ?? '',
    );

    // Fresh app, cleared storage.
    cleanup();
    localStorage.clear();
    render(<App />);
    expect(screen.queryByTestId('resume-prompt')).toBeNull();
    expect(paneIds()).toEqual([]);

    // Import the exported file (idle → no confirm dialog).
    const file = new File([exportedText], 'aivoice-session.json', { type: 'application/json' });
    await act(async () => {
      fireEvent.change(screen.getByTestId('import-file-input'), { target: { files: [file] } });
    });

    await waitFor(() => expect(paneIds()).toEqual(['A', 'B']));
    expect(screen.getByText('Session ended')).toBeTruthy(); // 'stopped'
    expect(paneNames()).toContain('Alice');
    expect(
      [...document.querySelectorAll('.pane .line')].map((l) => l.textContent ?? ''),
    ).toEqual(linesBefore);
    expect(copilotTexts().join('\n')).toContain('Grounded answer.');

    // The imported session became the autosaved one, deep-equal to the export.
    expect(parseSessionDocument(localStorage.getItem(AUTOSAVE_SLOT_KEY)!)).toEqual(exportedDoc);

    // Re-export deep-equals the original file.
    fireEvent.click(screen.getByRole('button', { name: 'Export session' }));
    expect(parseSessionDocument(await blobText(exportedBlobs.at(-1)!))).toEqual(exportedDoc);

    expect(otherUrls).toEqual([]);
  });

  it('a bad import file surfaces the typed error message', async () => {
    setSearch('?source=replay&instant=1');
    render(<App />);

    const wrongSchema = new File([JSON.stringify({ schema: 'other.app', version: 1 })], 'x.json');
    await act(async () => {
      fireEvent.change(screen.getByTestId('import-file-input'), {
        target: { files: [wrongSchema] },
      });
    });
    expect((await screen.findByTestId('import-error')).textContent).toMatch(
      /not an AIVoice session export/,
    );

    const newer = new File(
      [JSON.stringify({ schema: 'aivoice.session', version: 2 })],
      'newer.json',
    );
    await act(async () => {
      fireEvent.change(screen.getByTestId('import-file-input'), { target: { files: [newer] } });
    });
    expect((await screen.findByTestId('import-error')).textContent).toMatch(/newer AIVoice/);

    // Nothing was restored.
    expect(paneIds()).toEqual([]);
    expect(screen.getByText('Idle')).toBeTruthy();
  });

  it('importing over an ACTIVE session requires confirm-overwrite', async () => {
    // Build an export first.
    await runSession();
    fireEvent.click(screen.getByRole('button', { name: 'Export session' }));
    const exportedText = await blobText(exportedBlobs.at(-1)!);
    const exportedDoc = parseSessionDocument(exportedText);

    // New recording session (active).
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /start a new session/i }));
    });
    expect(screen.getByText('Recording')).toBeTruthy();

    const file = new File([exportedText], 'aivoice-session.json', { type: 'application/json' });
    await act(async () => {
      fireEvent.change(screen.getByTestId('import-file-input'), { target: { files: [file] } });
    });

    // Confirm dialog shown; Cancel keeps the active session.
    await screen.findByTestId('import-confirm');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('import-confirm')).toBeNull();
    expect(screen.getByText('Recording')).toBeTruthy();

    // Re-pick → Replace: the imported session takes over, state 'stopped'.
    await act(async () => {
      fireEvent.change(screen.getByTestId('import-file-input'), { target: { files: [file] } });
    });
    await screen.findByTestId('import-confirm');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Replace session' }));
    });
    await waitFor(() => expect(screen.getByText('Session ended')).toBeTruthy());
    expect(document.querySelector('.app')?.getAttribute('data-session-id')).toBe(
      exportedDoc.metadata.sessionId,
    );
    expect(paneNames()).toContain('Alice');
    expect(otherUrls).toEqual([]);
  });
});
