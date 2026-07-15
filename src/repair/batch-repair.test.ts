import { describe, it, expect, vi } from 'vitest';
import { runBatchRepair, MIN_REPAIR_AUDIO_MS } from './batch-repair';
import { createTranscriptStore, type TranscriptDelta } from '../transcript/store';
import batchFixture from '../../fixtures/repair/batch-response.json';
import liveFixture from '../../fixtures/repair/live-transcript.json';

function seededStore() {
  return createTranscriptStore(
    (liveFixture.deltas as Omit<TranscriptDelta, 'seq' | 'at'>[]).map(
      (d, i) => ({ ...d, seq: i, at: 1700000000000 + i }) as TranscriptDelta,
    ),
  );
}

function okFetch(body: unknown): typeof fetch {
  return vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  })) as unknown as typeof fetch;
}

const wavBlob = new Blob([new ArrayBuffer(44)], { type: 'audio/wav' });

describe('runBatchRepair', () => {
  it('uploads the WAV to /api/repair as multipart field "file"', async () => {
    const fetchImpl = okFetch(batchFixture);
    await runBatchRepair({ wavBlob, store: seededStore(), fetchImpl });
    const [url, init] = (fetchImpl as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toBe('/api/repair');
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get('file')).toBeTruthy();
  });

  it('appends the diffed corrections to the store and reports counts', async () => {
    const store = seededStore();
    const before = store.getDeltas().length;
    const result = await runBatchRepair({ wavBlob, store, fetchImpl: okFetch(batchFixture) });

    expect(result.status).toBe('applied');
    if (result.status !== 'applied') return;
    expect(result.speakerCorrections).toBe(1); // t6 B→A (seeded in the fixture)
    expect(result.textCorrections).toBe(1); // t3 concert→concern
    const appended = store.getDeltas().slice(before);
    expect(appended.map((d) => d.kind).sort()).toEqual(['speaker-correction', 'text-correction']);
    // Append-only: nothing before the repair changed.
    expect(store.getDeltas().length).toBe(before + 2);
  });

  it('returns no-changes (and appends nothing) when transcripts agree', async () => {
    // Re-running the repair after corrections landed: fold makes the live
    // effective state match the batch, so the second pass is a no-op.
    const store = seededStore();
    await runBatchRepair({ wavBlob, store, fetchImpl: okFetch(batchFixture) });
    const afterFirst = store.getDeltas().length;
    const second = await runBatchRepair({ wavBlob, store, fetchImpl: okFetch(batchFixture) });
    expect(second.status).toBe('no-changes');
    expect(store.getDeltas().length).toBe(afterFirst);
  });

  it('fail-soft: HTTP error → error notice, transcript untouched', async () => {
    const store = seededStore();
    const before = store.getDeltas().length;
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 502,
      text: async () => '{"error":"elevenlabs error"}',
      json: async () => ({}),
    })) as unknown as typeof fetch;
    const result = await runBatchRepair({ wavBlob, store, fetchImpl });
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.message).toContain('502');
    expect(store.getDeltas().length).toBe(before);
  });

  it('fail-soft: network throw → error notice, transcript untouched', async () => {
    const store = seededStore();
    const before = store.getDeltas().length;
    const fetchImpl = vi.fn(async () => {
      throw new Error('connection refused');
    }) as unknown as typeof fetch;
    const result = await runBatchRepair({ wavBlob, store, fetchImpl });
    expect(result.status).toBe('error');
    if (result.status === 'error') expect(result.message).toContain('connection refused');
    expect(store.getDeltas().length).toBe(before);
  });

  it('fail-soft: malformed vendor body (no words[]) → error notice', async () => {
    const store = seededStore();
    const before = store.getDeltas().length;
    const result = await runBatchRepair({
      wavBlob,
      store,
      fetchImpl: okFetch({ text: 'hello' }),
    });
    expect(result.status).toBe('error');
    expect(store.getDeltas().length).toBe(before);
  });

  it('exposes the min-audio threshold for the session controller', () => {
    expect(MIN_REPAIR_AUDIO_MS).toBe(5000);
  });
});
