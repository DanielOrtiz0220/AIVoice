/**
 * Guards on the committed canned fixture (fixtures/canned-transcript.json):
 * the AIV-20 acceptance probes depend on these structural properties.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { parseCannedTranscript } from './fixtureSource';
import { cannedFixtureSource, cannedRaw } from './cannedSource';

const fixture = parseCannedTranscript(cannedRaw);

describe('canned transcript fixture', () => {
  it('the ?raw import is byte-identical to the committed file', () => {
    const onDisk = readFileSync(join(__dirname, '../../fixtures/canned-transcript.json'), 'utf8');
    expect(cannedRaw).toBe(onDisk);
  });

  it('has ~30–60 entries', () => {
    expect(fixture.entries.length).toBeGreaterThanOrEqual(30);
    expect(fixture.entries.length).toBeLessThanOrEqual(60);
  });

  it('has 3+ distinct speakers', () => {
    const speakers = new Set(fixture.entries.map((e) => e.speakerId));
    expect(speakers.size).toBeGreaterThanOrEqual(3);
  });

  it('has 2+ languages with a mid-conversation switch (not only at the edges)', () => {
    const langs = new Set(fixture.entries.map((e) => e.language));
    expect(langs.size).toBeGreaterThanOrEqual(2);
    const nonEnglish = fixture.entries
      .map((e, i) => ({ lang: e.language, i }))
      .filter((x) => x.lang && x.lang !== 'en');
    expect(nonEnglish.length).toBeGreaterThan(0);
    const firstIdx = nonEnglish[0].i;
    expect(firstIdx).toBeGreaterThan(0);
    expect(firstIdx).toBeLessThan(fixture.entries.length - 1);
  });

  it('the latest concrete proposal is in Spanish ("Propongo…" near the end)', () => {
    let idx = -1;
    fixture.entries.forEach((e, i) => {
      if (/propongo/i.test(e.text)) idx = i;
    });
    expect(idx).toBeGreaterThan(fixture.entries.length - 5);
    expect(fixture.entries[idx].language).toBe('es');
  });

  it('never mentions the deliberately uncovered topic (security / GDPR)', () => {
    for (const e of fixture.entries) {
      expect(e.text.toLowerCase()).not.toMatch(/security|gdpr|residency|seguridad/);
    }
  });

  it('cannedFixtureSource serves the entries with first-appearance labels', () => {
    const source = cannedFixtureSource();
    expect(source.entries().length).toBe(fixture.entries.length);
    expect(source.labels.labelFor(fixture.entries[0].speakerId)).toBe('Speaker 1');
  });
});
