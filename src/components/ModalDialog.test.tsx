// @vitest-environment jsdom
/**
 * ModalDialog / useDialogFocus focus management (review fix):
 *  - initial focus lands on the first actionable control (dialog itself as
 *    the fallback when there are none);
 *  - Tab / Shift+Tab cycle within the dialog (focus is trapped);
 *  - Escape calls onClose when provided, and is a no-op when omitted
 *    (e.g. the ResumePrompt, where dismissal must be an explicit choice);
 *  - on unmount, focus is restored to the element that opened the dialog.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { useState } from 'react';
import ModalDialog from './ModalDialog';

afterEach(cleanup);

function TwoButtonDialog({ onClose }: { onClose?: () => void }) {
  return (
    <ModalDialog labelledBy="t" testId="dlg" onClose={onClose}>
      <h2 id="t">Confirm?</h2>
      <button type="button">Cancel</button>
      <button type="button">Confirm</button>
    </ModalDialog>
  );
}

describe('ModalDialog focus management', () => {
  it('focuses the first actionable control on mount', () => {
    render(<TwoButtonDialog />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  });

  it('falls back to focusing the dialog itself when there are no controls', () => {
    render(
      <ModalDialog labelledBy="t" testId="dlg">
        <h2 id="t">Nothing to do</h2>
      </ModalDialog>,
    );
    expect(document.activeElement).toBe(screen.getByTestId('dlg'));
  });

  it('traps Tab: wraps last → first and Shift+Tab first → last', () => {
    render(<TwoButtonDialog />);
    const dialog = screen.getByTestId('dlg');
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const confirm = screen.getByRole('button', { name: 'Confirm' });

    // Tab from the last control wraps to the first.
    confirm.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(cancel);

    // Shift+Tab from the first control wraps to the last.
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(confirm);
  });

  it('pulls focus back inside when it has escaped the dialog', () => {
    render(<TwoButtonDialog />);
    const dialog = screen.getByTestId('dlg');
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    (document.body as HTMLElement).focus?.();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(cancel);
  });

  it('Escape calls onClose when provided', () => {
    const onClose = vi.fn();
    render(<TwoButtonDialog onClose={onClose} />);
    fireEvent.keyDown(screen.getByTestId('dlg'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('Escape is a no-op when onClose is omitted (ResumePrompt behavior)', () => {
    render(<TwoButtonDialog />);
    fireEvent.keyDown(screen.getByTestId('dlg'), { key: 'Escape' });
    expect(screen.getByTestId('dlg')).toBeTruthy(); // still mounted, nothing thrown
  });

  it('restores focus to the opener when the dialog closes', () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open dialog
          </button>
          {open && <TwoButtonDialog onClose={() => setOpen(false)} />}
        </>
      );
    }
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Open dialog' });
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.keyDown(screen.getByTestId('dlg'), { key: 'Escape' });
    expect(screen.queryByTestId('dlg')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
