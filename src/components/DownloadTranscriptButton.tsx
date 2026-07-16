/**
 * AIV-22 — topbar Download button.
 *
 * Enabled whenever the store holds ≥1 delta (mid-recording or stopped).
 * Click renders `transcriptToMarkdown` over the CURRENT deltas + labels and
 * triggers a client-side Blob download — zero network.
 *
 * Filename: `aivoice-transcript-<ISO>.md` (colons replaced with `-` so the
 * name is valid on every filesystem).
 *
 * Mounted in the topbar Download slot (AIV-23) with the SessionProvider's
 * store/labels/meta; `icon-btn` markup matches the design mockups.
 */
import { useSyncExternalStore } from 'react';
import type { TranscriptStore } from '../transcript/store';
import type { SpeakerLabelMap } from '../transcript/speakers';
import { transcriptToMarkdown } from '../export/markdown';
import { downloadTextFile } from '../export/download';

export interface DownloadTranscriptButtonProps {
  store: TranscriptStore;
  labels: SpeakerLabelMap;
  /** Session start, epoch ms. */
  startedAt: number;
  /**
   * Frozen duration after stop; omit while recording — the duration is then
   * computed at click time as `now - startedAt`.
   */
  durationMs?: number;
  /** Injectable clock for tests. */
  now?: () => number;
}

export function transcriptFilename(atMs: number): string {
  return `aivoice-transcript-${new Date(atMs).toISOString().replace(/:/g, '-')}.md`;
}

export default function DownloadTranscriptButton({
  store,
  labels,
  startedAt,
  durationMs,
  now = Date.now,
}: DownloadTranscriptButtonProps) {
  // Re-render on append so the enabled state tracks the store live.
  const deltaCount = useSyncExternalStore(
    (onChange) => store.subscribe(onChange),
    () => store.getDeltas().length,
  );

  const handleDownload = () => {
    const at = now();
    const markdown = transcriptToMarkdown(store.getDeltas(), labels, {
      startedAt,
      durationMs: durationMs ?? at - startedAt,
    });
    downloadTextFile(transcriptFilename(at), markdown);
  };

  return (
    <button
      type="button"
      className="icon-btn"
      aria-label="Download transcript"
      disabled={deltaCount === 0}
      onClick={handleDownload}
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 3v12m0 0l-4-4m4 4l4-4M5 21h14" />
      </svg>
      Download
    </button>
  );
}
