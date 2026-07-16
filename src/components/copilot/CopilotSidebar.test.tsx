import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import type { ClaudeRequest } from '../../api/client';
import { createFixtureSource } from '../../copilot/fixtureSource';
import type { CopilotMessage, TranscriptEntry } from '../../copilot/types';
import CopilotSidebar from './CopilotSidebar';
import { shortModel } from './Message';

const entries: TranscriptEntry[] = [
  { speakerId: 'a', text: 'hello' },
  { speakerId: 'b', text: 'propongo empezar' },
];

/** Controllable streamText fake shared with the hook via a module-level seam:
 * the sidebar always uses the real streamClaudeText, so we stub fetch. */
function stubFetchStream() {
  const encoder = new TextEncoder();
  const bodies: ClaudeRequest[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const fetchImpl: typeof fetch = async (_url, init) => {
    bodies.push(JSON.parse(init?.body as string) as ClaudeRequest);
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: 'content_block_delta',
              delta: { type: 'text_delta', text: 'Streamed answer.' },
            })}\n\n`,
          ),
        );
        await gate;
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  return { fetchImpl, bodies, finish: () => act(() => release()) };
}

function renderSidebar(overrides?: { initialMessages?: CopilotMessage[] }) {
  const stub = stubFetchStream();
  const original = globalThis.fetch;
  globalThis.fetch = stub.fetchImpl;
  const utils = render(
    <CopilotSidebar
      transcriptSource={createFixtureSource(entries)}
      initialMessages={overrides?.initialMessages}
    />,
  );
  return { ...utils, stub, restore: () => (globalThis.fetch = original) };
}

describe('CopilotSidebar', () => {
  afterEach(() => cleanup());

  it('renders the empty state before any messages', () => {
    const { restore } = renderSidebar();
    expect(screen.getByTestId('copilot-empty')).toBeTruthy();
    expect(screen.getByText('Ask the copilot anything')).toBeTruthy();
    expect(screen.getByText('What are your thoughts?', { selector: '.tb-title' })).toBeTruthy();
    restore();
  });

  it('model dropdown: aria-haspopup=listbox, lists both models with descriptions, selects', () => {
    const { restore } = renderSidebar();
    const btn = screen.getByRole('button', { name: /claude-opus-4-8/ });
    expect(btn.getAttribute('aria-haspopup')).toBe('listbox');
    expect(btn.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(btn);
    expect(btn.getAttribute('aria-expanded')).toBe('true');
    const listbox = screen.getByRole('listbox');
    expect(listbox).toBeTruthy();
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[0].textContent).toContain('claude-opus-4-8');
    expect(options[0].textContent).toContain('Deepest reasoning');
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    expect(options[1].textContent).toContain('claude-sonnet-5');
    expect(options[1].textContent).toContain('Faster');

    fireEvent.click(options[1]);
    expect(screen.queryByRole('listbox')).toBeNull(); // menu closes
    expect(screen.getByRole('button', { name: /claude-sonnet-5/ })).toBeTruthy();
    restore();
  });

  it('empty → active: auto-prompt streams a message and disables the button while streaming', async () => {
    const { stub, restore } = renderSidebar();
    const thinkBtn = screen.getByText('What are your thoughts?', { selector: '.tb-title' }).closest('button')!;
    expect(thinkBtn.hasAttribute('disabled')).toBe(false);

    fireEvent.click(thinkBtn);
    await waitFor(() => expect(screen.queryByTestId('copilot-empty')).toBeNull());
    expect(screen.getByTestId('copilot-messages')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Streamed answer.')).toBeTruthy());

    // Disabled while streaming + streaming affordances visible.
    expect(thinkBtn.hasAttribute('disabled')).toBe(true);
    expect(screen.getByTestId('streaming-cursor')).toBeTruthy();
    expect(screen.getByText('streaming')).toBeTruthy();
    expect(screen.getByText('◆ Auto-prompt')).toBeTruthy();

    stub.finish();
    await waitFor(() => expect(thinkBtn.hasAttribute('disabled')).toBe(false));
    expect(screen.queryByTestId('streaming-cursor')).toBeNull();
    // Grounded affordance without fabricated references.
    expect(screen.getByText(/Grounded in transcript/)).toBeTruthy();
    expect(screen.getByText('full conversation')).toBeTruthy();
    // Model badge (per-message modelUsed).
    expect(screen.getByText(shortModel('claude-opus-4-8'))).toBeTruthy();
    restore();
  });

  it('composer: Enter sends, Shift+Enter does not, user bubble shows the raw question', async () => {
    const { stub, restore } = renderSidebar();
    const input = screen.getByPlaceholderText('Ask anything about the conversation…');

    fireEvent.change(input, { target: { value: 'line one' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(stub.bodies).toHaveLength(0); // Shift+Enter = newline, not send

    fireEvent.change(input, { target: { value: '¿Qué se decidió?' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(stub.bodies).toHaveLength(1));
    expect(screen.getByText('¿Qué se decidió?')).toBeTruthy();
    expect((input as HTMLTextAreaElement).value).toBe(''); // cleared after send
    // The wrapped turn (not the raw question) is what goes on the wire.
    const lastTurn = stub.bodies[0].messages.at(-1)!;
    expect(lastTurn.content).toContain('¿Qué se decidió?');
    expect(lastTurn.content).toContain('Answer the following question');
    stub.finish();
    await waitFor(() => expect(screen.queryByTestId('streaming-cursor')).toBeNull());
    restore();
  });

  it('mid-session model switch routes the NEXT request and renders a divider', async () => {
    const { stub, restore } = renderSidebar();
    const input = screen.getByPlaceholderText('Ask anything about the conversation…');

    fireEvent.change(input, { target: { value: 'first' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(stub.bodies).toHaveLength(1));
    expect(stub.bodies[0].model).toBe('claude-opus-4-8');
    stub.finish();
    await waitFor(() => expect(screen.queryByTestId('streaming-cursor')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: /claude-opus-4-8/ }));
    fireEvent.click(screen.getAllByRole('option')[1]);

    fireEvent.change(input, { target: { value: 'second' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(stub.bodies).toHaveLength(2));
    expect(stub.bodies[1].model).toBe('claude-sonnet-5');
    // Divider announcing the switch.
    expect(screen.getByText(/Model switched to/)).toBeTruthy();
    expect(screen.getByText('claude-sonnet-5', { selector: 'b' })).toBeTruthy();
    restore();
  });

  it('renders restored initialMessages (persistence path)', () => {
    const { restore } = renderSidebar({
      initialMessages: [
        {
          id: 'r1',
          role: 'assistant',
          text: 'Restored assessment',
          modelUsed: 'claude-sonnet-5',
          isAutoPrompt: true,
          streaming: false,
          promptText: 'x',
          atMs: Date.now(),
        },
      ],
    });
    expect(screen.queryByTestId('copilot-empty')).toBeNull();
    expect(screen.getByText('Restored assessment')).toBeTruthy();
    expect(screen.getByText('sonnet-5')).toBeTruthy();
    restore();
  });
});
