# Name learning, Auto-Discover sweeps and capture fixtures

How the plugin learns input and listening-mode names, why the display text needs vetoes, how the Auto-Discover sweep works against a receiver that steers itself, and the `capture:*` recordings behind the tests. Read it when you change `name-store.ts`, `sweep.ts`, the name editor or the capture fixtures.

- **`npm run capture:names`** (`scripts/capture-name-discovery.ts`) records both
  Auto-Discover sweeps into `tests/fixtures/name-discovery-capture.json`. Unlike
  `capture:responses` it **changes receiver state** (it cycles every input and
  listening mode), so it snapshots/restores power, input, mode and refuses to run
  without `EISCP_ALLOW_STATE_CHANGES=1`. Stop the plugin first — the receiver
  allows a single connection. The sweep is driven by the plugin's own `runSweep`,
  so the recording is what production sends, not an imitation.
- `tests/sweep-capture.test.ts` runs `runSweep` against that recording. It covers
  what no synthetic mock reproduces: `UP` walks the receiver's own input order
  (`10 → 01 → 02 → 11 …`, not a numeric sequence), the input **name (FLD) arrives
  ~1 s before the code** (the reason SLI names are queried instead of learned
  passively, and why the sweep suppresses passive SLI learning), unrelated
  commands broadcast mid-step, and the listening-mode name *lags* its code.
- The fixture contains whatever the display showed at capture time, including a
  radio station name where a tuner input was selected — re-capture rather than
  hand-editing if that matters.
- **The display does not belong to the input alone.** "Volume      14" and
  "Bass : +2" are shaped exactly like the "<input>  <volume>" readout — label,
  padding, trailing digits — so `endsWithVolume` cannot tell them apart, and the
  passive pairer stored them as input names: a real user ended up with an input
  called "Bass : +", and replaying `standby-behaviour-capture.json` through the
  store produced three inputs called "Volume". `noteDisplayChange` now records when
  a command took the display over (`MVL`/`AMT`/`TFR`/…), and `displayIsBusy` gives
  the display to whichever change was **more recent** — a fixed window cannot
  separate the two real cases, both measured off the same `SLI 10`:
  `+40 ms → "BD/DVD       1"` (learn) versus `+1915 ms, but 18 ms after MVL →
  "Volume      14"` (refuse). A tie counts as busy: a missing name costs one clean
  input change, a wrong one persists. `tests/name-store-capture.test.ts` replays the
  recording and fails without the guard.
- **The number at the end of that readout is the volume, and checking it is what
  separates a track title from an input name.** Found in the wild after the veto above
  was in place: the Input encoder read **"at is Love ("**. The display is 14 characters
  wide and *scrolls*, so a title lands in it ending in a digit often enough — and no
  command owns the display then, because the **source** wrote it. Nothing in the shape
  can tell the two apart; the number can. Every digit-terminated FLD in
  `standby-behaviour-capture.json` ends in the `MVL` in force at that moment (`0E` →
  "GAME        14", `02` → "CBL/SAT      2"), and "at is Love (7" against a volume of
  14 does not. So `noteDisplayChange` now takes the parameter as well and remembers
  `MVL`; both the passive branch and the sweep's `recordSli` check it. **An unknown
  volume vetoes nothing** — `name-discovery-capture.json` contains no `MVL` at all, and
  a receiver that never announces one has to stay learnable. It also catches
  "Bass : +2" a second time, independently.
