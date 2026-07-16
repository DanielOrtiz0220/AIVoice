// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import PanesArea from './PanesArea';
import SpeakerPane, { speakerAccentVar, type SpeakerPaneData } from './SpeakerPane';
import TranscriptLine from './TranscriptLine';

afterEach(cleanup);

const pane1: SpeakerPaneData = {
  speakerId: 'A',
  name: 'Speaker 1',
  accentIndex: 1,
  languages: 'EN · DE',
  lines: [
    {
      id: 'l1',
      timestamp: '12:31',
      segments: [{ text: "Okay, let's align on the rollout plan." }],
    },
    {
      id: 'l2',
      timestamp: '12:33',
      segments: [
        { text: 'I think we should ship the token server first — ' },
        { text: 'das ist wirklich der kritische Teil', langTag: 'DE' },
        { text: ', everything else depends on it.' },
      ],
    },
    {
      id: 'l3',
      segments: [{ text: 'So my proposal is: freeze the schema this week' }],
      interim: true,
    },
  ],
};

describe('TranscriptLine', () => {
  it('renders timestamp, code-switch chip and interim caret', () => {
    const { container } = render(
      <TranscriptLine
        line={{
          id: 'x',
          timestamp: '12:34',
          segments: [
            { text: 'Perfecto, yo puedo tomar el spike, pero', langTag: 'ES→EN' },
            { text: ' the timeline is tight' },
          ],
          interim: true,
        }}
      />,
    );
    expect(container.querySelector('.ts')?.textContent).toBe('12:34');
    expect(container.querySelector('.cs-tag')?.textContent).toBe('ES→EN');
    expect(container.querySelector('.line')?.classList.contains('interim')).toBe(true);
    expect(container.querySelector('.caret')).not.toBeNull();
  });

  it('omits timestamp and caret when absent', () => {
    const { container } = render(
      <TranscriptLine line={{ id: 'y', segments: [{ text: 'plain' }] }} />,
    );
    expect(container.querySelector('.ts')).toBeNull();
    expect(container.querySelector('.caret')).toBeNull();
  });
});

describe('SpeakerPane', () => {
  it('renders header (swatch, name, rename hint, language meta, kebab) and body lines', () => {
    const { container } = render(<SpeakerPane pane={pane1} />);
    expect(screen.getByText('Speaker 1')).toBeTruthy();
    expect(screen.getByText('click to rename')).toBeTruthy();
    expect(screen.getByText('EN · DE')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Speaker 1 options' })).toBeTruthy();
    expect(container.querySelector('.spk-swatch')).not.toBeNull();
    expect(container.querySelectorAll('.pane-body .line')).toHaveLength(3);
  });

  it('renders the capture-source badge (AIV-25 two-stream) only when source is set', () => {
    const { container } = render(
      <SpeakerPane pane={{ ...pane1, speakerId: 'tab:speaker_A', source: 'tab' }} />,
    );
    const badge = container.querySelector('.src-badge');
    expect(badge).not.toBeNull();
    expect(badge!.textContent).toBe('Tab');
    expect(badge!.className).toContain('tab');
    cleanup();

    const mic = render(
      <SpeakerPane pane={{ ...pane1, speakerId: 'mic:speaker_A', source: 'mic' }} />,
    );
    expect(mic.container.querySelector('.src-badge')!.textContent).toBe('Mic');
    cleanup();

    // Single-stream panes (no source) carry no badge.
    const plain = render(<SpeakerPane pane={pane1} />);
    expect(plain.container.querySelector('.src-badge')).toBeNull();
  });

  it('wraps accent slots after 4 speakers', () => {
    expect(speakerAccentVar(1)).toBe('var(--spk-1)');
    expect(speakerAccentVar(4)).toBe('var(--spk-4)');
    expect(speakerAccentVar(5)).toBe('var(--spk-1)');
    expect(speakerAccentVar(6)).toBe('var(--spk-2)');
  });
});

describe('PanesArea', () => {
  it('renders the SPEAKERS header with the live count and the pane grid', () => {
    const { container } = render(
      <PanesArea panes={[pane1]} countText="1 discovered · live" />,
    );
    expect(screen.getByText('Speakers')).toBeTruthy();
    expect(screen.getByText('1 discovered · live')).toBeTruthy();
    expect(screen.getByTestId('speaker-panes-grid')).toBeTruthy();
    expect(container.querySelectorAll('.pane')).toHaveLength(1);
  });

  it('shows the idle empty state when no panes and no session', () => {
    render(<PanesArea panes={[]} countText="no session" emptyState="idle" />);
    expect(screen.getByTestId('empty-state-idle')).toBeTruthy();
    expect(screen.getByText('Ready to transcribe')).toBeTruthy();
  });

  it('shows the listening empty state while recording with no speakers yet', () => {
    render(<PanesArea panes={[]} countText="listening…" emptyState="listening" />);
    expect(screen.getByTestId('empty-state-listening')).toBeTruthy();
    expect(screen.getByText('Listening for speakers…')).toBeTruthy();
  });

  it('renders the tail slot under the grid and portals the toast slot to body', () => {
    render(
      <PanesArea
        panes={[pane1]}
        countText="1 discovered · live"
        tailSlot={<div className="tail" data-testid="tail" />}
        toastSlot={<div data-testid="toast">merged</div>}
      />,
    );
    expect(screen.getByTestId('tail')).toBeTruthy();
    const toast = screen.getByTestId('toast');
    // Portaled into the fixed bottom-center wrap on <body>.
    expect(toast.closest('.toast-wrap')?.parentElement).toBe(document.body);
  });
});
