/**
 * Copilot chat state hook (AIV-21).
 *
 * - selectedModel starts at 'claude-opus-4-8'; setModel switches take effect
 *   on the NEXT request only — in-flight streams and past badges keep the
 *   model they were sent with (modelUsed per message).
 * - Model-switch dividers are DERIVED from the message list (deriveDividers):
 *   a divider precedes any message whose modelUsed differs from the previous
 *   message's.
 * - The injected TranscriptSource is re-serialized at every send, so the
 *   prompt always carries current labels + full conversation.
 * - Accepts initialMessages and emits onHistoryChange after each settled
 *   exchange (AIV-24 persistence hooks).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClaudeModel } from '../api/client';
import { buildRequest, type HistoryExchange } from './buildRequest';
import { streamClaudeText } from './claudeClient';
import { AUTO_PROMPT, SYSTEM_PROMPT, renderFreeform } from './prompts';
import { serializeTranscript } from './transcriptSerializer';
import type { CopilotMessage, TranscriptSource } from './types';

export const DEFAULT_MODEL: ClaudeModel = 'claude-opus-4-8';

export interface UseCopilotOptions {
  transcriptSource: TranscriptSource;
  initialMessages?: CopilotMessage[];
  /** Called with the full message list after every settled (non-streaming) change. */
  onHistoryChange?: (messages: CopilotMessage[]) => void;
  /** Injectable for tests; defaults to the real streaming client. */
  streamText?: typeof streamClaudeText;
  now?: () => number;
}

export interface UseCopilot {
  messages: CopilotMessage[];
  selectedModel: ClaudeModel;
  isStreaming: boolean;
  setModel: (model: ClaudeModel) => void;
  sendAutoPrompt: () => void;
  sendFreeform: (question: string) => void;
  /** Abort the in-flight stream (keeps partial text, marks not streaming). */
  abort: () => void;
}

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter}-${Date.now().toString(36)}`;
}

/**
 * Model-switch dividers: message ids that should be PRECEDED by a
 * "Model switched to <model>" divider (derived, never stored).
 */
export function deriveDividers(messages: readonly CopilotMessage[]): Map<string, ClaudeModel> {
  const dividers = new Map<string, ClaudeModel>();
  let prev: ClaudeModel | undefined;
  for (const m of messages) {
    if (prev !== undefined && m.modelUsed !== prev) {
      dividers.set(m.id, m.modelUsed);
    }
    prev = m.modelUsed;
  }
  return dividers;
}

/** Completed exchanges (user prompt → assistant response) for request replay. */
function toHistory(messages: readonly CopilotMessage[]): HistoryExchange[] {
  const history: HistoryExchange[] = [];
  for (const m of messages) {
    if (m.role === 'assistant' && !m.streaming && !m.error && m.promptText && m.text) {
      history.push({ prompt: m.promptText, response: m.text });
    }
  }
  return history;
}

export function useCopilot(options: UseCopilotOptions): UseCopilot {
  const {
    transcriptSource,
    initialMessages,
    onHistoryChange,
    streamText = streamClaudeText,
    now = Date.now,
  } = options;

  const [messages, setMessages] = useState<CopilotMessage[]>(initialMessages ?? []);
  const [selectedModel, setSelectedModel] = useState<ClaudeModel>(DEFAULT_MODEL);
  const [isStreaming, setIsStreaming] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  // Unmount guard: the sidebar is keyed by sessionId, so starting a new
  // session unmounts the previous sidebar mid-stream. The old stream must be
  // aborted and its async callbacks must never touch state or report history
  // (onHistoryChange feeds the NEW session's autosave) after unmount.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true; // StrictMode re-runs effects after cleanup
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);
  // The ref is the authoritative message list: React 18 applies setState
  // updaters lazily, but streaming callbacks (and onHistoryChange in the
  // finally block) need the current list synchronously.
  const messagesRef = useRef<CopilotMessage[]>(initialMessages ?? []);
  const optionsRef = useRef({ transcriptSource, onHistoryChange, streamText, now });
  optionsRef.current = { transcriptSource, onHistoryChange, streamText, now };
  const modelRef = useRef(selectedModel);
  modelRef.current = selectedModel;

  const updateMessages = useCallback((updater: (prev: CopilotMessage[]) => CopilotMessage[]) => {
    const next = updater(messagesRef.current);
    messagesRef.current = next;
    setMessages(next);
  }, []);

  const send = useCallback(
    (userTurn: string, opts: { isAutoPrompt: boolean; displayText?: string }) => {
      if (abortRef.current) return; // one request at a time (UI disables anyway)
      const { transcriptSource: source, streamText: stream, now: clock } = optionsRef.current;
      const model = modelRef.current; // captured at send: switches affect the NEXT request
      const history = toHistory(messagesRef.current);
      // Re-serialize the injected source at each send (current labels).
      const transcript = serializeTranscript(source.entries(), source.labels);
      const request = buildRequest({
        model,
        systemPrompt: SYSTEM_PROMPT,
        transcript,
        history,
        userTurn,
      });

      const at = clock();
      const assistantId = nextId('a');
      const newMessages: CopilotMessage[] = [];
      if (!opts.isAutoPrompt) {
        newMessages.push({
          id: nextId('u'),
          role: 'user',
          text: opts.displayText ?? userTurn,
          modelUsed: model,
          isAutoPrompt: false,
          streaming: false,
          atMs: at,
        });
      }
      newMessages.push({
        id: assistantId,
        role: 'assistant',
        text: '',
        modelUsed: model,
        isAutoPrompt: opts.isAutoPrompt,
        streaming: true,
        promptText: userTurn,
        atMs: at,
      });
      updateMessages((prev) => [...prev, ...newMessages]);
      setIsStreaming(true);

      const controller = new AbortController();
      abortRef.current = controller;

      void (async () => {
        let errorMessage: string | undefined;
        try {
          for await (const delta of stream(request, { signal: controller.signal })) {
            if (!mountedRef.current) return; // unmounted mid-stream: drop it
            updateMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, text: m.text + delta } : m)),
            );
          }
        } catch (e) {
          if ((e as Error).name !== 'AbortError') {
            errorMessage = (e as Error).message || 'request failed';
          }
        } finally {
          abortRef.current = null;
          // After unmount: no setState, and NEVER onHistoryChange — a stale
          // stream must not pollute the next session's autosaved history.
          if (mountedRef.current) {
            setIsStreaming(false);
            updateMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, streaming: false, error: errorMessage } : m,
              ),
            );
            optionsRef.current.onHistoryChange?.(messagesRef.current);
          }
        }
      })();
    },
    [updateMessages],
  );

  const sendAutoPrompt = useCallback(() => {
    send(AUTO_PROMPT, { isAutoPrompt: true });
  }, [send]);

  const sendFreeform = useCallback(
    (question: string) => {
      const trimmed = question.trim();
      if (!trimmed) return;
      send(renderFreeform(trimmed), { isAutoPrompt: false, displayText: trimmed });
    },
    [send],
  );

  const setModel = useCallback((model: ClaudeModel) => {
    modelRef.current = model;
    setSelectedModel(model);
  }, []);

  const abort = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  return useMemo(
    () => ({ messages, selectedModel, isStreaming, setModel, sendAutoPrompt, sendFreeform, abort }),
    [messages, selectedModel, isStreaming, setModel, sendAutoPrompt, sendFreeform, abort],
  );
}
