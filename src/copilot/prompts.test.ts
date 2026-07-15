/**
 * Prompt pinning guards (AIV-20): runtime prompt strings must be
 * byte-identical to the committed files, the system block must contain zero
 * interpolation, and the freeform wrapper must carry exactly one
 * {{question}} placeholder in the user turn.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AUTO_PROMPT,
  FREEFORM_PLACEHOLDER,
  FREEFORM_WRAPPER,
  SYSTEM_PROMPT,
  renderFreeform,
} from './prompts';

const promptsDir = join(__dirname, '../../prompts');
const read = (name: string) => readFileSync(join(promptsDir, name), 'utf8');

describe('pinned prompts', () => {
  it('SYSTEM_PROMPT is byte-identical to prompts/system-prompt.md', () => {
    expect(SYSTEM_PROMPT).toBe(read('system-prompt.md'));
  });

  it('AUTO_PROMPT is byte-identical to prompts/auto-prompt.md', () => {
    expect(AUTO_PROMPT).toBe(read('auto-prompt.md'));
  });

  it('FREEFORM_WRAPPER is byte-identical to prompts/freeform-wrapper.md', () => {
    expect(FREEFORM_WRAPPER).toBe(read('freeform-wrapper.md'));
  });

  it('system prompt and auto-prompt contain zero interpolation placeholders', () => {
    expect(SYSTEM_PROMPT).not.toMatch(/\{\{.*?\}\}/);
    expect(AUTO_PROMPT).not.toMatch(/\{\{.*?\}\}/);
  });

  it('freeform wrapper has exactly one {{question}} placeholder', () => {
    const matches = FREEFORM_WRAPPER.match(/\{\{question\}\}/g);
    expect(matches).toHaveLength(1);
    expect(FREEFORM_WRAPPER.match(/\{\{.*?\}\}/g)).toHaveLength(1);
  });

  it('renderFreeform substitutes the question and nothing else', () => {
    const rendered = renderFreeform('¿Qué se decidió?');
    expect(rendered).toBe(FREEFORM_WRAPPER.replace(FREEFORM_PLACEHOLDER, '¿Qué se decidió?'));
    expect(rendered).not.toContain('{{');
  });

  it('system prompt states the transcript-lacks-the-answer behavior explicitly', () => {
    expect(SYSTEM_PROMPT).toContain('transcript does not contain');
  });
});
