/**
 * Merge toast (AIV-19 Task 11) — matches `.toast` in main-merge-*.html:
 * merge icon + "<b>Speaker 3</b> merged into <b>Speaker 1</b>" using the
 * CURRENT labels at merge time, auto-dismiss ~5 s, Undo button on MANUAL
 * merges only (vendor merges show the toast without Undo).
 *
 * role="status" lives on the toast itself (the portal wrap in PanesArea is
 * also a polite live region, so screen readers announce the merge).
 */
import { useEffect } from 'react';

export const TOAST_AUTO_DISMISS_MS = 5_000;

export interface MergeToastData {
  /** Unique per merge event (restarts the dismiss timer via React key). */
  id: number;
  /** Vendor speaker id merged away (Undo needs the exact overlay entry). */
  fromId: string;
  /** Vendor speaker id merged into. */
  intoId: string;
  /** Display label of the merged-away speaker AT merge time. */
  fromLabel: string;
  /** Display label of the merge target AT merge time. */
  intoLabel: string;
  /** Manual merges (pane menu) get Undo; vendor merges do not. */
  manual: boolean;
}

export interface MergeToastProps {
  toast: MergeToastData;
  onUndo: (toast: MergeToastData) => void;
  onDismiss: (toast: MergeToastData) => void;
  /** Auto-dismiss delay override (tests). Default 5000 ms. */
  dismissAfterMs?: number;
}

export default function MergeToast({
  toast,
  onUndo,
  onDismiss,
  dismissAfterMs = TOAST_AUTO_DISMISS_MS,
}: MergeToastProps) {
  useEffect(() => {
    const timer = setTimeout(() => onDismiss(toast), dismissAfterMs);
    return () => clearTimeout(timer);
  }, [toast, onDismiss, dismissAfterMs]);

  return (
    <div className="toast" role="status" data-testid="merge-toast">
      <span className="mi" aria-hidden="true">
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M8 7l4-4 4 4M8 17l4 4 4-4M12 3v18" />
        </svg>
      </span>
      <span>
        <b>{toast.fromLabel}</b> merged into <b>{toast.intoLabel}</b>
      </span>
      {toast.manual && (
        <button
          className="undo"
          type="button"
          aria-label={`Undo merging ${toast.fromLabel} into ${toast.intoLabel}`}
          onClick={() => onUndo(toast)}
        >
          Undo
        </button>
      )}
    </div>
  );
}
