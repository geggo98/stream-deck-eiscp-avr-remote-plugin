# Security invariants

Rules for code that parses unauthenticated LAN traffic: bounds, buffers, escaping, encoding, ReDoS, foreign image data, koffi, and Property Inspector text. Read it before you change anything that reads from the network, decodes images or loads native code.

## Security invariants

The plugin parses unauthenticated LAN traffic, so the network-facing code carries
invariants that are easy to undo by accident. `SECURITY.md` has the threat model
and `docs/security-review-2026-07.md` the full findings; the load-bearing rules:

- **Bound anything that comes off the wire.** `MAX_FRAME_BYTES` (protocol),
  `MAX_RECEIVE_BUFFER_BYTES` (transport), device/datagram caps (discovery), name
  and entry caps (`name-store`). Exceeding a limit tears the connection down —
  fail loudly, never grow quietly.
- **`ReceiveBuffer` is the only accumulator.** Do not reintroduce
  `Buffer.concat([buffer, chunk])` per `data` event (quadratic) or hand out
  `subarray` views of it (they pin the whole allocation).
- **Untrusted text is escaped or clamped at every output.** `truncateForLog` for
  logs; the sanitisers in `discover.ts` and `name-store.ts` for anything rendered
  or persisted. ASCII decoding masks the high bit rather than rejecting, so
  control bytes genuinely arrive.
- **`encodePacket` is the outbound validation boundary** (3-char command,
  printable bounded parameter). A parameter containing CR would smuggle a second
  ISCP command into one frame.
- **Regexes over wire data must be linear.** Anchored trailing-run patterns
  backtrack quadratically; `stripTerminators` was a real ReDoS found by fuzzing.
- **The plugin is the delivery path for foreign image data into a native decoder it
  does not own.** Cover bytes go to Stream Deck as a `data:image/jpeg` URI and are
  decoded there by Qt; a receiver on the LAN only has to announce a cover to reach it.
  `stripJpegMetadata` removes APP0–APP15 on receipt (both the inline and the HTTP path,
  so the content hashes still match) — the cheapest step of the staged answer in
  `SECURITY.md`. **COM is kept deliberately**: no structure to misparse, and it is where
  benign bulk lives — the anonymised capture fixture pads its covers to the recorded
  lengths with COM segments, and stripping those collapsed two recorded transfers into
  one 141-byte image.
- **Decoding cover pixels stays in our own bounded code.** See the note on
  `image-luma.ts` in `now-playing-and-cover-art.md` for why a dependency was rejected and why a worker thread would
  not have helped.
- **`Nodejs.Debug` must be absent in a release manifest** — not `"disabled"`; see
  the "Debug mode" note in `important-notes.md`.
- **PI text needs an explicit colour, and that goes for every plain element, not
  just hints.** Plain text in a Property Inspector inherits black, which is
  invisible on the dark panel; sdpi-components themes only its own components.
  Use the shared `.pi-hint` / `.pi-warn` / `.pi-names-header` classes in
  `ui/eiscp-pi.css` and never dim hints with `opacity`. A hand-rolled
  `class="sdpi-item-label"` does **not** help — that class is markup sdpi styles
  inside its own shadow DOM, so a `<div>` wearing it outside is unstyled black,
  which is how the name editor's headings shipped unreadable. The *font* inherits
  the same way: the webview default is Times New Roman, so `eiscp-pi.css` states
  sdpi's own stack on `body` — their components keep their shadow-DOM rule.
- **The manual-IP escape hatch must not depend on the plugin.** The Device IP
  dropdown is filled by a plugin round-trip; if the plugin is down the PI still
  has to let the user type an address (`renderDeviceIp`'s watchdog and "Enter IP
  manually" button).
- **New fuzz findings go into `tests/fixtures/fuzz-corpus.json`**, not just a fix.
- **koffi is reached only through the crash marker and only lazily — never a static
  import.** It is native code inside the plugin process, so a crash in it kills the
  process with no log line. `native-linux.ts` requires it by absolute path inside
  `guardedNative`, and only on Linux in a non-`system` mode; `system` mode must start
  without the `native/` directory at all. A static `import`/`require` would load the
  native module on every platform at start-up, outside the marker.
  `tests/bundle-artifact.test.ts` fails on any static, side-effect or by-name dynamic
  import of `koffi` in the bundle, and runs a copy of the bundle without `native/koffi`
  to prove `system` mode never mentions it. See `network-interface-binding.md`.
