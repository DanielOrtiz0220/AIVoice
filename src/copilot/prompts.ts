/**
 * Pinned AIV-20 prompt texts, imported as raw text so runtime bytes are
 * IDENTICAL to the committed files (Vite `?raw`; Node scripts read the same
 * files via fs — see scripts/run-prompts.ts).
 *
 * - SYSTEM_PROMPT is frozen: zero interpolation, ever. It is the
 *   cache_control block, so a single changed byte would bust the Anthropic
 *   prompt cache for the whole session.
 * - AUTO_PROMPT is a fixed user-turn text (no placeholders).
 * - FREEFORM_WRAPPER contains exactly one `{{question}}` placeholder,
 *   rendered into the user turn by renderFreeform().
 */
import systemPromptRaw from '../../prompts/system-prompt.md?raw';
import autoPromptRaw from '../../prompts/auto-prompt.md?raw';
import freeformWrapperRaw from '../../prompts/freeform-wrapper.md?raw';

export const SYSTEM_PROMPT: string = systemPromptRaw;
export const AUTO_PROMPT: string = autoPromptRaw;
export const FREEFORM_WRAPPER: string = freeformWrapperRaw;

export const FREEFORM_PLACEHOLDER = '{{question}}';

/** Render the freeform wrapper around the user's question (single placeholder). */
export function renderFreeform(question: string): string {
  return FREEFORM_WRAPPER.replace(FREEFORM_PLACEHOLDER, question);
}
