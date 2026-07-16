/**
 * Shared modal shell + focus management (review fix, AIV-24/25 dialogs).
 *
 * All app modals (resume prompt, import/library confirm-overwrite, library
 * panel, delete confirm) render through this component so focus behavior is
 * consistent:
 *
 *  - initial focus lands on the FIRST actionable control (for confirm
 *    dialogs that is the safe Cancel/Discard button);
 *  - Tab / Shift+Tab cycle within the dialog (focus is trapped);
 *  - Escape invokes `onClose` when provided — confirm dialogs pass their
 *    Cancel action; the ResumePrompt passes none (there is no safe implicit
 *    close: dismissing must be an explicit Resume/Discard choice);
 *  - on unmount, focus is restored to the element that opened the dialog.
 */
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), ' +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Focus-trap hook behind ModalDialog (exported for non-standard dialogs).
 * Attach the returned ref to the dialog container (give it tabIndex={-1} as
 * the focus fallback for dialogs with no actionable controls).
 */
export function useDialogFocus(onClose?: () => void): RefObject<HTMLDivElement> {
  // null! + non-nullable RefObject keeps this assignable to the `ref` prop
  // under the repo's pre-React-19 typings (LegacyRef<HTMLDivElement>).
  const ref = useRef<HTMLDivElement>(null!);
  // Latest-callback ref: the keydown listener is bound once per mount.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusables = () => [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];

    // Initial focus: first actionable control, else the dialog itself.
    (focusables()[0] ?? dialog).focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (onCloseRef.current) {
          e.stopPropagation();
          onCloseRef.current();
        }
        return;
      }
      if (e.key !== 'Tab') return;
      const els = focusables();
      if (els.length === 0) {
        e.preventDefault(); // nowhere to go — keep focus on the dialog
        return;
      }
      const first = els[0];
      const last = els[els.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };
    dialog.addEventListener('keydown', onKeyDown);
    return () => {
      dialog.removeEventListener('keydown', onKeyDown);
      opener?.focus(); // restore focus to the opener on close
    };
  }, []);

  return ref;
}

export interface ModalDialogProps {
  /** id of the element labelling the dialog (aria-labelledby). */
  labelledBy: string;
  testId?: string;
  /** 'alertdialog' (default) for prompts/confirms; 'dialog' for panels. */
  role?: 'dialog' | 'alertdialog';
  /** Extra class(es) after the base `dialog` class. */
  className?: string;
  /** Escape handler (confirm dialogs: the Cancel action). Omit = no Escape. */
  onClose?: () => void;
  children: ReactNode;
}

export default function ModalDialog({
  labelledBy,
  testId,
  role = 'alertdialog',
  className,
  onClose,
  children,
}: ModalDialogProps) {
  const ref = useDialogFocus(onClose);
  return (
    <div className="dialog-overlay">
      <div
        ref={ref}
        tabIndex={-1}
        className={className ? `dialog ${className}` : 'dialog'}
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy}
        data-testid={testId}
      >
        {children}
      </div>
    </div>
  );
}
