// @vitest-environment jsdom
/**
 * Rename / kebab-menu / merge-pipeline interaction tests (AIV-19 Task 11).
 *
 * A minimal harness mounts PanesArea over a REAL store + label map through
 * the real pane model + merge pipeline — the same wiring App.tsx uses for
 * `?source=fixture` — so interactions are tested against the shared label
 * map, not mocks.
 */
import { StrictMode, useEffect, useRef } from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act, within } from '@testing-library/react';
import PanesArea from './PanesArea';
import MergeToast from './MergeToast';
import { usePaneModel } from './usePaneModel';
import { useMergePipeline, MERGE_GHOST_MS } from './useMergePipeline';
import { createTranscriptStore, type TranscriptStore } from '../transcript/store';
import { createSpeakerLabelMap, type SpeakerLabelMap } from '../transcript/speakers';
import type { TranscriptWord } from '../vendor/types';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function finalTurn(
  store: TranscriptStore,
  turnId: string,
  speakerId: string,
  startMs: number,
  text: string,
) {
  const words: TranscriptWord[] = text.split(' ').map((t, i) => ({
    text: t,
    speakerId,
    attribution: 'FINALIZED' as const,
    startMs: startMs + i * 300,
    endMs: startMs + i * 300 + 260,
  }));
  store.append({ kind: 'turn-final', turnId, speakerId, attribution: 'FINALIZED', text, words });
}

function Harness({ store, labels }: { store: TranscriptStore; labels: SpeakerLabelMap }) {
  const model = usePaneModel({ store, labels });
  const merges = useMergePipeline(labels);
  return (
    <PanesArea
      panes={model.panes}
      countText={`${model.panes.length} discovered`}
      interactions={{
        onRename: (speakerId, label) => labels.rename(speakerId, label),
        onMergeInto: (fromId, intoId) => merges.requestMerge(fromId, intoId, { manual: true }),
      }}
      ghostingIds={merges.ghostingIds}
      toastSlot={
        merges.toasts.length > 0
          ? merges.toasts.map((t) => (
              <MergeToast key={t.id} toast={t} onUndo={merges.undo} onDismiss={merges.dismiss} />
            ))
          : undefined
      }
    />
  );
}

function setup(speakers = 3) {
  const store = createTranscriptStore();
  const labels = createSpeakerLabelMap();
  const ids = ['A', 'B', 'C', 'D'].slice(0, speakers);
  ids.forEach((id, i) => {
    finalTurn(store, `t-${id}`, id, i * 1000, `hello from ${id}`);
    labels.labelFor(id);
  });
  const utils = render(<Harness store={store} labels={labels} />);
  return { store, labels, ids, ...utils };
}

function paneByName(name: string): HTMLElement {
  // Match the pane's rename button, not e.g. a toast's <b>label</b>.
  const el = screen.getByRole('button', { name: `Rename ${name}` }).closest('.pane');
  if (!el) throw new Error(`pane ${name} not found`);
  return el as HTMLElement;
}

