/**
 * Speaker label map — a pure OVERLAY over vendor speaker ids.
 * Renames, merges and relabels never touch the transcript store; they only
 * change how ids resolve to display labels at render/serialize time.
 *
 * - labelFor(null / unknown-but-unregistered) → "Speaker ?"
 * - auto-numbering: "Speaker 1", "Speaker 2", … in first-appearance order
 * - merge(from, into): from resolves to into's label; overlay only
 * - relabel(from, to): vendor retires id `from` in favor of `to`; the pane
 *   identity (label, including any manual rename of `from`) survives on `to`.
 */

export interface SpeakerLabelMap {
  labelFor(speakerId: string | null): string; // null/unknown → "Speaker ?"
  rename(speakerId: string, label: string): void; // overlay; never touches store
  merge(fromId: string, intoId: string): void; // overlay; manual + vendor merges
  unmerge(fromId: string, intoId: string): void; // revert of the most recent matching merge (toast Undo)
  relabel(fromId: string, toId: string): void; // vendor id retirement; pane identity survives
  speakers(): Array<{ speakerId: string; label: string }>; // first-appearance order
  subscribe(fn: () => void): () => void;
  toJSON(): { labels: Record<string, string>; merges: { from: string; into: string }[] };
}

export const UNKNOWN_SPEAKER_LABEL = 'Speaker ?';

/**
 * Follow a merge chain to its terminal id (with cycle guard). `onHop` is
 * called with each merged-away id crossed on the way (used by the pane model
 * to compute merge placement). Shared by the label map and the pane model.
 */
export function resolveMergeChain(
  merges: readonly { from: string; into: string }[],
  speakerId: string,
  onHop?: (from: string) => void,
): string {
  let current = speakerId;
  const seen = new Set<string>([current]);
  for (;;) {
    const merge = merges.find((m) => m.from === current);
    if (!merge || seen.has(merge.into)) return current;
    onHop?.(current);
    current = merge.into;
    seen.add(current);
  }
}

export function createSpeakerLabelMap(
  init?: ReturnType<SpeakerLabelMap['toJSON']>,
): SpeakerLabelMap {
  // labels: speakerId → explicit label (auto-assigned or renamed), insertion
  // order = first-appearance order.
  const labels = new Map<string, string>(Object.entries(init?.labels ?? {}));
  const merges: { from: string; into: string }[] = (init?.merges ?? []).map((m) => ({ ...m }));
  const subscribers = new Set<() => void>();
  let autoCounter = countAutoAssigned(labels);

  function countAutoAssigned(map: Map<string, string>): number {
    // Resume numbering after the highest existing "Speaker N" label so
    // restored sessions keep numbering stable.
    let max = 0;
    for (const label of map.values()) {
      const m = /^Speaker (\d+)$/.exec(label);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return max;
  }

  function notify() {
    for (const fn of subscribers) fn();
  }

  function resolve(speakerId: string): string {
    return resolveMergeChain(merges, speakerId);
  }

  function ensureRegistered(speakerId: string): void {
    if (!labels.has(speakerId)) {
      autoCounter += 1;
      labels.set(speakerId, `Speaker ${autoCounter}`);
    }
  }

  return {
    labelFor(speakerId) {
      if (speakerId === null) return UNKNOWN_SPEAKER_LABEL;
      const resolved = resolve(speakerId);
      const existing = labels.get(resolved);
      if (existing !== undefined) return existing;
      // First appearance: register with the next auto number.
      ensureRegistered(resolved);
      notify();
      return labels.get(resolved)!;
    },
    rename(speakerId, label) {
      const resolved = resolve(speakerId);
      ensureRegistered(resolved);
      labels.set(resolved, label);
      notify();
    },
    merge(fromId, intoId) {
      if (fromId === intoId) return;
      ensureRegistered(intoId);
      merges.push({ from: fromId, into: intoId });
      notify();
    },
    unmerge(fromId, intoId) {
      // Toast Undo (AIV-19): remove the MOST RECENT matching merge from the
      // overlay — the from-speaker's own label (incl. renames) reappears.
      for (let i = merges.length - 1; i >= 0; i--) {
        if (merges[i].from === fromId && merges[i].into === intoId) {
          merges.splice(i, 1);
          notify();
          return;
        }
      }
    },
    relabel(fromId, toId) {
      if (fromId === toId) return;
      // Vendor retired `fromId` in favor of `toId`: the pane identity (label,
      // incl. manual renames of fromId) carries over to toId.
      const fromLabel = labels.get(resolve(fromId));
      if (fromLabel !== undefined && !labels.has(toId)) {
        labels.set(toId, fromLabel);
      }
      merges.push({ from: fromId, into: toId });
      notify();
    },
    speakers() {
      // First-appearance order; merged-away ids resolve elsewhere so they are
      // excluded (their identity lives on in the merge target).
      const out: Array<{ speakerId: string; label: string }> = [];
      for (const [speakerId, label] of labels) {
        if (resolve(speakerId) === speakerId) out.push({ speakerId, label });
      }
      return out;
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    toJSON() {
      return {
        labels: Object.fromEntries(labels),
        merges: merges.map((m) => ({ ...m })),
      };
    },
  };
}
