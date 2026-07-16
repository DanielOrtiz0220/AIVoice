# Recording TranscriptEvent traces (`?dump=1` event tee)

Replay traces under `fixtures/recordings/*.json` drive the `ReplayAdapter`
(`src/vendor/replay.ts`) — the automated stand-in for live audio in the
AIV-23 E2E suite. The committed `two-speaker-proposal.json` is hand-authored
to the `TranscriptEvent` schema; once a live run is convenient, re-capture it
from the real wire so the trace reflects genuine vendor timing and behavior.

## Trace format (`RecordedTrace`, validated by `validateTrace`)

```jsonc
{
  "schema": "aivoice.trace",
  "version": 1,
  "meta": { "title": "...", "capturedAt": "ISO", "notes": "..." },  // optional
  "events": [
    { "atMs": 0, "event": { "type": "partial", "turnId": "turn_0", "words": [/*…*/] } }
    // atMs = milliseconds since replay/recording start; events sorted ascending
  ]
}
```

`event` entries are verbatim `TranscriptEvent` objects (`src/vendor/types.ts`).
Wire behavior to preserve (verified live, README "Live wire findings"):
per-word `speakerId` is **present on finals** (`attribution: "FINALIZED"`)
and **absent while pending** (`speakerId: null`, `attribution: "PENDING"`).
`error` events must serialize as `{ type: "error", message, fatal }` — an
`Error` instance does not survive `JSON.stringify` (its `message` is
non-enumerable), so record the message string explicitly.

## How to capture: the `?dump=1` event tee

The tee is a ~15-line wrapper installed between the adapter and its
consumer. When the page is loaded with `?dump=1`, wrap the adapter's
`onEvent` subscription so every event is BOTH forwarded unchanged and
appended to an in-memory recording:

```ts
// Inside the session wiring (useLiveSession today; SessionProvider after AIV-23):
const dump = new URLSearchParams(location.search).get('dump') === '1';
const recorded: { atMs: number; event: TranscriptEvent }[] = [];
const t0 = performance.now();

adapter.onEvent((e) => {
  if (dump) {
    recorded.push({
      atMs: Math.round(performance.now() - t0),
      // Serialize errors as plain data (Error.message is non-enumerable):
      event: e.type === 'error' ? ({ type: 'error', message: e.error.message, fatal: e.fatal } as never) : e,
    });
  }
  handleEvent(e); // normal pipeline, untouched
});

// Expose a download hook for the console / a stop-time hook:
(window as never as Record<string, unknown>).__dumpTrace = () => {
  const trace = { schema: 'aivoice.trace', version: 1, meta: { capturedAt: new Date().toISOString() }, events: recorded };
  // Reuse the AIV-22 helper:
  downloadTextFile(`trace-${Date.now()}.json`, JSON.stringify(trace, null, 2), 'application/json');
};
```

### Capture procedure

1. `npm run dev`, then open `http://localhost:5173/?dump=1`
   (add `&input=fixture` on a mic-less machine to feed the bundled WAV
   through the real socket).
2. Record a short session with **2+ speakers and one clear proposal**; let a
   PENDING→FINALIZED transition and (ideally) a speaker-correction occur.
3. Stop the session, then in the DevTools console run `__dumpTrace()`.
4. Validate before committing:
   `npx tsx -e "import {validateTrace} from './src/vendor/replay'; console.log(validateTrace(JSON.parse(require('fs').readFileSync('<file>','utf8'))))"`
   — must print `[]`.
5. Save under `fixtures/recordings/<name>.json`; play it back with
   `?source=replay&trace=<name>` (add `&instant=1` or `&speed=4` as needed).

The tee itself is intentionally NOT implemented yet: it belongs in the
session wiring that AIV-23 replaces, so implementing it now would be churn.
The snippet above drops into the SessionProvider unchanged.
