import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ClaudeRequest } from '../api/client';
import { deriveDividers, useCopilot } from './useCopilot';
import { AUTO_PROMPT, SYSTEM_PROMPT, renderFreeform } from './prompts';
import { createFixtureSource } from './fixtureSource';
import type { CopilotMessage, TranscriptEntry } from './types';

/** Controllable fake for streamClaudeText (queue-backed, safe for back-to-back pushes). */
function fakeStream() {
  const calls: ClaudeRequest[] = [];
  type Item = { kind: 'text'; text: string } | { kind: 'end' } | { kind: 'error'; error: Error };
  const queue: Item[] = [];
  let wake: (() => void) | null = null;
  const push = (item: Item) => {
    queue.push(item);
    wake?.();
    wake = null;
  };
  const impl = async function* (
    request: ClaudeRequest,
    opts?: { signal?: AbortSignal },
  ): AsyncGenerator<string, void, void> {
    calls.push(request);
    for (;;) {
      while (queue.length === 0) {
        if (opts?.signal?.aborted) throw new DOMException('aborted', 'AbortError');
        await new Promise<void>((resolve) => {
          wake = resolve;
          opts?.signal?.addEventListener('abort', () => resolve(), { once: true });
        });
      }
      const item = queue.shift()!;
      if (item.kind === 'end') return;
      if (item.kind === 'error') throw item.error;
      yield item.text;
    }
  };
  return {
    impl,
    calls,
    emit: (t: string) => act(() => push({ kind: 'text', text: t })),
    end: () => act(() => push({ kind: 'end' })),
    error: (e: Error) => act(() => push({ kind: 'error', error: e })),
  };
}

const entries: TranscriptEntry[] = [
  { speakerId: 'a', text: 'hello' },
  { speakerId: 'b', text: 'propongo empezar' },
];

function setup(overrides?: { initialMessages?: CopilotMessage[]; onHistoryChange?: (m: CopilotMessage[]) => void; entries?: TranscriptEntry[] }) {
  const stream = fakeStream();
  const source = createFixtureSource(overrides?.entries ?? entries);
  const hook = renderHook(() =>
    useCopilot({
      transcriptSource: source,
      initialMessages: overrides?.initialMessages,
      onHistoryChange: overrides?.onHistoryChange,
      streamText: stream.impl,
    }),
  );
  return { stream, hook };
}

