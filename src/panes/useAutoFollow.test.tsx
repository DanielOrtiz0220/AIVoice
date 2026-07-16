// @vitest-environment jsdom
/**
 * TailStrip + auto-follow tests (AIV-19 Task 10b).
 *
 * jsdom has no layout, so scrollHeight/clientHeight/scrollTop are stubbed on
 * the pane body to simulate an overflowing scroller.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import TailStrip from './TailStrip';
import SpeakerPane, { type SpeakerPaneData } from './SpeakerPane';
import type { TailWord } from './usePaneModel';

afterEach(cleanup);

/** Make `el` behave like a 100px-tall scroller with `scrollHeight` content. */
function stubScroller(el: HTMLElement, scrollHeight: number) {
  let scrollTop = 0;
  Object.defineProperty(el, 'clientHeight', { value: 100, configurable: true });
  Object.defineProperty(el, 'scrollHeight', {
    get: () => scrollHeight,
    set: (v: number) => {
      scrollHeight = v;
    },
    configurable: true,
  });
  Object.defineProperty(el, 'scrollTop', {
    get: () => scrollTop,
    set: (v: number) => {
      scrollTop = Math.max(0, Math.min(v, scrollHeight - 100));
    },
    configurable: true,
  });
}

const words: TailWord[] = [
  { id: 'w1', text: '…and' },
  { id: 'w2', text: 'the' },
  { id: 'w3', text: 'socket' },
  { id: 'w4', text: 'billing', fresh: true },
];

describe('TailStrip', () => {
  it('renders PENDING words in order with the attributing label', () => {
    render(<TailStrip words={words} />);
    const strip = screen.getByTestId('tail-strip');
    expect(strip.getAttribute('aria-label')).toBe('Words awaiting speaker attribution');
    expect(strip.textContent).toContain('attributing');
    const rendered = [...strip.querySelectorAll('.pending .w')].map((w) => w.textContent?.trim());
    expect(rendered).toEqual(['…and', 'the', 'socket', 'billing']);
  });

  it('marks the freshest material with .fresh', () => {
    render(<TailStrip words={words} />);
    const fresh = screen.getByTestId('tail-strip').querySelectorAll('.w.fresh');
    expect([...fresh].map((w) => w.textContent?.trim())).toEqual(['billing']);
  });

  it('renders nothing when there are no pending words', () => {
    const { container } = render(<TailStrip words={[]} />);
    expect(container.firstChild).toBeNull();
  });
});

function makePane(lineCount: number): SpeakerPaneData {
  return {
    speakerId: 'A',
    name: 'Speaker 1',
    accentIndex: 1,
    lines: Array.from({ length: lineCount }, (_, i) => ({
      id: `l${i}`,
      timestamp: '0:0' + i,
      segments: [{ text: `line ${i}` }],
    })),
  };
}

describe('SpeakerPane auto-follow', () => {
  it('starts following: chip visible and pinned to the bottom', () => {
    const { container } = render(<SpeakerPane pane={makePane(3)} />);
    const body = container.querySelector('.pane-body') as HTMLElement;
    stubScroller(body, 500);
    expect(screen.getByText('↓ following')).toBeTruthy();
  });

  it('disengages on scroll-up and re-engages on scroll back to bottom', () => {
    const { container } = render(<SpeakerPane pane={makePane(3)} />);
    const body = container.querySelector('.pane-body') as HTMLElement;
    stubScroller(body, 500);

    // User scrolls up → chip disappears.
    act(() => {
      body.scrollTop = 100; // far from bottom (max is 400)
      fireEvent.scroll(body);
    });
    expect(screen.queryByText('↓ following')).toBeNull();

    // User scrolls back to the bottom → chip returns.
    act(() => {
      body.scrollTop = 400;
      fireEvent.scroll(body);
    });
    expect(screen.getByText('↓ following')).toBeTruthy();
  });

  it('pins to the bottom on new content while following', () => {
    const { container, rerender } = render(<SpeakerPane pane={makePane(3)} />);
    const body = container.querySelector('.pane-body') as HTMLElement;
    stubScroller(body, 500);

    rerender(<SpeakerPane pane={makePane(4)} />);
    expect(body.scrollTop).toBe(400); // scrollHeight - clientHeight
  });

  it('does NOT auto-scroll new content after the user scrolled up', () => {
    const { container, rerender } = render(<SpeakerPane pane={makePane(3)} />);
    const body = container.querySelector('.pane-body') as HTMLElement;
    stubScroller(body, 500);

    act(() => {
      body.scrollTop = 50;
      fireEvent.scroll(body);
    });
    expect(screen.queryByText('↓ following')).toBeNull();

    rerender(<SpeakerPane pane={makePane(4)} />);
    expect(body.scrollTop).toBe(50); // stays where the user left it
  });

  it('programmatic pinning does not read as a user gesture (chip stays)', () => {
    const { container, rerender } = render(<SpeakerPane pane={makePane(3)} />);
    const body = container.querySelector('.pane-body') as HTMLElement;
    stubScroller(body, 500);

    rerender(<SpeakerPane pane={makePane(4)} />);
    // The browser fires a scroll event for the programmatic scroll.
    act(() => {
      fireEvent.scroll(body);
    });
    expect(screen.getByText('↓ following')).toBeTruthy();
  });
});
