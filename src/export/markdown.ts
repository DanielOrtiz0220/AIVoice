/**
 * AIV-22 — pure Markdown export of the transcript.
 *
 * `transcriptToMarkdown(deltas, labels, meta)` folds the append-only delta
 * log (corrections re-attribute/rewrite BEFORE grouping) and renders:
 *
 *   - a header: session date (ISO), `h:mm:ss` duration, distinct post-merge
 *     speaker count;
 *   - a chronological body grouped under `## <current label>` sections —
 *     consecutive turns by the same DISPLAY speaker (post-merge, post-rename,
 *     post-correction) share one section.
 *
 * Guarantees:
 *   - Pure and deterministic for a given (deltas, labels, meta).
 *   - Zero network / zero DOM — reusable from tests and the session export.
 *   - Body is append-stable: appending turn-final deltas with unchanged
 *     labels only ever appends bytes (mid-session output is a prefix of the
 *     post-stop output; see transcriptBodyMarkdown).
 *   - Correction folding is TOLERANT of future correction kinds: any
 *     non-`turn-final` delta is treated as a correction — a `speakerId`
 *     re-attributes the turn, a `text` rewrites it, anything else is
 *     ignored. This already covers `speaker-correction`, the stretch
 *     `text-correction`, and unknown kinds from newer session documents.
 */
import { chronologicalDeltas, speakerIdSource } from '../transcript/chronology';
import type { TranscriptDelta } from '../transcript/store';
import { UNKNOWN_SPEAKER_LABEL, type SpeakerLabelMap } from '../transcript/speakers';

export interface TranscriptMeta {
  /** Session start, epoch milliseconds. */
  startedAt: number;
  /** Session duration in milliseconds (live: now - startedAt; stopped: frozen). */
  durationMs: number;
}

interface FoldedLine {
  speakerId: string | null;
  pending: boolean;
  text: string;
}

/**
 * Source tag for a folded line (AIV-25 two-stream): ' · Mic' / ' · Tab'
 * appended to the section header when the session prefixed speaker ids per
 * capture source. Single-stream sessions (unprefixed ids) get no tag.
 */
function sourceTag(line: FoldedLine): string {
  if (line.pending || line.speakerId === null) return '';
  const source = speakerIdSource(line.speakerId);
  return source === null ? '' : source === 'tab' ? ' · Tab' : ' · Mic';
}

/** Format milliseconds as `h:mm:ss` (hours unpadded, e.g. "0:01:23"). */
export function formatDuration(durationMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Fold the delta log into chronological lines. Latest correction per turn
 * wins; line ORDER stays the original turn-final order (append-only).
 * Tolerant of future correction kinds (see module docs).
 */
function foldDeltas(rawDeltas: readonly TranscriptDelta[]): FoldedLine[] {
  const lines: FoldedLine[] = [];
  const byTurn = new Map<string, FoldedLine>();

  // Two-stream sessions fold in merged chronological order (identity for
  // single-source logs — append-stability preserved).
  for (const d of chronologicalDeltas(rawDeltas)) {
    if (d.kind === 'turn-final') {
      const line: FoldedLine = {
        speakerId: d.speakerId,
        pending: d.attribution === 'PENDING',
        text: d.text,
      };
      lines.push(line);
      byTurn.set(d.turnId, line);
    } else {
      // Correction family (speaker-correction, text-correction, and any
      // future kind) — fold tolerantly by shape, not by kind name.
      const rec = d as { turnId?: unknown; speakerId?: unknown; text?: unknown };
      const line = typeof rec.turnId === 'string' ? byTurn.get(rec.turnId) : undefined;
      if (!line) continue;
      if (typeof rec.speakerId === 'string') {
        line.speakerId = rec.speakerId;
        line.pending = false;
      }
      if (typeof rec.text === 'string') line.text = rec.text;
    }
  }
  return lines;
}

function displayLabel(line: FoldedLine, labels: SpeakerLabelMap): string {
  // PENDING attribution never claims a numbered label in the export.
  return line.pending ? labels.labelFor(null) : labels.labelFor(line.speakerId);
}

/**
 * Distinct post-merge speaker count: distinct display labels across
 * attributed (non-PENDING) lines after folding corrections. Merged-away ids
 * resolve to their target's label, so a merge collapses the count.
 */
function countSpeakers(lines: FoldedLine[], labels: SpeakerLabelMap): number {
  const distinct = new Set<string>();
  for (const line of lines) {
    const label = displayLabel(line, labels);
    if (label !== UNKNOWN_SPEAKER_LABEL) distinct.add(label);
  }
  return distinct.size;
}

/**
 * Body only (no header): chronological `## <label>` sections; consecutive
 * same-display-speaker turns share a section. Append-stable: with unchanged
 * labels and no corrections, appending deltas only appends bytes.
 */
export function transcriptBodyMarkdown(
  deltas: readonly TranscriptDelta[],
  labels: SpeakerLabelMap,
): string {
  const lines = foldDeltas(deltas);
  const parts: string[] = [];
  let currentLabel: string | null = null;

  for (const line of lines) {
    const label = displayLabel(line, labels) + sourceTag(line);
    if (label !== currentLabel) {
      parts.push(`## ${label}`);
      currentLabel = label;
    }
    parts.push(line.text);
  }
  return parts.join('\n\n');
}

/** Full Markdown document: header + body (see module docs). */
export function transcriptToMarkdown(
  deltas: readonly TranscriptDelta[],
  labels: SpeakerLabelMap,
  meta: TranscriptMeta,
): string {
  const lines = foldDeltas(deltas);
  const header = [
    '# AIVoice Transcript',
    '',
    `- **Date:** ${new Date(meta.startedAt).toISOString()}`,
    `- **Duration:** ${formatDuration(meta.durationMs)}`,
    `- **Speakers:** ${countSpeakers(lines, labels)}`,
  ].join('\n');

  const body = transcriptBodyMarkdown(deltas, labels);
  return body.length > 0 ? `${header}\n\n${body}\n` : `${header}\n`;
}
