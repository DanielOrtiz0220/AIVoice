# AIV-25 Vendor Bake-off Report

Generated 2026-07-15T20:27:57.356Z by `npm run bakeoff` (scripts/bakeoff.ts).

Fixture: `fixtures/bakeoff/reference.wav` — 168 s, 16 kHz mono, 21 utterances, 3 distinct ElevenLabs voices. Ground truth (`reference.json`) is exact by construction: each utterance was TTS’d separately and stitched at known offsets.

Method: PCM paced at real time (50 ms frames). **Accuracy** = word-level speaker attribution vs ground truth after the optimal one-to-one reference↔vendor label mapping (brute-force); words in inter-utterance gaps or left unattributed by the vendor are excluded from the denominator (unattributed counted separately). **Latency** = wall-clock arrival of each finalized word minus the word’s audio-time end position.

| Vendor | Status | Word attribution accuracy | Speakers (found/ref) | Unattributed words | Final-word latency median | p90 | Finalized words |
|---|---|---|---|---|---|---|---|
| AssemblyAI (universal-3-5-pro) | ok | 97.1% (437/450) | 3/3 (Δ+0) | 0 | 4677 ms | 8104 ms | 450 |
| Speechmatics (RT, max_delay 1s) | ok | 100.0% (456/456) | 3/3 (Δ+0) | 0 | 1051 ms | 1325 ms | 457 |
| Soniox (stt-rt-v5) | SKIPPED (no API key) | — | — | — | — | — | — |

## Notes

- **AssemblyAI (universal-3-5-pro)**: label mapping {"A":"spk1","B":"spk2","C":"spk3"}; 22 final events. Transcript preview: “All right, let us get started. Today we need to decide how we roll out the new transcription pipeline to our enterprise customers. Before we dive in, I want to flag that the latency numbers from last week were not great. We saw spikes above 2 seconds during the load test. That is a fair concern. My …”
- **Speechmatics (RT, max_delay 1s)**: label mapping {"S1":"spk1","S2":"spk2","S3":"spk3"}; 325 final events. Transcript preview: “All right, let us get started. Today , we need to decide how we roll out the new transcription pipeline to our enterprise customers. Before we dive in, I want to flag that the latency numbers from last week were not great. We saw spikes above two seconds during the load test That is a fair concern. …”
- **Soniox (stt-rt-v5)**: skipped — no API key

- Latency includes each vendor’s finalization delay by design (Speechmatics pinned to `max_delay: 1`; AssemblyAI end-of-turn detection).
- Soniox: adapter (`src/vendor/soniox.ts`) is built and unit-tested against the documented message shapes, but no API key was provisioned (user decision), so it is skipped and its field names remain unverified live.
