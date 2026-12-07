# Testing without hardware

The fixture-driven mock receiver, its power and standby options, `autoReturn`, wire-traffic replay, and the intermittent test failures. Read it when you write or change tests that need a receiver, or when the full `npm test` run goes red.

## Testing without hardware

`tests/helpers/mock-receiver.ts` is a fixture-driven TCP double of the
VSX-S520D (answers from `tests/fixtures/command-responses.json`, captured from
the real unit via `npm run capture:responses`; ignores SPA/SPB/DIR like the
real device; echoes sets with UP/DOWN/TG semantics). Transport, client, and
ConnectionManager behaviour tests run against it — prefer it over ad-hoc
`net.createServer` mocks.

- **The full `npm test` run had two intermittent failures; one is fixed, one is still
  open.**
  - **Fixed: the SDK log-rotation race.** After the interface-binding feature landed,
    the full suite (about 1200 tests) failed in 4 of about 14 runs (about 29 %), always
    in a test file that imported `src/actions/dedicated/name-store.ts` or
    `discovery.ts`, with `ENOENT … rename logs/stream_deck_pioneer.0.log`. Both modules
    imported `@elgato/streamdeck`, which rotates its log files as an import side
    effect, and parallel test processes raced on the rename. That broke the rule under
    "Adapter layer must not import `@elgato/streamdeck`" in CLAUDE.md. Both modules now log
    through `scopedLogger` (`src/adapter/logging.ts`), and the PI's Auto-Discover
    handler (`handleDiscoverMessage`, which needs `streamDeck.ui`) moved into
    `src/actions/dedicated/discover-message.ts`. `tests/sdk-free-closure.test.ts` walks
    the relative-import closure of both modules and fails on any `@elgato/streamdeck`
    import; a control case proves the walk can fail. After the fix the full suite
    (1221 tests) passed 6 of 6 consecutive runs, and no test file reaches the SDK any
    more.
  - **Open: `ensureConnected reconnects a disconnected client`**
    (`tests/connection-manager.test.ts`) failed once in about 14 runs with
    `Connection … closed while awaiting a response`. It did not reproduce in 40 runs of
    that file alone under artificial CPU load, on both the commit before the feature
    (`0908fb8`) and the feature (`425543b` and the two commits after it). **Its cause
    is unknown.**

  Rerun a red full suite once before debugging, and treat any other failure as real.

**The double has a power state, and it is explicit.** `startMockReceiver`
defaults to a receiver that is **on** (`power: "on"`, which overrides the
captured map's `PWR 00`) because the fixture was recorded in standby while the
old double still honoured every set — a receiver that behaves that way does not
exist. The standby behaviour is selectable, since not every receiver is alike:

- `power: "on" | "standby"` — `PWR` sets always work, so a test can wake it.
- `standbySets: "ignore" | "echo" | "accept"` — dropped in silence (the measured
  VSX-S520D), acknowledged with the *unchanged* value, or applied anyway.
- `standbyWakeCommands` (default `["SLI"]`) — sets that power the unit on and are
  then applied, which is what the real one does with an input change.
- `silent: true` — connects and never answers (the half-open receiver).
- `refuseConnections: true` — a port with nothing behind it (ECONNREFUSED).
- `autoReturn: { input, afterMs, mode?, display?, ignoresPause? }` — **the only thing this double does
  that nobody asked for.** A moment after the input moves away from `input`, it goes back
  there and announces the input, then a listening mode, then display text. Everything else
  here is an answer to a request, which is exactly why the two learned-name defects were
  invisible until they had been persisted. `display` is a *list* because a real display
  scrolls: consecutive reads must differ, or the sweep's majority rule is entitled to
  believe the reading (a frozen readout is a persistent one, which is a different receiver).
  `tests/auto-return.test.ts` is the only test that wires the real sweep, the real name
  store and a real socket together — `sweep.test.ts` fakes the receiver and
  `sweep-capture.test.ts` fakes the store, and neither can express a frame the receiver
  sent on its own initiative. `NTC PAUSE` disarms the hop and `NTC PLAY` re-arms it (and
  the double broadcasts `NST`, as the real one does, since `NTC` echoes nothing);
  `ignoresPause: true` is the receiver for which that is not true, which is what keeps the
  detect-and-report path tested.

For behaviour the synthetic echo cannot express, the mock also **replays recorded
wire traffic**: `startMockReceiver({ replay, replayTimeScale })` groups a captured
frame list into request/response exchanges and answers each repetition of a
request with what the real device said *that* time round (`replayTimeScale: 0`
keeps the captured order but drops the captured waits, so CI stays fast).