describe('inline rename', () => {
  it('click name → input; Enter saves to the SHARED label map', () => {
    const { labels } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Rename Speaker 1' }));
    const input = screen.getByLabelText('Rename speaker') as HTMLInputElement;
    expect(input.value).toBe('Speaker 1');
    fireEvent.change(input, { target: { value: 'Alex (Eng Lead)' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByLabelText('Rename speaker')).toBeNull();
    expect(screen.getByText('Alex (Eng Lead)')).toBeTruthy();
    expect(labels.labelFor('A')).toBe('Alex (Eng Lead)'); // shared map updated
  });

  it('Esc cancels without writing', () => {
    const { labels } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Rename Speaker 1' }));
    const input = screen.getByLabelText('Rename speaker');
    fireEvent.change(input, { target: { value: 'Nope' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(labels.labelFor('A')).toBe('Speaker 1');
    expect(screen.getByText('Speaker 1')).toBeTruthy();
  });

  it('blur saves; empty value reverts', () => {
    const { labels } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Rename Speaker 1' }));
    let input = screen.getByLabelText('Rename speaker');
    fireEvent.change(input, { target: { value: 'Priya' } });
    fireEvent.blur(input);
    expect(labels.labelFor('A')).toBe('Priya');

    fireEvent.click(screen.getByRole('button', { name: 'Rename Priya' }));
    input = screen.getByLabelText('Rename speaker');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(labels.labelFor('A')).toBe('Priya'); // empty reverts
  });

  it('rename persists across subsequent transcript events', () => {
    const { store, labels } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Rename Speaker 1' }));
    const input = screen.getByLabelText('Rename speaker');
    fireEvent.change(input, { target: { value: 'Alex' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    act(() => {
      finalTurn(store, 't-A2', 'A', 10_000, 'a later turn arrives');
    });
    expect(labels.labelFor('A')).toBe('Alex');
    const pane = paneByName('Alex');
    expect(within(pane).getByText(/a later turn arrives/)).toBeTruthy();
  });
});

describe('kebab menu', () => {
  it('opens a role=menu listing exactly the OTHER panes by current label, then rename', () => {
    setup(3);
    fireEvent.click(screen.getByRole('button', { name: 'Speaker 2 options' }));
    const menu = screen.getByRole('menu', { name: 'Speaker 2 options' });
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual(['Speaker 1', 'Speaker 3', 'Rename speaker']);
    expect(within(menu).getByText('Merge into…')).toBeTruthy();
    expect(within(menu).queryByText(/dismiss/i)).toBeNull(); // no "Dismiss pane"
  });

  it('menu lists current labels after a rename', () => {
    const { labels } = setup(3);
    act(() => labels.rename('A', 'Alex'));
    fireEvent.click(screen.getByRole('button', { name: 'Speaker 2 options' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem')[0].textContent).toBe('Alex');
  });

  it('is keyboard navigable: arrows cycle, Esc closes and restores kebab focus', () => {
    setup(3);
    const kebab = screen.getByRole('button', { name: 'Speaker 2 options' });
    fireEvent.click(kebab);
    const menu = screen.getByRole('menu');
    const items = within(menu).getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]); // focus moves into the menu
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(menu, { key: 'ArrowUp' }); // wraps to last
    expect(document.activeElement).toBe(items[items.length - 1]);
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(kebab); // focus restored
  });

  it('"Rename speaker" menu item starts the inline rename', () => {
    setup(3);
    fireEvent.click(screen.getByRole('button', { name: 'Speaker 2 options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename speaker' }));
    expect(screen.getByLabelText('Rename speaker')).toBeTruthy();
  });
});

describe('merge pipeline', () => {
  it('manual merge ghosts the source pane, collapses it and shows a toast with Undo', () => {
    vi.useFakeTimers();
    const { labels } = setup(3);
    act(() => labels.rename('A', 'Alex'));
    fireEvent.click(screen.getByRole('button', { name: 'Speaker 3 options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Alex' }));

    // Ghost phase: source pane gets .ghost, still present (aria-hidden).
    const source = document.querySelector('.pane[data-speaker-id="C"]') as HTMLElement;
    expect(source.classList.contains('ghost')).toBe(true);
    expect(source.getAttribute('aria-hidden')).toBe('true');

    act(() => vi.advanceTimersByTime(MERGE_GHOST_MS));

    // Collapse landed: pane gone (toast text still names it), lines at the target's tail.
    expect(screen.queryByRole('button', { name: 'Rename Speaker 3' })).toBeNull();
    const target = paneByName('Alex');
    const lines = within(target).getAllByText(/hello from/);
    expect(lines[lines.length - 1].textContent).toContain('hello from C');

    // Toast uses CURRENT labels (renamed target) and has Undo (manual merge).
    const toast = screen.getByTestId('merge-toast');
    expect(toast.getAttribute('role')).toBe('status');
    expect(toast.textContent).toContain('Speaker 3 merged into Alex');
    expect(within(toast).getByRole('button', { name: /undo/i })).toBeTruthy();
  });

  it('vendor merge (manual: false) shows the toast WITHOUT Undo', () => {
    vi.useFakeTimers();
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    finalTurn(store, 't-A', 'A', 0, 'hello from A');
    finalTurn(store, 't-B', 'B', 1000, 'hello from B');
    labels.labelFor('A');
    labels.labelFor('B');

    function VendorHarness() {
      const model = usePaneModel({ store, labels });
      const merges = useMergePipeline(labels);
      return (
        <div>
          <button onClick={() => merges.requestMerge('B', 'A', { manual: false })}>
            vendor-merge
          </button>
          <PanesArea
            panes={model.panes}
            countText=""
            ghostingIds={merges.ghostingIds}
            toastSlot={
              merges.toasts.length > 0
                ? merges.toasts.map((t) => (
                    <MergeToast key={t.id} toast={t} onUndo={merges.undo} onDismiss={merges.dismiss} />
                  ))
                : undefined
            }
          />
        </div>
      );
    }
    render(<VendorHarness />);
    fireEvent.click(screen.getByText('vendor-merge'));
    act(() => vi.advanceTimersByTime(MERGE_GHOST_MS));
    const toast = screen.getByTestId('merge-toast');
    expect(toast.textContent).toContain('Speaker 2 merged into Speaker 1');
    expect(within(toast).queryByRole('button', { name: /undo/i })).toBeNull();
  });

  it('Undo reverts the label-map merge: the pane reappears with its own label', () => {
    vi.useFakeTimers();
    const { labels } = setup(2);
    fireEvent.click(screen.getByRole('button', { name: 'Speaker 2 options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Speaker 1' }));
    act(() => vi.advanceTimersByTime(MERGE_GHOST_MS));
    expect(screen.queryByRole('button', { name: 'Rename Speaker 2' })).toBeNull();
    expect(labels.speakers().map((s) => s.speakerId)).toEqual(['A']);

    fireEvent.click(screen.getByRole('button', { name: /undo/i }));
    expect(screen.getByRole('button', { name: 'Rename Speaker 2' })).toBeTruthy(); // pane back
    expect(labels.speakers().map((s) => s.speakerId)).toEqual(['A', 'B']);
    expect(screen.queryByTestId('merge-toast')).toBeNull(); // toast dismissed
  });

  it('toast auto-dismisses after ~5 s', () => {
    vi.useFakeTimers();
    setup(2);
    fireEvent.click(screen.getByRole('button', { name: 'Speaker 2 options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Speaker 1' }));
    act(() => vi.advanceTimersByTime(MERGE_GHOST_MS));
    expect(screen.getByTestId('merge-toast')).toBeTruthy();
    act(() => vi.advanceTimersByTime(5_000));
    expect(screen.queryByTestId('merge-toast')).toBeNull();
  });

  it('prefers-reduced-motion lands the merge instantly (no ghost phase)', () => {
    vi.useFakeTimers();
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
    try {
      setup(2);
      fireEvent.click(screen.getByRole('button', { name: 'Speaker 2 options' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Speaker 1' }));
      // NO timer advance: collapse + toast are immediate.
      expect(screen.queryByRole('button', { name: 'Rename Speaker 2' })).toBeNull();
      expect(screen.getByTestId('merge-toast')).toBeTruthy();
    } finally {
      window.matchMedia = original;
    }
  });

  it('a merge requested during the first mount effect still lands under StrictMode', () => {
    // Regression: StrictMode's simulated unmount ran the pipeline's timer
    // cleanup and dropped the in-flight ghost timer — the source pane stuck
    // mid-ghost forever and labels.merge() never fired (?source=fixture with
    // ?instant=1 requests the vendor merge synchronously in the mount effect,
    // before StrictMode's remount re-runs effects).
    vi.useFakeTimers();
    const store = createTranscriptStore();
    const labels = createSpeakerLabelMap();
    finalTurn(store, 't-A', 'A', 0, 'hello from A');
    finalTurn(store, 't-B', 'B', 1000, 'hello from B');
    labels.labelFor('A');
    labels.labelFor('B');

    function MountMergeHarness() {
      const model = usePaneModel({ store, labels });
      const merges = useMergePipeline(labels);
      const requested = useRef(false);
      useEffect(() => {
        // Ref guard mirrors useFixtureSession's playerRef: the merge is
        // requested ONCE, on the first of StrictMode's double effect runs.
        if (!requested.current) {
          requested.current = true;
          merges.requestMerge('B', 'A', { manual: false });
        }
      });
      return (
        <PanesArea
          panes={model.panes}
          countText=""
          ghostingIds={merges.ghostingIds}
          toastSlot={
            merges.toasts.length > 0
              ? merges.toasts.map((t) => (
                  <MergeToast key={t.id} toast={t} onUndo={merges.undo} onDismiss={merges.dismiss} />
                ))
              : undefined
          }
        />
      );
    }
    render(
      <StrictMode>
        <MountMergeHarness />
      </StrictMode>,
    );

    act(() => vi.advanceTimersByTime(MERGE_GHOST_MS));
    // Merge landed: source pane collapsed, overlay updated, toast shown.
    expect(screen.queryByRole('button', { name: 'Rename Speaker 2' })).toBeNull();
    expect(document.querySelector('.pane.ghost')).toBeNull();
    expect(labels.speakers().map((s) => s.speakerId)).toEqual(['A']);
    expect(screen.getByTestId('merge-toast').textContent).toContain(
      'Speaker 2 merged into Speaker 1',
    );
  });
});
