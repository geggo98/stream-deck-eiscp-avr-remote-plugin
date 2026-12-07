# Important notes and the Generated-files rule

Project-wide facts and pitfalls: plugin ID, Node and debug-mode rules, logging, text decoding, global-settings funnel, toolchain pins, and why generated files hold only generated content. Read it before you touch the manifest, global settings, logging, the build toolchain or generated code.

## Important Notes

- **Plugin ID:** `de.schwetschke.sd.eiscp-avr-remote`
- **Node.js requirement:** Plugin targets the Node.js 24 runtime (manifest `Nodejs.Version` 24), which needs Stream Deck 7.1+ (`Software.MinimumVersion` 7.1); dev env also uses Node 24
- **Debug mode:** the `Nodejs.Debug` key is **absent** from the committed
  manifest and from everything `npm run build` produces. `"enabled"` opens a Node
  inspector port (local code execution into the plugin process) and flips the SDK
  to TRACE, so it must never ship. **Do not write `"disabled"`** — Stream Deck
  then refuses to launch the plugin at all: the process exits with code 1 before
  any JS runs, so nothing lands in the plugin's own log and it just looks dead
  (the app log says `Process stopped (unexpected): code=0x00000001`, then
  eventually `Plugin is unstable an was disabled`). `npm run watch` adds
  `"enabled"` for the dev loop (`sync-manifest-version.ts --debug`);
  `npm run build` removes the key again. `npm run verify:manifest` gates
  `npm run pack` and CI, and a pre-commit hook (`forbid-debug-manifest` in
  `devenv.nix`) blocks committing the key in any form.
- **A plugin that will not start:** check
  `~/Library/Logs/ElgatoStreamDeck/StreamDeck.log` for
  `[de.schwetschke.sd.eiscp-avr-remote]`. An empty plugin log plus exit code 1
  there means the failure is before the SDK logger loads — usually the manifest,
  not the code. Once Stream Deck has marked the plugin unstable it stops
  launching it, and `npx streamdeck restart` will not clear that; restart the
  Stream Deck app.
- **Build output ignored:** `*.sdPlugin/bin` is gitignored, plugin source is tracked
- **Logging:** "info" by default; set `EISCP_DEBUG` to get "trace" (see
  `plugin.ts`). TRACE dumps every WebSocket frame, i.e. full settings objects,
  LAN IPs and the learned-name map, into the plugin's log files. With music playing
  it also means ~1 800 cover-art frames per second reaching the log path, so never
  log a metadata payload — only counts, sizes and a truncated hash.
- **Inbound text is decoded as UTF-8, not ASCII.** Node's `"ascii"` decoder *masks*
  the high bit instead of rejecting it, so every byte ≥ 0x80 silently became a
  different, plausible letter ("Björk" → "BjC6rk"). The spec declares the
  text-carrying commands as "64 Unicode letters [UTF-8 encoded]". Three decode sites
  share the rule (`decodePacket`, the raw-ISCP path in `transport.ts`, and the `FLD`
  hex payload); pure-ASCII payloads decode byte-identically, which is why the switch
  moved no existing test. `sanitiseDeviceText` (`device-text.ts`) is the single
  sanitising boundary and filters C0/DEL rather than "non-ASCII" — an ASCII-only
  filter would delete exactly what that fix preserves.
- **No default device IP:** `resolveDeviceIp` returns `undefined` when neither
  the action settings nor the global settings carry an IP; actions then show
  "No IP" / alert and send nothing. There is deliberately no baked-in fallback.
  The *last used* receiver is remembered (`GlobalSettings.lastDevice`, written by
  `rememberDevice` when an action binds to an IP it chose itself) and pre-fills a
  freshly added action — but only into **that action's own** `deviceIp`
  (`deviceIpToAdopt` / `EiscpActionBase.syncDeviceMemory`), so the dropdown shows
  what the action actually steers. Adoption happens only while both `deviceIp`
  and `customIp` are `undefined` ("never touched"); a deliberately emptied
  selection is `""` and stays empty. The plugin-wide `deviceIp` fallback that
  `resolveDeviceIp` still honours is read-only — nothing writes it.
