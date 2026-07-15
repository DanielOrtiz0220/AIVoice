/**
 * One speaker pane card (AIV-19 Task 8) — matches `.pane` in
 * main-live-*.html: header (color swatch, name, rename hint, language meta,
 * kebab button) + scrollable body of transcript lines.
 *
 * Purely presentational: props in, DOM out. The pane model (Task 10) and the
 * rename/merge interactions (Task 11) plug in behind these props.
 */
import TranscriptLine, { type TranscriptLineData } from './TranscriptLine';
import { useAutoFollow } from './useAutoFollow';

export interface SpeakerPaneData {
  speakerId: string;
  /** Current display label from the SpeakerLabelMap overlay. */
  name: string;
  /** 1-based accent slot → --spk-N token (wraps after 4, like the mockups). */
  accentIndex: number;
  /** Language meta for the header, e.g. "EN · DE". */
  languages?: string;
  lines: TranscriptLineData[];
}

/** The mockups define 4 speaker accents; further speakers wrap around. */
const ACCENT_COUNT = 4;

export function speakerAccentVar(accentIndex: number): string {
  const slot = ((accentIndex - 1) % ACCENT_COUNT) + 1;
  return `var(--spk-${slot})`;
}

export default function SpeakerPane({ pane }: { pane: SpeakerPaneData }) {
  const swatch = speakerAccentVar(pane.accentIndex);
  // Auto-follow: pinned to the bottom while following; recompute whenever
  // the rendered content changes (line count + last line's text).
  const lastLine = pane.lines[pane.lines.length - 1];
  const contentKey = `${pane.lines.length}:${lastLine ? lastLine.segments.map((s) => s.text).join(' ') : ''}`;
  const follow = useAutoFollow<HTMLDivElement>(contentKey);
  return (
    <div className="pane" data-speaker-id={pane.speakerId}>
      <div className="pane-head">
        <span className="spk-swatch" style={{ background: swatch }} aria-hidden="true" />
        <span className="spk-name">{pane.name}</span>
        <span className="spk-edit-hint">click to rename</span>
        <span className="spacer" style={{ flex: 1 }} />
        {pane.languages && <span className="spk-meta">{pane.languages}</span>}
        <button className="kebab" type="button" aria-label={`${pane.name} options`} aria-haspopup="menu">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <circle cx="12" cy="5" r="1.6" />
            <circle cx="12" cy="12" r="1.6" />
            <circle cx="12" cy="19" r="1.6" />
          </svg>
        </button>
      </div>
      <div
        className="pane-body"
        role="log"
        aria-label={`${pane.name} transcript`}
        ref={follow.ref}
        onScroll={follow.onScroll}
      >
        {pane.lines.map((line) => (
          <TranscriptLine key={line.id} line={line} />
        ))}
      </div>
      {follow.following && (
        <span className="auto-follow" aria-hidden="true">
          ↓ following
        </span>
      )}
    </div>
  );
}
