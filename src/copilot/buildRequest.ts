/**
 * Builds the exact /api/claude request body (AIV-20/21).
 *
 * Fixed block order — enforced here, nowhere else:
 *   1. system[0]: the frozen system prompt, byte-identical to
 *      prompts/system-prompt.md, marked cache_control {type:'ephemeral'}
 *      (the Anthropic prompt-cache breakpoint).
 *   2. system[1]: the transcript block — re-serialized from the transcript
 *      source at each send (current labels, full conversation).
 *   3. messages: prior exchanges (user prompt / assistant response pairs,
 *      replayed verbatim) followed by the current user turn.
 *
 * Model IDs are the verbatim ticket ids (ClaudeModel union) — no mapping,
 * no aliasing. scripts/run-prompts.ts uses this same function so the script
 * payload IS the browser payload.
 */
import type { ClaudeMessage, ClaudeModel, ClaudeRequest } from '../api/client';

// 2048: 1024 truncated claude-sonnet-5's auto-prompt assessment mid-sentence
// in the Task 13 live run; 2048 leaves headroom for the longest assessments.
export const DEFAULT_MAX_TOKENS = 2048;

export const TRANSCRIPT_BLOCK_HEADER = 'Transcript of the conversation so far:';

export interface HistoryExchange {
  /** The exact user-turn text that was sent (auto-prompt or rendered wrapper). */
  prompt: string;
  /** The assistant's full response text. */
  response: string;
}

export interface BuildRequestInput {
  model: ClaudeModel;
  /** Frozen system prompt text (byte-identical to prompts/system-prompt.md). */
  systemPrompt: string;
  /** serializeTranscript() output for the CURRENT source state. */
  transcript: string;
  /** Completed prior exchanges, oldest first. */
  history: readonly HistoryExchange[];
  /** The current user turn (auto-prompt text or rendered freeform wrapper). */
  userTurn: string;
  maxTokens?: number;
}

export function buildRequest(input: BuildRequestInput): ClaudeRequest {
  const messages: ClaudeMessage[] = [];
  for (const exchange of input.history) {
    messages.push({ role: 'user', content: exchange.prompt });
    messages.push({ role: 'assistant', content: exchange.response });
  }
  messages.push({ role: 'user', content: input.userTurn });

  return {
    model: input.model,
    max_tokens: input.maxTokens ?? DEFAULT_MAX_TOKENS,
    system: [
      {
        type: 'text',
        text: input.systemPrompt,
        cache_control: { type: 'ephemeral' },
      },
      {
        type: 'text',
        text: `${TRANSCRIPT_BLOCK_HEADER}\n\n${input.transcript}`,
      },
    ],
    messages,
  };
}
