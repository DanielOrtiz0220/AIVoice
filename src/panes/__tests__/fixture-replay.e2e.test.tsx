// @vitest-environment jsdom
/**
 * AIV-19 full-fixture E2E (Task 11) — renders the REAL <App /> with
 * `?source=fixture` and replays the committed demo conversation end to end,
 * asserting the end-state DOM against every AIV-19 acceptance checkbox:
 *
 *  [1] pane only on first FINALIZED word, never on PENDING alone
 *  [2] PENDING words greyed/italic in the shared tail strip beneath the
 *      panes, moving into the correct pane once finalized
 *  [3] scripted merge animates two panes collapsing into one + non-blocking
 *      toast with correct labels
 *  [4] click pane header → rename persists in the UI
 *  [5] per-pane "merge into…" menu lists all other open panes and merges
 *  [6] responsive grid, newest speaker's pane appended last
 *  [7] each pane scrolls independently and auto-follows its newest text
 *  [8] fixture replay exercises everything without live mic / AssemblyAI
 *
 * No live microphone, socket or API is touched: jsdom + the committed
 * fixture drive the entire run (checkbox [8] is this file passing).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act, fireEvent, within } from '@testing-library/react';
import App from '../../App';
import { demoConversation, DEMO_SPEAKERS } from '../../fixtures/demo-conversation';
import { MERGE_GHOST_MS } from '../useMergePipeline';

const { A, B2, C } = DEMO_SPEAKERS;

/** Total scripted duration — advancing past this drains the timed replay. */
const SCRIPT_MS = demoConversation[demoConversation.length - 1].atMs + 100;

function setSearch(search: string) {
  window.history.replaceState(null, '', `/${search}`);
}

function paneEl(speakerId: string): HTMLElement | null {
  return document.querySelector(`.pane[data-speaker-id="${speakerId}"]`);
}

function paneLineTexts(speakerId: string): string[] {
  const pane = paneEl(speakerId);
  if (!pane) return [];
  return [...pane.querySelectorAll('.pane-body .line')].map((l) => l.textContent ?? '');
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  setSearch('');
});

/** Render the app and advance the timed fixture replay to its end state. */
function renderReplayToEnd() {
  setSearch('?source=fixture');
  const utils = render(<App />);
  act(() => {
    vi.advanceTimersByTime(SCRIPT_MS);
    vi.advanceTimersByTime(MERGE_GHOST_MS); // land the vendor merge collapse
  });
  act(() => {
    vi.advanceTimersByTime(5_000); // let the vendor merge toast auto-dismiss
  });
  return utils;
}

