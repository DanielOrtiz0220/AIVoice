/**
 * Copilot read interface (pinned in the plan, "Copilot read interface"):
 * a flat list of transcript entries in conversation order plus a label
 * resolver. Implemented by fixtureSource (AIV-20/21) and later liveSource
 * (AIV-23) — the serializer and request builder only ever see this shape,
 * so swapping the source at integration time requires no interface change.
 */
import type { ClaudeModel } from '../api/client';

/** One spoken turn, in conversation order. */
export interface TranscriptEntry {
  speakerId: string;
  text: string;
  /** BCP-47 language tag when known (fixture guard / display only). */
  language?: string;
}

/** Resolves a vendor speaker id to its CURRENT display label. */
export interface CopilotLabels {
  labelFor(speakerId: string): string;
}

/** What the copilot reads: entries in order + current labels. */
export interface TranscriptSource {
  entries(): readonly TranscriptEntry[];
  labels: CopilotLabels;
}

/** One message in the copilot chat history. */
export interface CopilotMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  /** Model in effect when this exchange was sent (verbatim ticket id). */
  modelUsed: ClaudeModel;
  /** True when this exchange was triggered by "What are your thoughts?". */
  isAutoPrompt: boolean;
  /** True while the assistant response is still streaming. */
  streaming: boolean;
  /**
   * For assistant messages: the EXACT user-turn text that was sent for this
   * exchange (auto-prompt file text or the rendered freeform wrapper). Used
   * to replay history verbatim in subsequent requests.
   */
  promptText?: string;
  /** Set when the exchange failed; errored exchanges are excluded from history. */
  error?: string;
  /** Wall-clock ms when the message was created. */
  atMs: number;
}