- **A playing source is not a mode name either.** Same disease on the LMD branch,
  found in the wild: listening mode `82` was learned as **"...Baby One M"** — a
  scrolling track title clipped to the display width — while the user had not touched
  the mode. A mode name is any FLD that does *not* end in digits inside
  `LMD_WINDOW_MS`, and an `LMD` event is no proof of a user action: the receiver
  re-broadcasts it on an input change (recorded: `SLI 10` at 28600 ms, `LMD 80` at
  28640 ms) and switches modes by itself when the source format changes. So
  `METADATA_COMMANDS` (`NJA`, `NLS`, `NLT`, `NTM`, `NFI`, `NTI`, `NAT`, `NAL`) vetoes
  the mode branch as well. Three things about that list:
  - it comes from **what the unit actually sends** during playback (`raw-dump.bin`:
    NJA 169×, NLS 45×) — this firmware never sends `NTI`/`NAT`/`NAL`, so a
    spec-derived list would have missed the case completely;
  - **text, art and time only.** The status flags of the same family (`NDS` "a device
    is present", `NST` "playing") are excluded: they say nothing about the display,
    and including `NDS` broke a test that rightly insists an unrelated broadcast must
    not block learning;
  - it fires only on the sources that behave this way (DAB, USB, NET) and only while
    they play, so everything else keeps learning passively.
- **That veto only sees the moments a source *announces* something, and the gaps are
  wider than the window.** So the transport is asked directly: while `NST` says a source
  is playing, the mode branch refuses every reading. Measured in `input-hop-capture.json`
  (AirPlay playing): the display scrolls the track title one frame every ~300 ms —
  "100% Pure Lov", "% Pure Love", " Pure Love" — and **not one of them ends in a digit**,
  so every single one is routed to the mode branch, where the trailing-volume rule that
  saves the input branch does not exist. In a mode sweep, where an `LMD` opens a window
  every few seconds, those frames land inside one; replaying the recorded titles that way
  stores a title as a mode name, which is what `tests/name-store-capture.test.ts` now
  asserts against (with a control run proving the frames are eligible). Three notes:
  - **`NST` is still not a metadata command.** It says nothing about *the display*, which
    is why it stays out of `METADATA_COMMANDS`; it answers a different question — is a
    source playing at all — and that one it answers exactly.
  - **Unknown is not "no".** `NST` is broadcast only when the transport changes, so a
    plugin that connected mid-playback has never seen one, and an unparseable value is no
    evidence either. Both leave the guard off; `runSweep` therefore queries `NST` before a
    mode sweep, and that answer arms the store through the message observer. Same lesson
    as `quietenForSweep`, which learned it the expensive way.
  - **The cost, stated: while a source plays, listening-mode names are not learned at
    all** — including by Auto-Discover. So the sweep reports `sourcePlaying`, and the PI
    says "a source was playing… pause it and run Auto-Discover again" instead of asking
    whether the receiver is switched on. The receiver reports `NST Sxx` the moment the
    input leaves the source, so the input sweep is unaffected.
- **An input change is a display change, and that veto could not see it.** With AirPlay
  playing, moving the input away makes this receiver hop back to it by itself a few
  seconds later — device-controlled, so another model may not. Mode `82` ("DTS
  Neural:X") was then renamed **"Airplay"**, because the display briefly shows the
  service name. `displayIsBusy` cannot help here twice over: the metadata stopped while
  the input was away, so its ordering rule (`ownChangeAt <= at`) hands the display to
  the newer `LMD`; and that `LMD` is the receiver's own answer to the input change, so
  it is *always* newer. The signal is the input change itself, and the two populations
  do not overlap — timed from the last input change, across every `LMD` in both
  recordings:

  | the receiver's own | the user's |
  |---|---|
  | 9, 9, 10, 13, 13, 15, 36, 40, 70, 255, 337 ms | 2410 ms (`LMD 80` → `00`, "    Stereo    ") |

  Nothing at all was measured in between, so `INPUT_ECHO_MS` (800 ms) is picked from
  the **gap** rather than as a margin around one side. 3000 ms was the first attempt and
  the standby recording refuted it: it swallowed that "Stereo", a name the passive
  learner is meant to get. The flag is set when the `LMD` arrives, not when its `FLD`
  does — by then the two are only correlated — and re-checked at the `FLD` for an input
  change that lands in between. `inputChangedAt` is recorded **before** the sweeping
  early return, since Auto-Discover changes the input twelve times and the receiver
  answers each one.
- **A second layer: a text that names the currently selected input is not a mode name.**
  Timing-independent, and it needs **exact** equality rather than `matchesSpecValue`,
  whose prefix rule would veto the mode "Game-RPG" while the `GAME` input is selected.
  Worth knowing before it is mistaken for the fix: it does **not** catch the case above.
  `specValueLabels("SLI","2D")` is `["AIPLAY"]` — a typo in the vendor workbook — and
  this unit reaches AirPlay through `SLI 2B` ("NET") anyway.
- **The name store logs, and only on change.** It logged nothing at all, so the day this
  bug was reported the plugin's log had no record of a name ever being learned. One line
  when a name is stored or replaced (`LMD 82: "DTS Neural:X" -> "Airplay"` — the line
  that answers *when*), and one deduped line for the refusals above. The metadata veto
  stays silent deliberately: it fires on every track of every stream.
- The sweep's `recordSli` had **no** format check at all — its `query("FLD")` is
  settled by the first FLD to arrive, solicited or not — and is now subject to the
  volume/tone veto. **Not to the metadata veto**, deliberately: the recorded SLI sweep
  contains 35 metadata frames because it steps onto NET/USB while they stream, so
  vetoing there would make those inputs permanently unnameable. The sweep asks the
  display a question at a moment it chose and has the majority loop behind it; passive
  learning only overhears and has to be stricter. What no format rule can fix is the tuner: with `SLI 24/33` selected the
  display genuinely shows the station ("FM 87.50MHz", "TEDDY"), so those *are* what
  the receiver reports for that input.
- **So the user gets the last word, and three slots are pre-filled.** `nameFor` resolves
  **the user's own name ▸ a pre-filled default ▸ the learned name ▸ the registry**, all
  per host. `DEFAULT_NAMES` gives `SLI 24/25/33` the names "FM", "AM" and "DAB" —
  the three the tuner case above proves no amount of sweeping can get right. Details
  worth keeping straight:
  - **A pre-fill is not a write.** It applies with nothing stored, so it works whether or
    not the editor is ever opened; the learned station name stays in the store beside it.
  - **A stored entry always beats the pre-fill, including one switched off** — that is
    how a user says "show me the station after all". `use` is stored *separately from the
    text*, so switching back and forth is not a retype, and an empty name clears the
    entry (which restores the pre-fill).
  - **`hasLearnedName` stays learned-only.** It is what the sweep counts, and a
    hand-typed name must not dress up "8 of 12 named" as the receiver's work.
  - **`seen` records every option code the receiver reports**, sweeps included, and is
    persisted alongside the names. Its whole point is the codes with *no* name: a tuner
    input never learns one, and without a record that the code exists there would be
    nothing to hang a hand-typed name on.
  - **A typed name reaches the deck through `onNamesChanged`.** A learned one only ever
    repainted because it rides on an `FLD` frame the ConnectionManager broadcasts anyway;
    a name from the PI produces no frame, hence `watchNames` (the key cyclers) and
    `rerendersOnNameChange()` (the dials).
  - Names, user names and seen codes are written in **one** patch by the store's single
    debounced writer — see the `updateGlobalSettings` doc comment for why a second writer
    for the same subject loses data.
- **The sweep measures a doubtful reading again** (`learnInputName` in `sweep.ts`).
  A trustworthy reading is taken once — the normal case, one query. Otherwise it
  re-reads, and from `MAJORITY_AT` (3) readings on the most frequent text wins, up
  to `MAX_NAME_SAMPLES` (5), `RESAMPLE_MS` (800 ms) apart. That works because the
  input readout is the **persistent** one: a transient pushes it aside for ~1.5 s,
  so three readings outlast one transient rather than all three catching it. A
  majority is stronger evidence than either check the store applies, so the winner
  is stored `{ corroborated: true }` even if it still disagrees with the spec — a
  tie stores nothing. Limitation: something rewriting the display for the *whole*
  window (a volume dial turned during a sweep) can win, and re-running Auto-Discover
  on a quiet receiver is the cure.
- **Auto-Discover against a receiver that steers itself.** The sweep's only evidence that
  its `UP` landed is that the cached value changed — and an unsolicited frame lands in the
  same cache. So a receiver that hops back to its playing network input a few seconds after
  the input leaves it *ends the sweep*: the hop is an exact `current === start`, which reads
  as a wrap. Measured against the double (`autoReturn`, hop at 60 ms): **2 steps, 2 options,
  0 named** — and before this it was reported as a clean run, so the Property Inspector asked
  whether the receiver was switched on about a receiver that was awake and playing. Three
  answers, none of which pretends the sweep can tell the two frames apart:
  - `learnInputName` re-reads the input code beside every FLD sample and drops the sample if
    it moved — that is the "name of input X stored for code Y" case, which the display's
    1-2 s code lag makes wide;
  - `runSweep` re-reads the code after each reading window and says so (`WARN … the receiver
    is moving on its own`);
  - both set `interrupted`, which rides the `done` message to the PI: *"Stopped early — the
    receiver kept changing the input by itself. Try again with playback stopped."*
  A sweep that outruns the hop (each step re-arms the receiver's timer) still completes
  normally, which is why this is a report rather than a refusal.
- **So the input sweep quietens the receiver first** (`quietenForSweep`, SLI only — the mode
  sweep never leaves the input and is untouched): `PWR` check, `NTC PAUSE`, snapshot, `AMT 01`,
  wait, walk, restore input, resume, unmute. Four things about it are load-bearing:
  - **Mute, never `MVL 00`.** `trailingNumberIsVolume` asks whether a digit-terminated readout
    ends in the *current* volume; at volume 0 that degrades to "must end in a run of zeros",
    which "Loveless 2.0" and every other `.0` boundary satisfies — setting the volume to zero
    switches off the guard for exactly the sweep that needs it. The `MVL` **query** stays and is
    not wasted: neither recorded sweep contains an `MVL` frame, so `s.volume` is `undefined` and
    that guard is dormant during sweeps today. Asking arms it.
  - **The cached `NST` is not enough on its own.** The receiver broadcasts it only when
    the transport *changes*, so a plugin that connected while the music was already
    playing has never seen one — measured on the first live sweep, which reported "not
    playing" about a source that was, paused it, and then honoured its own safe default
    by not resuming. An empty cache is a question: `NST QSTN` does answer (the hop
    capture snapshots it as `Pxx`), so ask, and only treat *no answer* as no evidence.
  - **"Was it playing?" comes from `NST`, not from `metadataAt`.** `METADATA_COMMANDS` includes
    `NLS`/`NLT`/`NFI`, which arrive when a network source is merely *browsed*: the recorded sweep
    of an **idle** receiver has 29 `NLS` + 4 `NLT` + 2 `NFI` and no `NJA`/`NTM` at all, so a
    "metadata arrived recently" heuristic reports *playing* for a silent unit — and Auto-Discover
    would start music nobody asked for. `NST` is broadcast unsolicited and the ConnectionManager
    caches every message, so `parsePlayStatus(getCached(host, "NST"))` costs nothing and cannot
    make that mistake. No `NST`, no resume.
  - **Nothing is asserted that cannot be observed.** `NTC` answers no query (confirmed on
    hardware) and `send` resolves at the write, so the pause is never checked; a failed `AMT`
    query means no mute at all (never change what you cannot put back); and in **standby** every
    one of `NTC`/`MVL`/`AMT` is swallowed while `SLI` is honoured *and powers the unit on* — so
    the receiver is woken first and put back afterwards, or the sweep would assert a mute that
    never landed and then walk the inputs at full volume.
  - **The unmute is last and the resume waits.** `NTC` addresses the *selected* network source,
    so resuming before the input is confirmed back talks to the wrong one and re-creates the hop;
    and if the resume fails, a receiver left silent reads as broken hardware while a source left
    paused is one button.

- **What the hop actually looks like, measured** (`npm run capture:hop` →
  `tests/fixtures/input-hop-capture.json`, taken with AirPlay playing). Two runs, one input
  step and two quick ones:

  | | one step | two quick steps |
  |---|---|---|
  | our `SLI` landed | 1128 ms (`29` USB) | 1545 ms (`2E` BT AUDIO) |
  | receiver hopped back to `2B` | 9545 ms (**+8.4 s**) | 9404 ms (**+7.9 s**) |
  | its own `LMD 82` after the hop | +10 ms | **+780 ms** |
  | `FLD "   AirPlay    "` | +28 ms | +790 ms |
  | `NST` play again | +606 ms | +1406 ms |
  | volume | `MVL 00` +2291 ms | `MVL 0A` +3107 ms, then `MVL 00` +3182 ms |

  Three things fell out of it, and two of them changed the code:
  - **`INPUT_ECHO_MS` was nearly too small.** Every earlier sample of the receiver's own
    `LMD` was under 340 ms; this recording caught one at **780 ms**, twenty milliseconds
    inside the 800 ms window. Widened to **1500 ms** — still clear of the 2410 ms
    deliberate mode change, but now sitting in the middle of the gap instead of at the
    edge of what had been seen. `tests/name-store-capture.test.ts` reads the worst gap out
    of the fixture, so a slower receiver fails the test rather than silently disarming the
    guard.
  - **At volume 0 this receiver prints `Min`, not a number**: `"NET        Min"`,
    `"BT AUDIO   Min"`, `"Volume     Min"`. That is the measurement that settles the
    mute-versus-`MVL 00` question for good — with the volume at zero the input readout
    stops ending in digits, `endsWithVolume` fails, and every readout would be routed to
    the *mode* branch instead. A sweep that set the volume to 0 could not name anything.
  - **The volume drop is not the input change.** It lands ~1.7 s after `NST` reports
    playing again, in both runs, and the second run shows the receiver first restoring its
    own level (`MVL 0A`) and something overriding it **75 ms later** (`MVL 00`). That is
    the AirPlay sender pushing its own volume as the session re-attaches — the plugin has
    no absolute volume set anywhere in its code.

  **The premise — that a paused source stops the hop — is device knowledge, not measured here.**
  It is modelled in the double (`autoReturn` honours `NTC PAUSE`), and the other kind of receiver
  is modelled too (`autoReturn.ignoresPause`), because the detect-and-report path above is what
  is left if the premise turns out to be false. A live probe settles it in 30 seconds: pause,
  move the input, watch.
- **`corroborated` may excuse a busy display; it may not excuse the volume rule.** A majority
  establishes *which text* was on the display, never that the text is an input readout. A
  frozen scrolling title reads identically three times running and wins a majority by
  definition — measured, it stored "at is Love (" through that path while every other guard
  was in place. And a **rejected** reading no longer votes at all: three identical rejects
  used to reach `MAJORITY_AT` and come back as `corroborated`, which is the escalation itself.
- **What the sweep logs, and why it is at INFO.** A sweep is rare, explicitly asked for and
  disruptive, so one line per step is proportionate — and it is the only record of the path
  the run actually took. Every termination now says which of the four it was; before, all
  four were silent and the `done` line read identically for a complete run and a truncated
  one. **The disrupted run used to write fewer lines than the healthy one.**
- **`EISCP_DEBUG=1` did nothing on a release build, and `log.debug` is unreachable there.**
  The SDK builds the plugin logger with `minimumLevel: isDebugMode() ? "trace" : "debug"`,
  `isDebugMode()` is true only under `--inspect` (i.e. only `npm run watch`), and
  `Logger.setLevel` does not clamp an out-of-range level — it **resets to `"info"`**. So
  asking for `"trace"` off the watch loop silently gave INFO. `plugin.ts` now asks for
  `"debug"` (and honours `EISCP_LOG_LEVEL`), and anything that has to be visible in a shipped
  build belongs at INFO. Careful with root-level `"debug"`: `connection-manager` logs one line
  per decoded frame there, i.e. ~1800/s during a cover transfer.
- **"A tie stores nothing" was not true, and it is the other half of "at is Love (".**
  The sampling loop stored *every* reading it took and then logged "leaving it unnamed".
  A scrolling title reads differently each time, so no majority can ever emerge — and
  the last sample stayed in the store, from a sweep that reported nothing. Samples are
  now taken `{ tentative: true }`: the outcome is reported, and a reading the spec does
  not recognise is not stored until a majority corroborates it. An honest relabel
  ("BT AUDIO") is unaffected, because a persistent display wins its majority.
- **What counts as doubtful comes out of the protocol spec, not out of guesses.**
  `specValueLabels` / `matchesSpecValue` (`command-registry.ts`) read the labels
  from the generated registry — the *description* is the useful field, since
  `SLI 10` is `name: "dvd"` but `description: "sets DVD, BD/DVD"`, and "BD/DVD" is
  exactly what the panel shows. Measured against the real unit it accepts nine of
  twelve inputs outright (including "CBL/SAT" for "CBL, SAT" and "FM 87.50MHz" for
  "FM") and flags three: the corrupted name, the DAB input showing a station, and
  one honest relabel ("BT AUDIO" where the spec says "BLUETOOTH"). Two of three
  flags are worth a second look and the third costs one reading — which is why a
  mismatch **never vetoes**, it only asks for corroboration. `recordSli` returns
  `doubtful` in that case and still stores the name.
- **`npm run capture:hop`** (`scripts/capture-input-hop.ts`) records what the receiver
  does *on its own* when the input is taken away from a playing network source: the hop
  back, the mode it announces with it, the display text, and any volume it changes
  without being asked. Two runs (one input step, then two quickly, to catch the race)
  with a 25 s watch each. State-changing, so it snapshots power/input/volume/mute,
  restores them, and refuses to run without `EISCP_ALLOW_STATE_CHANGES=1`. Cover-art
  frames are folded into one entry per run (`collapseArt`) — 1909 of the 2199 frames
  were `NJA`, and left expanded the fixture was eight times larger than every other
  capture while proving nothing extra.
- **`npm run capture:standby`** (`scripts/capture-standby-behaviour.ts`) measures
  what a set does in standby versus awake, as `query — set — wait — query`, so
  "the receiver ignored it" is observed rather than assumed. Also state-changing
  (`EISCP_ALLOW_STATE_CHANGES=1`, snapshot/restore, volume hard-capped at 2, and
  the unit is held at that volume while awake). It re-establishes the power state
  **before every probe** — the first version did not, and one `SLI` set woke the
  unit and silently turned the rest of the "standby" phase into an awake one.
- `tests/standby-capture.test.ts` asserts the recording itself (so the hardware
  truth is executable, and a re-capture of a differently-behaving device fails
  loudly) and then requires the mock's synthetic standby model to reproduce it.
