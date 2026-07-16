import { describe, it, expect, vi } from 'vitest';
import { createSpeakerLabelMap } from './speakers';

describe('createSpeakerLabelMap', () => {
  it('numbers speakers in first-appearance order', () => {
    const map = createSpeakerLabelMap();
    expect(map.labelFor('vendor_b')).toBe('Speaker 1');
    expect(map.labelFor('vendor_a')).toBe('Speaker 2');
    expect(map.labelFor('vendor_b')).toBe('Speaker 1'); // stable
    expect(map.speakers()).toEqual([
      { speakerId: 'vendor_b', label: 'Speaker 1' },
      { speakerId: 'vendor_a', label: 'Speaker 2' },
    ]);
  });

  it('null or unknown speaker resolves to "Speaker ?" without registering', () => {
    const map = createSpeakerLabelMap();
    expect(map.labelFor(null)).toBe('Speaker ?');
    expect(map.speakers()).toEqual([]);
  });

  it('rename is an overlay: changes the label, keeps identity and order', () => {
    const map = createSpeakerLabelMap();
    map.labelFor('a');
    map.labelFor('b');
    map.rename('a', 'Alice');
    expect(map.labelFor('a')).toBe('Alice');
    expect(map.labelFor('b')).toBe('Speaker 2');
    expect(map.speakers()).toEqual([
      { speakerId: 'a', label: 'Alice' },
      { speakerId: 'b', label: 'Speaker 2' },
    ]);
  });

  it('merge resolves the from-id to the into-id label', () => {
    const map = createSpeakerLabelMap();
    map.labelFor('a'); // Speaker 1
    map.labelFor('b'); // Speaker 2
    map.merge('b', 'a');
    expect(map.labelFor('b')).toBe('Speaker 1');
    // merged-away id no longer listed; target remains
    expect(map.speakers()).toEqual([{ speakerId: 'a', label: 'Speaker 1' }]);
  });

  it('merge chains resolve transitively and tolerate cycles', () => {
    const map = createSpeakerLabelMap();
    map.labelFor('a');
    map.labelFor('b');
    map.labelFor('c');
    map.merge('c', 'b');
    map.merge('b', 'a');
    expect(map.labelFor('c')).toBe('Speaker 1');
    // cycle guard: merging a into c (already resolving to a) must not hang
    map.merge('a', 'c');
    expect(typeof map.labelFor('a')).toBe('string');
  });

  it('rename after merge renames the merge target', () => {
    const map = createSpeakerLabelMap();
    map.labelFor('a');
    map.labelFor('b');
    map.merge('b', 'a');
    map.rename('b', 'Bob'); // resolves to a
    expect(map.labelFor('a')).toBe('Bob');
    expect(map.labelFor('b')).toBe('Bob');
  });

  it('relabel retires an id in favor of another; pane identity survives', () => {
    const map = createSpeakerLabelMap();
    map.labelFor('old'); // Speaker 1
    map.rename('old', 'Priya');
    map.relabel('old', 'new');
    // the retired id and its replacement both resolve to the surviving label
    expect(map.labelFor('new')).toBe('Priya');
    expect(map.labelFor('old')).toBe('Priya');
    expect(map.speakers()).toEqual([{ speakerId: 'new', label: 'Priya' }]);
  });

  it('subscribe fires on rename/merge/relabel and on first registration; unsubscribe works', () => {
    const map = createSpeakerLabelMap();
    const fn = vi.fn();
    const off = map.subscribe(fn);
    map.labelFor('a'); // registration notifies
    expect(fn).toHaveBeenCalledTimes(1);
    map.rename('a', 'Alice');
    expect(fn).toHaveBeenCalledTimes(2);
    map.merge('a', 'b');
    expect(fn).toHaveBeenCalledTimes(3);
    map.relabel('b', 'c');
    expect(fn).toHaveBeenCalledTimes(4);
    off();
    map.rename('a', 'Anna');
    expect(fn).toHaveBeenCalledTimes(4);
  });

  it('toJSON round-trips labels and merges', () => {
    const map = createSpeakerLabelMap();
    map.labelFor('a');
    map.labelFor('b');
    map.rename('a', 'Alice');
    map.merge('b', 'a');
    const json = map.toJSON();
    expect(json).toEqual({
      labels: { a: 'Alice', b: 'Speaker 2' },
      merges: [{ from: 'b', into: 'a' }],
    });

    const restored = createSpeakerLabelMap(json);
    expect(restored.labelFor('a')).toBe('Alice');
    expect(restored.labelFor('b')).toBe('Alice'); // merge survived
    expect(restored.speakers()).toEqual([{ speakerId: 'a', label: 'Alice' }]);
    // numbering continues after the restored maximum
    expect(restored.labelFor('c')).toBe('Speaker 3');
    // round-trip is stable
    expect(createSpeakerLabelMap(restored.toJSON()).toJSON()).toEqual(restored.toJSON());
  });

  it('toJSON returns copies — mutating the result does not affect the map', () => {
    const map = createSpeakerLabelMap();
    map.labelFor('a');
    const json = map.toJSON();
    json.labels['a'] = 'Hacked';
    json.merges.push({ from: 'a', into: 'x' });
    expect(map.labelFor('a')).toBe('Speaker 1');
  });
});