- **Global settings are one shared object — write them only through
  `updateGlobalSettings`** (`eiscp-base.ts`). `names` (learned names) and
  `lastDevice` live side by side, so every writer merges over the others' values,
  and both ways of getting that merge wrong have already destroyed data:
  - Writing **before the initial load** persists a snapshot with everything else
    missing. The cache is empty until `getGlobalSettings()` resolves, which is
    after `connect()`, i.e. after the first action binds. This wiped a real
    user's learned-name map. Hence the gate, which `plugin.ts` opens **only on a
    successful load** — if we could not read the settings we must not replace
    them.
  - Writing over `getCachedGlobalSettings()` **without putting the result back**
    leaves the next writer merging over a superseded snapshot. Stream Deck does
    not echo the plugin's own `setGlobalSettings` back as
    `didReceiveGlobalSettings`, so nothing else refreshes that cache during a
    session: `name-store.persist()` wrote `names`, and the next `lastDevice`
    write then rolled the session's learned names back.

  The funnel closes both: it waits for the gate, serialises all writers against
  each other, applies the patch to the live cache and updates the cache *before*
  the round trip. `tests/global-settings.test.ts` asserts the semantics **and**
  greps `src/` to keep `plugin.ts` the only direct `setGlobalSettings` caller.
  Readers use the bounded `waitForGlobalSettings()`, so a failed load costs a
  pre-fill, not the bind.
- **Never call `action.getSettings()` to service a PI request.** It is a
  WebSocket round trip whose `didReceiveSettings` reply also reaches the action's
  own handler, so merely opening a PI would re-enter `onDidReceiveSettings` and
  re-bind. Actions record what they already have
  (`rememberActionSettings`/`getRememberedActionSettings`, cleared on
  `onWillDisappear`) and the Device IP handler pins from that.
- **Adapter layer must not import `@elgato/streamdeck`:** importing the SDK
  rotates its log files as a module side effect, which races between parallel
  test processes. `src/adapter/**` logs via `src/adapter/logging.ts`
  (`scopedLogger`); the plugin entry point injects the SDK logger. The same
  rule applies to test files: keep them free of transitive SDK imports (the
  SDK-free extractions `pi-device-list.ts`, `sweep.ts`, `device-tracker.ts`
  exist for exactly this).
- **Typecheck surface:** `npm run typecheck` uses `tsconfig.typecheck.json`
  (src + tests + scripts); the build's `tsconfig.json` covers src only.
- **Toolchain pins:** `typescript` stays on **6.x** and Dependabot is told to skip its
  majors. TypeScript 7 type-checks this project cleanly and every test passes under
  it — and the build still breaks, because typescript@7 exports no compiler API from
  its package root (only `./unstable/*`) while `@rollup/plugin-typescript`
  destructures `ModuleKind` from a bare import at module scope. Two consequences
  worth remembering: **a green `npm run typecheck` says nothing about a compiler
  bump** — only `npm run build` does — and 6.0.3 is the last 6.x, so this pin sits on
  a closed line. The removal conditions are written where the rule is
  (`.github/dependabot.yml`). The way out, if it ever gets urgent, is moving the
  bundle step off the compiler API. Four routes were built and measured —
  **`docs/bundler-analysis-2026-07.md`** has the numbers, the two footguns and the
  recommendation. What separates them is **which transpiler**, because the emit
  semantics are the risk:
  - **esbuild lineage preserves them** — `rollup-plugin-esbuild` (10 changed lines,
    bundle 1.75 % *smaller*), plain `esbuild` (−9 %), and `bun build` (build ~100×
    faster) all emit standard two-argument decorators and `define` class fields,
    verified by runtime probe against `tsc`, and all three build byte-identically
    under typescript 6 and 7.
  - **oxc and swc do not.** Vite 8 transpiles with oxc, which has no TC39
    standard-decorator transform at all: its default output is raw `@action(…) class`
    syntax that Node cannot parse, emitted with exit code 0 and no warning, and its
    only knob (`decorator.legacy`) gives one-argument calls with no context object.
    Every swc variant does the same. That would break the 27 `@action` classes at
    runtime, and **no test would notice** — nothing here ever looks at the bundle.
  - Leaving Rollup costs more than the config: it tree-shakes `zod`'s locale barrel
    (`export * as locales`, 114 KB) and `to-json-schema`, which esbuild-style DCE
    cannot drop — the bun bundle is +103 % and plain esbuild needs a `sideEffects`
    override keyed to `@elgato/utils`' internal file paths to avoid 2.19×.

  `tests/bundle-artifact.test.ts` guards the part that no other test could see: the
  built bundle parses, carries the standard decorator context, and gets far enough to
  register every action. Note what it had to work around — `registerAction` throws
  for a UUID missing from the manifest, but the plugin's `uncaughtException` net
  swallows that and **still exits 0**, so the exit code is not a signal; the log line
  `passive name discovery registered` is, because `plugin.ts` only reaches it after
  every registration. One of its four cases exists solely to prove the others can
  fail.
### Generated files contain only generated content

`specValueLabels`/`matchesSpecValue` used to sit at the end of the *generated*
`command-registry.ts`. Any `npm run generate` deleted them silently; it surfaced only
when the build failed on a missing export. They now live in `spec-labels.ts`, and
`tests/command-registry.test.ts` asserts the generated file exports exactly the ten
symbols the generator emits.
