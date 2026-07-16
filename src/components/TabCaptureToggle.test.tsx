// @vitest-environment jsdom
/**
 * "Capture remote call" toggle (AIV-25 two-stream, Task 24):
 *  - visible pre-start, flips session.captureTab;
 *  - disabled while connecting/recording/stopping (never mid-session);
 *  - re-enabled after Stop.
 * Rendered over the real SessionProvider in replay mode (no mic/network).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react';
import { SessionProvider, useSession } from '../session/SessionProvider';
import TabCaptureToggle from './TabCaptureToggle';

let session: ReturnType<typeof useSession>;
function Probe() {
  session = useSession();
  return <span data-testid="capture-tab">{String(session.captureTab)}</span>;
}

function renderToggle() {
  window.history.replaceState(null, '', '/?source=replay&instant=1');
  return render(
    <SessionProvider>
      <TabCaptureToggle />
      <Probe />
    </SessionProvider>,
  );
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('TabCaptureToggle', () => {
  it('is enabled pre-start and flips session.captureTab', () => {
    renderToggle();
    const box = screen.getByRole('checkbox', { name: /capture remote call/i });
    expect((box as HTMLInputElement).disabled).toBe(false);
    expect(screen.getByTestId('capture-tab').textContent).toBe('false');

    fireEvent.click(box);
    expect(screen.getByTestId('capture-tab').textContent).toBe('true');
    fireEvent.click(box);
    expect(screen.getByTestId('capture-tab').textContent).toBe('false');
  });

  it('labels the feature Chrome-only', () => {
    renderToggle();
    expect(screen.getByText('Capture remote call')).toBeTruthy();
    expect(screen.getByText('Chrome')).toBeTruthy();
  });

  it('is disabled while recording and re-enabled after Stop', async () => {
    renderToggle();
    const box = screen.getByRole('checkbox', { name: /capture remote call/i }) as HTMLInputElement;

    await act(() => session.start());
    expect(session.phase).toBe('recording');
    expect(box.disabled).toBe(true);
    // (Real browsers ignore clicks on disabled inputs; jsdom's fireEvent
    // bypasses that, so the disabled attribute is the assertion here.)

    await act(() => session.stop());
    expect(session.phase).toBe('stopped');
    expect(box.disabled).toBe(false);
    fireEvent.click(box);
    expect(screen.getByTestId('capture-tab').textContent).toBe('true');
  });
});
