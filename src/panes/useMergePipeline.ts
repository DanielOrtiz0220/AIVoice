/**
 * ONE merge pipeline for vendor + manual merges (AIV-19 Task 11).
 *
 * Both paths converge on `requestMerge(fromId, intoId, { manual })`:
 *   1. capture the CURRENT display labels (toast text uses labels at merge
 *      time, incl. any renames);
 *   2. ghost the source pane (`.pane.ghost` — fades/scales via CSS) for
 *      ~500 ms; `prefers-reduced-motion` → skip straight to 3;
 *   3. land `labels.merge(fromId, intoId)` in the overlay (the pane model
 *      collapses the source pane into the target) and show the toast —
 *      auto-dismiss ~5 s, Undo on MANUAL merges only.
 *
 * Undo = label-map revert (`labels.unmerge`): the merged-away pane
 * reappears with its own label; the transcript store is untouched
 * (merges never were deltas).
 *
 * Vendor merges route here via FixturePlayer's `applyMerge` option (and
 * later the AIV-23 session wiring); manual merges via the pane menu.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SpeakerLabelMap } from '../transcript/speakers';
import type { MergeToastData } from './MergeToast';

export const MERGE_GHOST_MS = 500;

export interface MergePipeline {
  /** Speaker ids whose panes are currently ghosting (collapse animation). */
  ghostingIds: ReadonlySet<string>;
  /** Active toasts, oldest first. */
  toasts: readonly MergeToastData[];
  requestMerge(fromId: string, intoId: string, opts: { manual: boolean }): void;
  undo(toast: MergeToastData): void;
  dismiss(toast: MergeToastData): void;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function useMergePipeline(labels: SpeakerLabelMap | null): MergePipeline {
  const [ghostingIds, setGhostingIds] = useState<ReadonlySet<string>>(new Set());
  const [toasts, setToasts] = useState<readonly MergeToastData[]>([]);
  const nextId = useRef(0);
  // Ghost timers, keyed by merge id. `pendingLands` keeps the land callback
  // for every merge still ghosting so timers can be RE-ARMED after React
  // StrictMode's simulated unmount (which runs the cleanup below and would
  // otherwise silently drop an in-flight merge — the ghost pane would stick
  // forever and `labels.merge()` would never land).
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const pendingLands = useRef(new Map<number, () => void>());

  const armGhostTimer = useCallback((id: number, land: () => void) => {
    pendingLands.current.set(id, land);
    const timer = setTimeout(() => {
      timers.current.delete(id);
      pendingLands.current.delete(id);
      land();
    }, MERGE_GHOST_MS);
    timers.current.set(id, timer);
  }, []);

  useEffect(() => {
    // Re-arm timers for merges still ghosting (StrictMode remount cleared
    // them in the cleanup below). No-op on a first real mount.
    for (const [id, land] of pendingLands.current) {
      if (!timers.current.has(id)) armGhostTimer(id, land);
    }
    return () => {
      for (const t of timers.current.values()) clearTimeout(t);
      timers.current.clear();
    };
  }, [armGhostTimer]);

  const requestMerge = useCallback(
    (fromId: string, intoId: string, opts: { manual: boolean }) => {
      if (!labels || fromId === intoId) return;
      // Labels are captured NOW — the toast reads current labels at merge time.
      const toast: MergeToastData = {
        id: nextId.current++,
        fromId,
        intoId,
        fromLabel: labels.labelFor(fromId),
        intoLabel: labels.labelFor(intoId),
        manual: opts.manual,
      };
      const land = () => {
        labels.merge(fromId, intoId);
        setGhostingIds((prev) => {
          if (!prev.has(fromId)) return prev;
          const next = new Set(prev);
          next.delete(fromId);
          return next;
        });
        setToasts((prev) => [...prev, toast]);
      };
      if (prefersReducedMotion()) {
        land(); // reduced motion → instant, no ghost phase
        return;
      }
      setGhostingIds((prev) => new Set(prev).add(fromId));
      armGhostTimer(toast.id, land);
    },
    [labels, armGhostTimer],
  );

  const dismiss = useCallback((toast: MergeToastData) => {
    setToasts((prev) => prev.filter((t) => t.id !== toast.id));
  }, []);

  const undo = useCallback(
    (toast: MergeToastData) => {
      labels?.unmerge(toast.fromId, toast.intoId);
      dismiss(toast);
    },
    [labels, dismiss],
  );

  return { ghostingIds, toasts, requestMerge, undo, dismiss };
}
