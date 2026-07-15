import type { LiveSession } from '../live/useLiveSession';

/**
 * Crude transcript view (Task 7 wiring): the serialized store output with
 * PENDING lines marked. Replaced by src/panes/* in AIV-19.
 */
export default function SpeakerPanes({ session }: { session: LiveSession }) {
  const lines = session.serialized.length > 0 ? session.serialized.split('\n') : [];
  return (
    <section aria-label="Speaker panes">
      <h2 style={{ fontSize: 13, letterSpacing: 1, opacity: 0.6 }}>SPEAKERS</h2>
      {lines.length === 0 && session.pendingLines.length === 0 ? (
        <p style={{ opacity: 0.5 }}>No speakers yet — press Record to start.</p>
      ) : (
        <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 14, lineHeight: 1.7 }}>
          {lines.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
          {session.pendingLines.map((line, i) => (
            <div key={`p${i}`} style={{ opacity: 0.5, fontStyle: 'italic' }}>
              [attributing…] {line}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
