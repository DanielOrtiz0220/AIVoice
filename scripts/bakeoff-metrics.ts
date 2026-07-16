/**
 * Pure metric computations for the AIV-25 vendor bake-off (unit-tested in
 * scripts/bakeoff-metrics.test.ts; no I/O here).
 *
 * Accuracy: each vendor word is assigned the reference speaker active at the
 * word's midpoint (from segment-level ground truth). We then search the
 * one-to-one reference↔vendor label mapping that maximizes agreement
 * (brute-force over permutations — label sets are tiny) and report
 * matched / scored. Words whose midpoint falls in an inter-segment gap are
 * excluded from scoring (the reference has no opinion there).
 */

export interface RefSegment {
  speakerId: string;
  startMs: number;
  endMs: number;
}

export interface ScoredWord {
  /** Vendor speaker label (null = vendor left it unattributed). */
  speakerId: string | null;
  /** Word midpoint in stream-time ms. */
  midMs: number;
}

/** Reference speaker active at time tMs, or null if in a gap. */
export function refSpeakerAt(segments: RefSegment[], tMs: number): string | null {
  for (const s of segments) {
    if (tMs >= s.startMs && tMs < s.endMs) return s.speakerId;
  }
  return null;
}

/** All permutations of an array (label sets are ≤ ~6, so this is fine). */
function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs];
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i++) {
    const rest = [...xs.slice(0, i), ...xs.slice(i + 1)];
    for (const p of permutations(rest)) out.push([xs[i], ...p]);
  }
  return out;
}

export interface AccuracyResult {
  /** matched / scored under the optimal label mapping. */
  accuracy: number;
  /** Words with a reference opinion AND a vendor label. */
  scored: number;
  matched: number;
  /** Words the vendor never attributed (null speakerId) — reported separately. */
  unattributed: number;
  /** Words whose midpoint fell in a reference gap (excluded). */
  outOfReference: number;
  /** Chosen vendor→reference label mapping. */
  mapping: Record<string, string>;
  vendorSpeakerCount: number;
  referenceSpeakerCount: number;
  /** vendorSpeakerCount − referenceSpeakerCount. */
  speakerCountDelta: number;
}

/**
 * Word-level attribution accuracy after optimal reference↔vendor label
 * mapping. Brute-forces all injective mappings from the SMALLER label set
 * into the larger one and keeps the best.
 */
export function attributionAccuracy(
  words: ScoredWord[],
  segments: RefSegment[],
): AccuracyResult {
  const refLabels = [...new Set(segments.map((s) => s.speakerId))];

  // confusion[vendorLabel][refLabel] = count
  const confusion = new Map<string, Map<string, number>>();
  let unattributed = 0;
  let outOfReference = 0;
  let scored = 0;

  for (const w of words) {
    const ref = refSpeakerAt(segments, w.midMs);
    if (ref === null) {
      outOfReference++;
      continue;
    }
    if (w.speakerId === null) {
      unattributed++;
      continue;
    }
    scored++;
    if (!confusion.has(w.speakerId)) confusion.set(w.speakerId, new Map());
    const row = confusion.get(w.speakerId)!;
    row.set(ref, (row.get(ref) ?? 0) + 1);
  }

  const vendorLabels = [...confusion.keys()];
  let best = 0;
  let bestMapping: Record<string, string> = {};

  if (vendorLabels.length > 0 && refLabels.length > 0) {
    // Map the smaller set into permutations of the larger.
    if (vendorLabels.length <= refLabels.length) {
      for (const perm of permutations(refLabels)) {
        let total = 0;
        const mapping: Record<string, string> = {};
        for (let i = 0; i < vendorLabels.length; i++) {
          mapping[vendorLabels[i]] = perm[i];
          total += confusion.get(vendorLabels[i])!.get(perm[i]) ?? 0;
        }
        if (total > best || Object.keys(bestMapping).length === 0) {
          if (total >= best) {
            best = total;
            bestMapping = mapping;
          }
        }
      }
    } else {
      for (const perm of permutations(vendorLabels)) {
        let total = 0;
        const mapping: Record<string, string> = {};
        for (let i = 0; i < refLabels.length; i++) {
          mapping[perm[i]] = refLabels[i];
          total += confusion.get(perm[i])!.get(refLabels[i]) ?? 0;
        }
        if (total >= best) {
          best = total;
          bestMapping = mapping;
        }
      }
    }
  }

  return {
    accuracy: scored > 0 ? best / scored : 0,
    scored,
    matched: best,
    unattributed,
    outOfReference,
    mapping: bestMapping,
    vendorSpeakerCount: vendorLabels.length,
    referenceSpeakerCount: refLabels.length,
    speakerCountDelta: vendorLabels.length - refLabels.length,
  };
}

/** Linear-interpolated percentile (p in [0,100]) of a non-empty sample. */
export function percentile(xs: number[], p: number): number {
  if (xs.length === 0) return NaN;
  const sorted = [...xs].sort((a, b) => a - b);
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}
