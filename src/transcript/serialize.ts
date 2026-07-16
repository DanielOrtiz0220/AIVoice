/**
 * Folds transcript deltas + the label overlay into "Speaker 2: …" lines for
 * the copilot prompt.
 *
 * Guarantees (see plan / docs/adr/0001):
 * - Deterministic for a given (deltas, labels) input.
 * - Append-stable prefix: appending turn-final deltas with unchanged labels
 *   never changes previously produced bytes (protects Anthropic
 *   cache_control prompt caching).
 * - speaker-correction / text-correction (batch repair) / rename / merge may
 *   rewrite lines from the divergence point onward (accepted, documented);
 *   lines are never reordered or deleted. Every line BEFORE the earliest
 *   corrected turn stays byte-identical, so the Anthropic cache_control
 *   prefix up to the divergence point survives a repair pass.
 * - PENDING attribution with no speaker estimate renders as "Speaker ?" and
 *   is marked as still attributing.
 */
import { chronologicalDeltas } from './chronology';
import type { TranscriptDelta } from './store';
import type { SpeakerLabelMap } from './speakers';

/** One folded transcript line: the turn's CURRENT state after corrections. */
export interface TranscriptLine {
  speakerId: string | null;
  pending: boolean;
  text: string;
}

/**
 * Fold the delta log into per-turn current lines: latest speaker-correction /
 * text-correction per turn wins, but the line ORDER stays the original
 * turn-final order (append-only). Two-stream sessions (AIV-25 stretch) fold
 * in merged chronological order — identity for single-source logs, so the
 * append-stable prefix is preserved. Shared by serializeForPrompt and the
 * copilot live source (src/copilot/liveSource.ts).
 */
export function foldTranscriptLines(rawDeltas: readonly TranscriptDelta[]): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  const byTurn = new Map<string, TranscriptLine>();

  for (const d of chronologicalDeltas(rawDeltas)) {
    if (d.kind === 'turn-final') {
      const line: TranscriptLine = {
        speakerId: d.speakerId,
        pending: d.attribution === 'PENDING',
        text: d.text,
      };
      lines.push(line);
      byTurn.set(d.turnId, line);
    } else if (d.kind === 'speaker-correction') {
      const line = byTurn.get(d.turnId);
      if (line) {
        line.speakerId = d.speakerId;
        line.pending = false;
      }
    } else if (d.kind === 'text-correction') {
      const line = byTurn.get(d.turnId);
      if (line) line.text = d.text;
    }
  }
  return lines;
}

export function serializeForPrompt(
  rawDeltas: readonly TranscriptDelta[],
  labels: SpeakerLabelMap,
): string {
  return foldTranscriptLines(rawDeltas)
    .map((line) => {
      // PENDING attribution renders as "Speaker ?" (marked as attributing):
      // an unconfirmed estimate never claims a numbered label in the prompt.
      const label = line.pending ? labels.labelFor(null) : labels.labelFor(line.speakerId);
      const suffix = line.pending ? ' [attributing…]' : '';
      return `${label}${suffix}: ${line.text}`;
    })
    .join('\n');
}
