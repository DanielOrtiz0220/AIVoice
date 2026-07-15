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
 * NOT mounted yet — the AIV-23 integration task wires it into the topbar
 * Download slot with the SessionProvider's store/labels/meta.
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
      aria-label="Download transcript"
      disabled={deltaCount === 0}
      onClick={handleDownload}
    >
      ↓ Download
    </button>
  );
}
