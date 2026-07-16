/**
 * The "attributing…" tail strip (AIV-19 Task 10) — PENDING words in arrival
 * order, greyed + italic, rendered UNDER the pane grid (never inside a
 * pane). Matches `.tail` in main-live-*.html: animated label dots + `.w`
 * words with the freshest material slightly brighter (`.w.fresh`).
 */
import type { TailWord } from './usePaneModel';

export default function TailStrip({ words }: { words: readonly TailWord[] }) {
  if (words.length === 0) return null;
  return (
    <div
      className="tail"
      data-testid="tail-strip"
      aria-label="Words awaiting speaker attribution"
    >
      <span className="tail-label">
        attributing
        <span className="tail-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </span>
      <span className="pending">
        {words.map((w) => (
          <span className={w.fresh ? 'w fresh' : 'w'} key={w.id}>
            {w.text}{' '}
          </span>
        ))}
      </span>
    </div>
  );
}