describe('useCopilot', () => {
  it('defaults to claude-opus-4-8 and starts with no messages', () => {
    const { hook } = setup();
    expect(hook.result.current.selectedModel).toBe('claude-opus-4-8');
    expect(hook.result.current.messages).toEqual([]);
    expect(hook.result.current.isStreaming).toBe(false);
  });

  it('sendAutoPrompt streams into a single assistant message flagged isAutoPrompt', async () => {
    const { stream, hook } = setup();
    act(() => hook.result.current.sendAutoPrompt());
    expect(hook.result.current.isStreaming).toBe(true);
    expect(hook.result.current.messages).toHaveLength(1); // no user bubble for auto-prompt
    const msg = () => hook.result.current.messages[0];
    expect(msg().isAutoPrompt).toBe(true);
    expect(msg().role).toBe('assistant');
    expect(msg().modelUsed).toBe('claude-opus-4-8');

    await waitFor(() => expect(stream.calls).toHaveLength(1));
    stream.emit('Hola');
    await waitFor(() => expect(msg().text).toBe('Hola'));
    stream.emit(' equipo');
    await waitFor(() => expect(msg().text).toBe('Hola equipo'));
    stream.end();
    await waitFor(() => expect(hook.result.current.isStreaming).toBe(false));
    expect(msg().streaming).toBe(false);
    expect(msg().error).toBeUndefined();

    // Request body: system prompt + serialized transcript + AUTO_PROMPT turn.
    const req = stream.calls[0];
    expect(req.system[0].text).toBe(SYSTEM_PROMPT);
    expect(req.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(req.system[1].text).toContain('Speaker 1: hello');
    expect(req.messages).toEqual([{ role: 'user', content: AUTO_PROMPT }]);
  });

  it('sendFreeform adds a user bubble with the raw question but sends the wrapped turn', async () => {
    const { stream, hook } = setup();
    act(() => hook.result.current.sendFreeform('¿Qué se decidió?'));
    expect(hook.result.current.messages).toHaveLength(2);
    expect(hook.result.current.messages[0]).toMatchObject({
      role: 'user',
      text: '¿Qué se decidió?',
      isAutoPrompt: false,
    });
    await waitFor(() => expect(stream.calls).toHaveLength(1));
    expect(stream.calls[0].messages.at(-1)).toEqual({
      role: 'user',
      content: renderFreeform('¿Qué se decidió?'),
    });
    stream.end();
    await waitFor(() => expect(hook.result.current.isStreaming).toBe(false));
  });

  it('ignores empty/whitespace freeform questions', () => {
    const { stream, hook } = setup();
    act(() => hook.result.current.sendFreeform('   '));
    expect(hook.result.current.messages).toEqual([]);
    expect(stream.calls).toHaveLength(0);
  });

  it('model switch affects the NEXT request only and keeps old badges', async () => {
    const { stream, hook } = setup();
    act(() => hook.result.current.sendFreeform('first'));
    await waitFor(() => expect(stream.calls).toHaveLength(1));
    stream.emit('answer one');
    // Switch while the first request is still streaming.
    act(() => hook.result.current.setModel('claude-sonnet-5'));
    expect(hook.result.current.selectedModel).toBe('claude-sonnet-5');
    stream.end();
    await waitFor(() => expect(hook.result.current.isStreaming).toBe(false));

    // First exchange keeps its original model badge.
    expect(stream.calls[0].model).toBe('claude-opus-4-8');
    expect(hook.result.current.messages[1].modelUsed).toBe('claude-opus-4-8');

    act(() => hook.result.current.sendFreeform('second'));
    await waitFor(() => expect(stream.calls).toHaveLength(2));
    expect(stream.calls[1].model).toBe('claude-sonnet-5');
    expect(hook.result.current.messages[3].modelUsed).toBe('claude-sonnet-5');
    stream.end();
    await waitFor(() => expect(hook.result.current.isStreaming).toBe(false));

    // Divider derived exactly at the first message of the new model.
    const dividers = deriveDividers(hook.result.current.messages);
    const firstSonnet = hook.result.current.messages.find(
      (m) => m.modelUsed === 'claude-sonnet-5',
    )!;
    expect(dividers.get(firstSonnet.id)).toBe('claude-sonnet-5');
    expect(dividers.size).toBe(1);
  });

  it('completed exchanges are replayed as history in later requests', async () => {
    const { stream, hook } = setup();
    act(() => hook.result.current.sendAutoPrompt());
    await waitFor(() => expect(stream.calls).toHaveLength(1));
    stream.emit('assessment');
    stream.end();
    await waitFor(() => expect(hook.result.current.isStreaming).toBe(false));

    act(() => hook.result.current.sendFreeform('follow-up'));
    await waitFor(() => expect(stream.calls).toHaveLength(2));
    expect(stream.calls[1].messages).toEqual([
      { role: 'user', content: AUTO_PROMPT },
      { role: 'assistant', content: 'assessment' },
      { role: 'user', content: renderFreeform('follow-up') },
    ]);
    stream.end();
  });

  it('re-serializes the injected transcript source at each send (label currency)', async () => {
    const dynamicEntries: TranscriptEntry[] = [{ speakerId: 'a', text: 'hello' }];
    const { stream, hook } = setup({ entries: dynamicEntries });
    act(() => hook.result.current.sendAutoPrompt());
    await waitFor(() => expect(stream.calls).toHaveLength(1));
    stream.end();
    await waitFor(() => expect(hook.result.current.isStreaming).toBe(false));

    dynamicEntries.push({ speakerId: 'a', text: 'new words' });
    act(() => hook.result.current.sendAutoPrompt());
    await waitFor(() => expect(stream.calls).toHaveLength(2));
    expect(stream.calls[0].system[1].text).not.toContain('new words');
    expect(stream.calls[1].system[1].text).toContain('Speaker 1: new words');
    stream.end();
  });

  it('stream errors mark the message errored, clear streaming, and allow retry', async () => {
    const { stream, hook } = setup();
    act(() => hook.result.current.sendFreeform('q'));
    await waitFor(() => expect(stream.calls).toHaveLength(1));
    stream.error(new Error('anthropic 529'));
    await waitFor(() => expect(hook.result.current.isStreaming).toBe(false));
    const assistant = hook.result.current.messages[1];
    expect(assistant.error).toMatch(/529/);
    expect(assistant.streaming).toBe(false);

    // Retriable: a new send works and the errored exchange is NOT replayed.
    act(() => hook.result.current.sendFreeform('retry'));
    await waitFor(() => expect(stream.calls).toHaveLength(2));
    expect(stream.calls[1].messages).toEqual([
      { role: 'user', content: renderFreeform('retry') },
    ]);
    stream.end();
  });

  it('abort keeps partial text and clears streaming state', async () => {
    const { stream, hook } = setup();
    act(() => hook.result.current.sendAutoPrompt());
    await waitFor(() => expect(stream.calls).toHaveLength(1));
    stream.emit('partial ');
    await waitFor(() => expect(hook.result.current.messages[0].text).toBe('partial '));
    act(() => hook.result.current.abort());
    await waitFor(() => expect(hook.result.current.isStreaming).toBe(false));
    const msg = hook.result.current.messages[0];
    expect(msg.text).toBe('partial ');
    expect(msg.streaming).toBe(false);
    expect(msg.error).toBeUndefined(); // abort is not an error
  });

  it('accepts initialMessages and emits onHistoryChange after each settled exchange', async () => {
    const initial: CopilotMessage[] = [
      {
        id: 'restored-1',
        role: 'assistant',
        text: 'restored answer',
        modelUsed: 'claude-opus-4-8',
        isAutoPrompt: true,
        streaming: false,
        promptText: AUTO_PROMPT,
        atMs: 1,
      },
    ];
    const onHistoryChange = vi.fn();
    const { stream, hook } = setup({ initialMessages: initial, onHistoryChange });
    expect(hook.result.current.messages).toEqual(initial);

    act(() => hook.result.current.sendFreeform('q'));
    await waitFor(() => expect(stream.calls).toHaveLength(1));
    // Restored exchange is part of the request history.
    expect(stream.calls[0].messages[0]).toEqual({ role: 'user', content: AUTO_PROMPT });
    expect(stream.calls[0].messages[1]).toEqual({ role: 'assistant', content: 'restored answer' });
    stream.emit('a');
    stream.end();
    await waitFor(() => expect(onHistoryChange).toHaveBeenCalled());
    const last = onHistoryChange.mock.calls.at(-1)![0] as CopilotMessage[];
    expect(last).toHaveLength(3);
    expect(last[2].text).toBe('a');
  });
  it('unmount mid-stream aborts the request and never emits onHistoryChange (review Major 4)', async () => {
    const onHistoryChange = vi.fn();
    let abortedSignal: AbortSignal | undefined;
    const stream = fakeStream();
    const wrapped: typeof stream.impl = (request, opts) => {
      abortedSignal = opts?.signal;
      return stream.impl(request, opts);
    };
    const source = createFixtureSource(entries);
    const hook = renderHook(() =>
      useCopilot({ transcriptSource: source, onHistoryChange, streamText: wrapped }),
    );

    act(() => hook.result.current.sendAutoPrompt());
    await waitFor(() => expect(stream.calls).toHaveLength(1));
    stream.emit('partial');
    await waitFor(() => expect(hook.result.current.messages[0].text).toBe('partial'));
    onHistoryChange.mockClear();

    // The sidebar is keyed by sessionId: a new session unmounts it mid-stream.
    hook.unmount();
    expect(abortedSignal?.aborted).toBe(true);

    // Feed the (already-aborted) generator so its finally block runs; the
    // stale stream must never report history into the new session's autosave.
    stream.emit('late');
    stream.end();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onHistoryChange).not.toHaveBeenCalled();
  });
});

describe('deriveDividers', () => {
  it('returns empty for uniform or empty histories', () => {
    expect(deriveDividers([]).size).toBe(0);
  });
});
