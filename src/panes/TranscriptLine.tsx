/**
 * One transcript line inside a speaker pane (AIV-19 Task 8).
 * Purely presentational — matches `.line` in main-live-*.html:
 *   - mono timestamp (`.ts`)
 *   - code-switch segments (`.cs`) with a language chip (`.cs-tag`)
 *   - interim lines greyed with a blinking caret (`.line.interim`)
 */

export interface LineSegment {
  text: string;
  /**
   * Code-switch chip label (e.g. "DE", "ES→EN"). When set, the segment is
   * rendered underlined-dashed with the chip appended, per the mockups.
   */
  langTag?: string;
}

export interface TranscriptLineData {
  id: string;
  /** Mono timestamp, e.g. "12:31". Omitted on interim lines in the mockups. */
  timestamp?: string;
  segments: LineSegment[];
  /** Interim (still-streaming) line: greyed + blinking caret, no timestamp. */
  interim?: boolean;
}

export default function TranscriptLine({ line }: { line: TranscriptLineData }) {
  return (
    <p className={line.interim ? 'line interim' : 'line'}>
      {line.timestamp !== undefined && <span className="ts">{line.timestamp}</span>}
      {line.segments.map((seg, i) =>
        seg.langTag ? (
          <span className="cs" key={i}>
            {seg.text}
            <span className="cs-tag">{seg.langTag}</span>
          </span>
        ) : (
          <span key={i}>{seg.text}</span>
        ),
      )}
      {line.interim && <span className="caret" aria-hidden="true" />}
    </p>
  );
}
