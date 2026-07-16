// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import DownloadTranscriptButton, { transcriptFilename } from './DownloadTranscriptButton';
import { createTranscriptStore, type TranscriptStore } from '../transcript/store';
import { createSpeakerLabelMap } from '../transcript/speakers';

/** jsdom's Blob has no .text() — read it via FileReader. */
function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function appendTurn(store: TranscriptStore, turnId: string, speakerId: string, text: string) {
  store.append({
    kind: 'turn-final',
    turnId,
    speakerId,
    attribution: 'FINALIZED',
    text,
    words: [
      { text, speakerId, attribution: 'FINALIZED', startMs: 0, endMs: 100 },
    ],
  });
}

describe('DownloadTranscriptButton', () => {
  let createObjectURL: ReturnType<typeof vi.fn>;
  let revokeObjectURL: ReturnType<typeof vi.fn>;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let clicked: HTMLAnchorElement[];

  beforeEach(() => {
    clicked = [];
    // jsdom lacks createObjectURL — stub it and record calls.
    createObjectURL = vi.fn(() => 'blob:mock-url');
    revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(Object.create(URL), {
      createObjectURL,
      revokeObjectURL,
    }));
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    // Record anchor clicks without navigating.
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this);
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is disabled with zero deltas and enables live once the first delta arrives', () => {
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    render(
      <DownloadTranscriptButton store={store} labels={labels} startedAt={Date.now()} />,
    );
    const button = screen.getByRole('button', { name: /download transcript/i });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    act(() => {
      appendTurn(store, 't0', 'A', 'Hello.');
    });
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it('stays enabled mid-recording or stopped (any ≥1-delta state)', () => {
    const store = createTranscriptStore();
    appendTurn(store, 't0', 'A', 'Hello.');
    render(
      <DownloadTranscriptButton
        store={store}
        labels={createSpeakerLabelMap()}
        startedAt={Date.now()}
        durationMs={5_000}
      />,
    );
    expect((screen.getByRole('button', { name: /download transcript/i }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('click creates a Blob object URL, downloads the markdown, revokes, and makes zero network calls', async () => {
    const startedAt = Date.UTC(2026, 6, 15, 12, 0, 0);
    const clickAt = startedAt + 83_000;
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    appendTurn(store, 't0', 'A', 'Hello there.');
    labels.rename('A', 'Alice');

    render(
      <DownloadTranscriptButton
        store={store}
        labels={labels}
        startedAt={startedAt}
        now={() => clickAt}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /download transcript/i }));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toContain('text/markdown');
    const text = await blobText(blob);
    expect(text).toContain('# AIVoice Transcript');
    expect(text).toContain('- **Duration:** 0:01:23'); // now - startedAt
    expect(text).toContain('## Alice');
    expect(text).toContain('Hello there.');

    expect(clicked).toHaveLength(1);
    expect(clicked[0].download).toBe(transcriptFilename(clickAt));
    expect(clicked[0].download).toBe('aivoice-transcript-2026-07-15T12-01-23.000Z.md');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('uses the frozen durationMs when provided (stopped session)', async () => {
    const store = createTranscriptStore();
    appendTurn(store, 't0', 'A', 'Hi.');
    render(
      <DownloadTranscriptButton
        store={store}
        labels={createSpeakerLabelMap()}
        startedAt={Date.UTC(2026, 6, 15)}
        durationMs={3_661_000}
        now={() => Date.UTC(2026, 6, 16)} // click much later — must NOT be used
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /download transcript/i }));
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(await blobText(blob)).toContain('- **Duration:** 1:01:01');
  });

  it('filename is aivoice-transcript-<ISO>.md with filesystem-safe colons', () => {
    const name = transcriptFilename(Date.UTC(2026, 0, 2, 3, 4, 5, 6));
    expect(name).toBe('aivoice-transcript-2026-01-02T03-04-05.006Z.md');
    expect(name).not.toContain(':');
  });
});
