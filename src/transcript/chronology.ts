/**
 * Two-stream chronological ordering (AIV-25 stretch, plan Task 24).
 *
 * With "Capture remote call" enabled the session appends deltas from TWO
 * independent AssemblyAI sockets (mic + tab). Each stream's word timestamps
 * are wallclock-offset at ingest (see src/capture/two-stream.ts), so the
 * merged chronological order is simply "order turns by first-word startMs".
 * Store APPEND order, however, interleaves by network arrival — a slow mic
 * turn can land after a faster tab turn that was spoken later.
 *
 * `chronologicalDeltas` is the ONE shared re-ordering every fold applies
 * (pane model, copilot live source, prompt serializer, Markdown export), so
 * all consumers see the same merged order:
 *
 *  - single-source logs (no `source` stamps, or all one source) are returned
 *    UNCHANGED — same reference, zero behavior change for every existing
 *    session, and the copilot's append-stable prompt prefix (Anthropic
 *    cache_control) keeps its guarantee;
 *  - multi-source logs get a stable sort by per-turn anchor = the turn-final's
 *    first word startMs. Corrections inherit their turn's anchor and tie-break
 *    by original position, so a correction NEVER precedes its turn-final and
 *    same-anchor deltas keep arrival order.
 */
import type { TranscriptDelta } from './store';

export type DeltaSource = 'mic' | 'tab';

// ---- per-source id prefixing (shared label space, zero collisions) ----------
// Both sockets emit vendor ids from the SAME space (speaker_A, turn_0, …), so
// two-stream sessions prefix every id at ingest (src/capture/two-stream.ts).
// Single-stream sessions never prefix — unprefixed ids read as mic.

/** `speaker_A` + 'tab' → `tab:speaker_A`. */
export function prefixSpeakerId(source: DeltaSource, speakerId: string): string {
  return `${source}:${speakerId}`;
}

/**
 * Source encoded in a prefixed speakerId; null for unprefixed ids (legacy
 * single-stream sessions never prefix, so null ⇒ no badge).
 */
export function speakerIdSource(speakerId: string): DeltaSource | null {
  if (speakerId.startsWith('mic:')) return 'mic';
  if (speakerId.startsWith('tab:')) return 'tab';
  return null;
}

/** Effective source of a delta (missing stamp = the legacy mic-only path). */
export function deltaSource(d: TranscriptDelta): DeltaSource {
  return d.kind === 'turn-final' && d.source === 'tab' ? 'tab' : 'mic';
}

/** True when the log holds turn-finals from BOTH sources. */
export function isMultiSource(deltas: readonly TranscriptDelta[]): boolean {
  let seen: DeltaSource | null = null;
  for (const d of deltas) {
    if (d.kind !== 'turn-final') continue;
    const s = deltaSource(d);
    if (seen === null) seen = s;
    else if (seen !== s) return true;
  }
  return false;
}

/**
 * Mic-only view of the delta log (identity for single-source logs). The
 * batch repair pass re-transcribes the SESSION BUFFER, which tees mic frames
 * only — diffing it against tab turns would mis-correct them, so the repair
 * fold must see the mic stream alone. Tab turn-finals AND their corrections
 * (prefixed `tab:` turnIds) are excluded.
 */
export function micOnlyDeltas(deltas: readonly TranscriptDelta[]): readonly TranscriptDelta[] {
  if (!isMultiSource(deltas)) return deltas;
  return deltas.filter((d) =>
    d.kind === 'turn-final' ? deltaSource(d) === 'mic' : !d.turnId.startsWith('tab:'),
  );
}

/**
 * Merged chronological order for multi-source logs; identity (same array
 * reference) otherwise. Pure — never mutates the input.
 */
export function chronologicalDeltas(
  deltas: readonly TranscriptDelta[],
): readonly TranscriptDelta[] {
  if (!isMultiSource(deltas)) return deltas;

  const anchorByTurn = new Map<string, number>();
  let lastAnchor = Number.NEGATIVE_INFINITY;
  const keyed = deltas.map((d, index) => {
    let anchor: number;
    if (d.kind === 'turn-final') {
      // Anchor = first word's (wallclock-offset) startMs; a wordless final
      // keeps its arrival position relative to the previous anchor.
      anchor = d.words[0]?.startMs ?? lastAnchor;
      anchorByTurn.set(d.turnId, anchor);
      lastAnchor = anchor;
    } else {
      // Corrections sort WITH their turn (never before it — index tie-break).
      anchor = anchorByTurn.get(d.turnId) ?? lastAnchor;
    }
    return { d, index, anchor };
  });

  return keyed.sort((a, b) => a.anchor - b.anchor || a.index - b.index).map((k) => k.d);
}
