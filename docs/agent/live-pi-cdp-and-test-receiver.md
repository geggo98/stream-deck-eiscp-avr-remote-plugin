# Live Property Inspector testing and the test receiver

How to drive the live Property Inspector through Chrome DevTools Protocol and how to test against the real VSX-S520D, including its timing and quirks. Read it before you run a script or test against real hardware or debug a PI in the Stream Deck app.

## Testing the live Property Inspector (CDP)

Stream Deck exposes Chrome DevTools Protocol at `http://127.0.0.1:23654`;
`…/json/list` lists the open PI webview. This endpoint belongs to the **Stream
Deck app** (it is the app process that listens on 23654) and is independent of
the plugin's `Nodejs.Debug` setting — PI debugging keeps working with debug mode
off. `Nodejs.Debug: "enabled"` is a different thing: it adds
`--inspect=127.0.0.1:<port>` to the *plugin's* Node process, which is why it
must not ship. Attach a
CDP browser (e.g. the `web-browser` skill, `connect 23654`) to inspect and
drive the live PI. The webview title depends on the PI HTML:
"eISCP Settings" (`dedicated.html`, `discover.html`), "eISCP Button Settings"
(`eiscp-button.html`), "eISCP Dial Settings" (`eiscp-dial.html`,
`dial-press.html`, `dial-discover.html`), "eISCP Dial Indicator Settings",
"eISCP Toggle Settings", "Transport Settings" (`transport.html`). Caveats:

- The PI webview exists **only while its action is selected**; a plugin restart
  closes it.
- PI HTML/JS edits (`*.sdPlugin/ui/`) take effect on a PI reload — no build needed.
  Plugin (`src/`) changes need `npm run build` then
  `npx streamdeck restart de.schwetschke.sd.eiscp-avr-remote`.

## Live test receiver

A real Pioneer **VSX-S520D** is on the LAN at `10.2.0.32` (also the dev CLI's
default host; the plugin itself has no default IP). Verify wire behaviour with
the maintained CLI (`npm run eiscp -- state` / `mute toggle` / `mode STEREO`),
not ad-hoc `createClient` scripts that `send()` then `query()` — those race and
give false negatives (state events lag a set by ~1.5 s; poll instead). The
hardware suite (`EISCP_TEST_HOST=10.2.0.32 npm run test:eiscp:integration`)
snapshots the receiver state, powers it on when needed, and restores
everything afterwards. Device quirks worth knowing:

- Ignores `DIR` (Direct) and `SPA`/`SPB` — queries to them time out; use
  `LMD` listening modes instead.
- Keeps only **one eISCP connection**: a second connect makes it drop the
  first. Never hold two connections in tests. Since the power-state heartbeat
  arrived this bites harder: the plugin now reconnects on its own after ~5 s
  (measured), so it takes the connection back from a CLI or capture script
  instead of staying idle. Stop the plugin, do not just hope it is quiet.
- Selecting the TUNER input (`SLI 26`) makes it report the active band
  (FM = `24` / AM = `25`), never `26` itself.
- **In network standby it answers every query but drops sets in silence** — no
  echo, no state change, nothing on the display. Measured, with one exception:
  `SLI` (input selection) *powers the unit on* and is applied, which is why it
  and `PWR` are the `STANDBY_HONOURED_COMMANDS`. A query after the set is the
  only way to tell; the write itself succeeds either way.
  (`tests/fixtures/standby-behaviour-capture.json`, `npm run capture:standby`.)
- Right after a power-on `LMD` reads `N/A` for a moment, and setting `MVL`
  auto-unmutes (`!1AMT00` arrives before the `!1MVL..` echo).
- **Its timing is not deterministic, and that is not noise — it is the reason the
  sweep polls instead of waiting a fixed delay.** Measured across the captured sweep
  steps (`tests/fixtures/name-discovery-capture.json`):
  - `SLI` codes arrive **1103–2044 ms** after `UP` — a 1.9× spread, and the worst case
    already eats 68 % of `MAX_WAIT_MS` (3000 ms). Anything slower is indistinguishable
    from "the value did not change".
  - `LMD` codes arrive in **76–205 ms** — an order of magnitude faster, same command
    shape — while their *names* lag 46–436 ms.
  - One `LMD UP` was **never answered at all**, which is why the recorded sweep is 9
    steps over 8 modes.
  - For `SLI` the display name arrives ~50 ms after `UP` while the code takes 1–2 s, so
    the name leads its code by a factor of 20–40. That is the mis-pairing the passive
    learner cannot avoid and the reason the sweep queries `FLD` explicitly.

  Consequence for tests: assert *relationships* and values read out of the fixture, not
  counts typed in by hand — a re-capture may legitimately produce different totals.