describe('AIV-19 fixture replay E2E', () => {
  it('[1][2] panes appear only on FINALIZED words; PENDING lives in the tail strip until resolution', () => {
    setSearch('?source=fixture');
    render(<App />);

    // t4 has arrived PENDING (5.4 s) but its speaker-correction (6.4 s) has not.
    act(() => vi.advanceTimersByTime(5_600));
    expect(paneEl(A)).not.toBeNull();
    expect(paneEl('aai-B')).not.toBeNull();
    expect(paneEl(C)).toBeNull(); // no pane from PENDING alone
    let tail = screen.getByTestId('tail-strip');
    expect(tail.textContent).toContain('Perfecto,');
    // The tail strip renders beneath the panes grid, outside every pane.
    expect(tail.closest('.pane')).toBeNull();
    expect(tail.parentElement?.querySelector('.panes')).not.toBeNull();

    // The correction lands → words move strip → C's brand-new pane.
    act(() => vi.advanceTimersByTime(1_000));
    expect(paneEl(C)).not.toBeNull();
    expect(paneLineTexts(C).join(' ')).toContain('Perfecto');
    expect(screen.queryByTestId('tail-strip')?.textContent ?? '').not.toContain('Perfecto');
  });

  it('[1] the ghost speaker (PENDING-only) never gets a pane through the whole script', () => {
    renderReplayToEnd();
    expect(paneEl(DEMO_SPEAKERS.GHOST)).toBeNull();
    const tail = screen.getByTestId('tail-strip');
    expect(tail.textContent).toContain('socket duration billing');
  });

  it('[3] the scripted vendor merge collapses E into A and shows the toast (no Undo)', () => {
    setSearch('?source=fixture');
    render(<App />);

    // Just after E's turn (7.0 s), before the merge (8.0 s): 4 panes.
    act(() => vi.advanceTimersByTime(7_400));
    expect(paneEl(DEMO_SPEAKERS.E)).not.toBeNull();

    // Merge event fires → ghost phase (pane collapsing) …
    act(() => vi.advanceTimersByTime(700));
    expect(paneEl(DEMO_SPEAKERS.E)?.classList.contains('ghost')).toBe(true);

    // … then the collapse lands: pane gone, lines at A's tail, toast up.
    act(() => vi.advanceTimersByTime(MERGE_GHOST_MS));
    expect(paneEl(DEMO_SPEAKERS.E)).toBeNull();
    const linesA = paneLineTexts(A);
    expect(linesA[linesA.length - 1]).toContain("Je suis d'accord");
    const toast = screen.getByTestId('merge-toast');
    expect(toast.getAttribute('role')).toBe('status');
    expect(toast.textContent).toContain('Speaker 4 merged into Speaker 1');
    // Vendor merge → NO Undo.
    expect(within(toast).queryByRole('button', { name: /undo/i })).toBeNull();
  });

  it('[4] clicking the pane header renames the speaker and the name persists', () => {
    renderReplayToEnd();
    fireEvent.click(screen.getByRole('button', { name: 'Rename Speaker 3' }));
    const input = screen.getByLabelText('Rename speaker');
    fireEvent.change(input, { target: { value: 'Carlos' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('button', { name: 'Rename Carlos' })).toBeTruthy();
    // The pane still holds C's transcript under the new name.
    expect(paneLineTexts(C).join(' ')).toContain('descope the second pass');
  });

  it('[5] the per-pane menu lists all other open panes (current labels) and performs a manual merge with Undo', () => {
    renderReplayToEnd();

    // End state: 3 panes (A, B2, C). Open C's menu.
    fireEvent.click(screen.getByRole('button', { name: 'Speaker 3 options' }));
    const menu = screen.getByRole('menu', { name: 'Speaker 3 options' });
    const items = within(menu).getAllByRole('menuitem').map((i) => i.textContent);
    expect(items).toEqual(['Speaker 1', 'Speaker 2', 'Rename speaker']);
    expect(within(menu).queryByText(/dismiss/i)).toBeNull();

    // Manual merge C → Speaker 1: collapse + toast WITH Undo.
    fireEvent.click(within(menu).getAllByRole('menuitem')[0]);
    act(() => vi.advanceTimersByTime(MERGE_GHOST_MS));
    expect(paneEl(C)).toBeNull();
    const linesA = paneLineTexts(A);
    expect(linesA.join(' ')).toContain('descope the second pass');
    const toast = screen.getByTestId('merge-toast');
    expect(toast.textContent).toContain('Speaker 3 merged into Speaker 1');

    // Undo restores the pane (label-map revert; store untouched).
    fireEvent.click(within(toast).getByRole('button', { name: /undo/i }));
    expect(paneEl(C)).not.toBeNull();
    expect(paneLineTexts(C).join(' ')).toContain('descope the second pass');
  });

  it('[6] panes render in the responsive grid with the newest speaker appended last', () => {
    renderReplayToEnd();
    const grid = screen.getByTestId('speaker-panes-grid');
    expect(grid.classList.contains('panes')).toBe(true); // repeat(auto-fill, minmax(280px,1fr)) in app.css
    const ids = [...grid.querySelectorAll('.pane')].map((p) => p.getAttribute('data-speaker-id'));
    // First-FINALIZED order: A, then B (surviving id B2 after the relabel), then C.
    expect(ids).toEqual([A, B2, C]);
  });

  it('[7] each pane body is an independent scroller with the auto-follow chip', () => {
    renderReplayToEnd();
    const panes = [...document.querySelectorAll('.pane')];
    expect(panes.length).toBe(3);
    for (const pane of panes) {
      expect(pane.querySelector('.pane-body')).not.toBeNull(); // own scroll container
      expect(pane.querySelector('.auto-follow')?.textContent).toBe('↓ following');
    }
  });

  it('[2][8] end-state DOM: labels, counts, code-switch chips, interim caret — all from the fixture, no live services', () => {
    renderReplayToEnd();

    // Header count reflects the 3 surviving panes.
    expect(screen.getByText(/3 discovered/)).toBeTruthy();

    // Speaker labels in first-appearance order.
    const names = [...document.querySelectorAll('.pane .spk-name')].map((n) => n.textContent);
    expect(names).toEqual(['Speaker 1', 'Speaker 2', 'Speaker 3']);

    // Language meta from per-word tags (A spoke DE + merged-in FR).
    const metas = [...document.querySelectorAll('.pane .spk-meta')].map((m) => m.textContent);
    expect(metas[0]).toContain('DE');
    expect(metas[0]).toContain('FR');
    expect(metas[2]).toBe('ES · EN');

    // Code-switch chips render inside pane lines.
    const chips = [...document.querySelectorAll('.pane .cs-tag')].map((c) => c.textContent);
    expect(chips).toContain('DE');
    expect(chips).toContain('ES');
    expect(chips).toContain('FR');

    // A's trailing interim partial renders greyed with the caret.
    const interim = paneEl(A)?.querySelector('.line.interim');
    expect(interim?.textContent).toContain('So my proposal is: freeze the schema this week');
    expect(interim?.querySelector('.caret')).not.toBeNull();

    // Tail strip still holds the ghost speaker's PENDING words, outside the grid.
    const tail = screen.getByTestId('tail-strip');
    expect(tail.querySelector('.pending')).not.toBeNull();

    // No live services were involved: jsdom has no mic; nothing fetched.
    expect(typeof navigator.mediaDevices).toBe('undefined');
  });
});
