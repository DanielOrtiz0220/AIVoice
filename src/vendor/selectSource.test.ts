import { describe, it, expect } from 'vitest';
import { resolveSource, DEFAULT_TRACE_NAME } from './selectSource';

describe('resolveSource', () => {
  it('defaults to live with mic input', () => {
    expect(resolveSource('')).toEqual({
      source: 'live',
      audioInput: 'mic',
      traceName: DEFAULT_TRACE_NAME,
      speed: 1,
      instant: false,
    });
  });

  it('resolves ?source=replay and ?source=fixture', () => {
    expect(resolveSource('?source=replay').source).toBe('replay');
    expect(resolveSource('?source=fixture').source).toBe('fixture');
  });

  it('falls back to live on unknown source values', () => {
    expect(resolveSource('?source=banana').source).toBe('live');
    expect(resolveSource('?source=').source).toBe('live');
  });

  it("coexists with the foundation's ?input=fixture audio shim on the live path", () => {
    expect(resolveSource('?input=fixture')).toMatchObject({
      source: 'live',
      audioInput: 'fixture',
    });
    expect(resolveSource('?source=live&input=fixture').audioInput).toBe('fixture');
  });

  it('ignores ?input for non-live sources (no audio path)', () => {
    expect(resolveSource('?source=replay&input=fixture').audioInput).toBe('mic');
    expect(resolveSource('?source=fixture&input=fixture').audioInput).toBe('mic');
  });

  it('resolves trace name, speed, and instant for replay', () => {
    const resolved = resolveSource('?source=replay&trace=my-run&speed=4&instant=1');
    expect(resolved).toEqual({
      source: 'replay',
      audioInput: 'mic',
      traceName: 'my-run',
      speed: 4,
      instant: true,
    });
    expect(resolveSource('?instant=true').instant).toBe(true);
  });

  it('sanitizes invalid speed values to 1', () => {
    expect(resolveSource('?speed=abc').speed).toBe(1);
    expect(resolveSource('?speed=0').speed).toBe(1);
    expect(resolveSource('?speed=-2').speed).toBe(1);
  });

  it('accepts a raw location.search string with leading ?', () => {
    expect(resolveSource('?source=replay').source).toBe('replay');
    expect(resolveSource('source=replay').source).toBe('replay');
  });
});
