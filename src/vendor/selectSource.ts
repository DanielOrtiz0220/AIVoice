/**
 * Source selection — resolves the URL query to a transcript-source choice
 * (plan Task 18; reconciled decision: `?source=live|replay|fixture`,
 * default `live`).
 *
 * NOT wired into App yet — the AIV-23 integration task consumes
 * `resolveSource(...)` inside the SessionProvider/controller and picks:
 *
 *   - `live`    → AssemblyAIAdapter + real audio capture
 *   - `replay`  → ReplayAdapter over fixtures/recordings/*.json
 *                 (an automated stand-in for live audio — full adapter path)
 *   - `fixture` → the panes FixturePlayer (src/fixtures/replay.ts), which
 *                 dispatches TranscriptEvents straight into the store with
 *                 pause/step controls (no VendorAdapter involved)
 *
 * COEXISTENCE with the foundation's `?input=fixture` audio shim
 * (src/live/useLiveSession.ts): the two params answer different questions
 * and combine cleanly —
 *
 *   - `?source` selects WHERE TRANSCRIPT EVENTS COME FROM
 *     (live socket vs recorded trace vs synthetic fixture).
 *   - `?input`  selects WHAT AUDIO FEEDS THE LIVE PATH
 *     (`mic` default, or `fixture` = paced /fixture.wav for mic-less
 *     machines). It is only meaningful when `source=live`, and
 *     `resolveSource` exposes it as `audioInput` so the integration task
 *     reads ONE resolved object instead of parsing the URL twice.
 *
 *   e.g. `?source=live&input=fixture` = real AssemblyAI socket fed by the
 *   bundled WAV; `?source=replay` ignores `input` entirely (no audio path).
 *
 * Unification note for the integration agent: keep both params. If you'd
 * rather collapse them, `?source=live:fixture-audio` was considered and
 * rejected — orthogonal axes (event source × audio input) read better as
 * two params, and the foundation's shim already ships as `?input=fixture`.
 */

export type SourceKind = 'live' | 'replay' | 'fixture';
export type AudioInput = 'mic' | 'fixture';

export interface ResolvedSource {
  /** Transcript event source. Unknown/absent `?source` values → 'live'. */
  source: SourceKind;
  /**
   * Audio input for the live path (foundation's `?input=fixture` shim).
   * Always 'mic' unless `source` is 'live' AND `?input=fixture` is set.
   */
  audioInput: AudioInput;
  /**
   * Replay trace name for `source=replay`:
   * `?trace=<name>` → `fixtures/recordings/<name>.json`
   * (default 'two-speaker-proposal').
   */
  traceName: string;
  /** Replay speed multiplier from `?speed=` (default 1; invalid → 1). */
  speed: number;
  /** Instant replay from `?instant=1|true` (default false). */
  instant: boolean;
}

export const DEFAULT_TRACE_NAME = 'two-speaker-proposal';

/** Resolve a query string (`window.location.search`) to a source choice. */
export function resolveSource(search: string): ResolvedSource {
  const params = new URLSearchParams(search);

  const rawSource = params.get('source');
  const source: SourceKind =
    rawSource === 'replay' || rawSource === 'fixture' ? rawSource : 'live';

  const audioInput: AudioInput =
    source === 'live' && params.get('input') === 'fixture' ? 'fixture' : 'mic';

  const rawSpeed = Number(params.get('speed'));
  const speed = Number.isFinite(rawSpeed) && rawSpeed > 0 ? rawSpeed : 1;

  const rawInstant = params.get('instant');
  const instant = rawInstant === '1' || rawInstant === 'true';

  return {
    source,
    audioInput,
    traceName: params.get('trace') ?? DEFAULT_TRACE_NAME,
    speed,
    instant,
  };
}
