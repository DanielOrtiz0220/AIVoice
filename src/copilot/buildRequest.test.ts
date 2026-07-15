import { describe, expect, it } from 'vitest';
import { buildRequest, DEFAULT_MAX_TOKENS, TRANSCRIPT_BLOCK_HEADER } from './buildRequest';
import { AUTO_PROMPT, SYSTEM_PROMPT } from './prompts';

describe('buildRequest', () => {
  it('produces the exact pinned body shape: order, cache_control, verbatim model id (snapshot)', () => {
    const request = buildRequest({
      model: 'claude-opus-4-8',
      systemPrompt: 'SYSTEM TEXT',
      transcript: 'Speaker 1: hello\nSpeaker 2: hi',
      history: [{ prompt: 'earlier question', response: 'earlier answer' }],
      userTurn: 'current question',
    });
    expect(request).toMatchInlineSnapshot(`
      {
        "max_tokens": 2048,
        "messages": [
          {
            "content": "earlier question",
            "role": "user",
          },
          {
            "content": "earlier answer",
            "role": "assistant",
          },
          {
            "content": "current question",
            "role": "user",
          },
        ],
        "model": "claude-opus-4-8",
        "system": [
          {
            "cache_control": {
              "type": "ephemeral",
            },
            "text": "SYSTEM TEXT",
            "type": "text",
          },
          {
            "text": "Transcript of the conversation so far:

      Speaker 1: hello
      Speaker 2: hi",
            "type": "text",
          },
        ],
      }
    `);
  });

  it('marks ONLY the system prompt block with cache_control (block 0), transcript block without', () => {
    const request = buildRequest({
      model: 'claude-sonnet-5',
      systemPrompt: SYSTEM_PROMPT,
      transcript: 't',
      history: [],
      userTurn: AUTO_PROMPT,
    });
    expect(request.system).toHaveLength(2);
    expect(request.system[0].text).toBe(SYSTEM_PROMPT);
    expect(request.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(request.system[1].cache_control).toBeUndefined();
    expect(request.system[1].text).toBe(`${TRANSCRIPT_BLOCK_HEADER}\n\nt`);
  });

  it('uses verbatim ticket model ids with no mapping', () => {
    for (const model of ['claude-opus-4-8', 'claude-sonnet-5'] as const) {
      const request = buildRequest({
        model,
        systemPrompt: 's',
        transcript: 't',
        history: [],
        userTurn: 'q',
      });
      expect(request.model).toBe(model);
    }
  });

  it('replays history in order and ends with the current user turn', () => {
    const request = buildRequest({
      model: 'claude-opus-4-8',
      systemPrompt: 's',
      transcript: 't',
      history: [
        { prompt: 'q1', response: 'a1' },
        { prompt: 'q2', response: 'a2' },
      ],
      userTurn: 'q3',
    });
    expect(request.messages.map((m) => [m.role, m.content])).toEqual([
      ['user', 'q1'],
      ['assistant', 'a1'],
      ['user', 'q2'],
      ['assistant', 'a2'],
      ['user', 'q3'],
    ]);
  });

  it('defaults max_tokens and allows override', () => {
    const base = { model: 'claude-opus-4-8' as const, systemPrompt: 's', transcript: 't', history: [], userTurn: 'q' };
    expect(buildRequest(base).max_tokens).toBe(DEFAULT_MAX_TOKENS);
    expect(buildRequest({ ...base, maxTokens: 64 }).max_tokens).toBe(64);
  });

  it('system-prompt block bytes are untouched (no trimming/normalization)', () => {
    const weird = '  leading spaces\n\ntrailing newline\n';
    const request = buildRequest({
      model: 'claude-opus-4-8',
      systemPrompt: weird,
      transcript: 't',
      history: [],
      userTurn: 'q',
    });
    expect(request.system[0].text).toBe(weird);
  });
});
