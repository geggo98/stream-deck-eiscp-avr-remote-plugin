# Security

## Reporting a vulnerability

Please report security issues privately to **stefan@schwetschke.de** rather than
opening a public issue. You will get an acknowledgement as soon as possible.

## Threat model

The plugin is a network client for unauthenticated LAN traffic: eISCP frames over
TCP from an AV receiver, and UDP discovery responses from anything that answers.

| Actor | Access |
|---|---|
| Any host on the LAN | UDP to the discovery socket; mDNS advertisements |
| A compromised receiver, or a MITM on the plugin↔receiver path | Full control of the TCP byte stream |
| Whoever controls the Property Inspector's script source | Arbitrary script in the PI webview |
| Any local process on the machine | The plugin's Node inspector port, when debug mode is on |

No actor reaches credentials — eISCP is unauthenticated by design and the plugin
holds no secrets. What is worth protecting is the availability of the plugin
process (it dies, every button on the deck stops working), the integrity of the
persisted settings, control over where the plugin opens connections, and the
contents of the log files (LAN topology and usage patterns in plaintext, in files
that get attached to bug reports).

The consequences for code: bound everything that comes off the wire, treat
device-supplied text as untrusted right through to rendering, never let a peer
decide how much memory or CPU to spend, and fail loudly rather than quietly.

## Cover art: a native decoder we do not own

Album art is the one thing the plugin forwards rather than parses. The bytes arrive
from the receiver (inline over eISCP, or from its own web server) and are handed to
Stream Deck as a `data:image/jpeg;base64,…` URI inside a composed SVG, where **Qt**
decodes them. That decoder is native, outside this project, and reachable by anything
on the LAN that can announce a cover — so if an image-decoding vulnerability is ever
published for Qt or the Stream Deck app, **this plugin is the delivery path**.

Nothing about that is hypothetical enough to leave undocumented, so the staged answer
is written down here in advance. Each step stands on its own and can be shipped
without the ones after it:

1. **Strip what nobody reads.** `stripJpegMetadata` (`src/adapter/eiscp/jacket-art.ts`)
   removes APP0–APP15 — EXIF, ICC, XMP, embedded thumbnails — on receipt, on both the
   inline and the HTTP path so their content hashes still match. **Done.** COM is kept
   on purpose: it has no structure to misparse, and it is where harmless bulk lives.
2. **Narrow what is accepted.** The container already comes from the magic bytes rather
   than the peer's claim. Under pressure this can tighten to baseline JPEG only, using
   the SOF marker `image-luma.ts` reads anyway.
3. **Re-encode, so Stream Deck only sees bytes we produced.** Decode with a
   WebAssembly codec (`@jsquash/jpeg`, mozjpeg) — WASM's linear memory is a real
   sandbox, unlike a worker thread — scale to the 144 px key size, and emit PNG via
   `node:zlib`, which needs no further dependency. This removes the foreign bytes from
   the pipeline entirely and shrinks the payload as a side effect.
4. **A way out without an update.** A global "do not display cover art" switch, so
   users can react before a release is available.

Related, and a different question: the plugin also reads cover *pixels* itself — to pick a
colour for the progress ring, and to place the touch strip's crop clear of anybody's face.
That decoder is our own (`src/actions/image-luma.ts`), deliberately. The obvious dependency, `jpeg-js`, last shipped in June 2022 and carries
CVE-2022-25851 (infinite loop, CVSS 7.5) and CVE-2020-8175 (unbounded resource use) —
both **denial of service, not remote code execution**, which is the general shape of the
risk in a pure-JavaScript parser: it cannot corrupt memory. So the mitigations that
matter are caps and a `try/catch`, both of which are cheaper than operating someone
else's unmaintained parser safely. It is bounded by construction and answers `undefined`
for anything it does not fully understand.

It no longer reads *only* DC coefficients: the face-aware crop needs to see eyes, and a
block average is exactly the resolution at which eyes disappear, so the lowest 4×4
coefficients of each block are now kept and inverse-transformed into a half-resolution
picture. That widens what is parsed, not what can go wrong with it — the AC coefficients
were already being decoded to reach the next block, so this is a store rather than new
parsing; the extra output is capped (`MAX_DETAIL_SAMPLES`); and it stays inside the same
`try/catch`, in JavaScript, where the worst case is still a wrong picture or an exception.
The face detector on top of it (`src/actions/face-cascade.ts`) allocates nothing per
window, does not recurse, and stops after `MAX_WINDOWS` however large the image claims to
be.

## Review history

- **2026-07-25 — first application-level review.**
  [`docs/security-review-2026-07.md`](docs/security-review-2026-07.md): threat
  model, scope (what ships and what does not), 16 findings with their fixes, and
  the two defects that fuzzing found after the manual pass had cleared the same
  code.

## Fuzzing

Parser and socket-level fuzzing for the network-facing code, with no added
dependency: a seeded PRNG plus structure-aware generators
(`tests/helpers/fuzz.ts`).

```bash
npm test                                          # short fixed-seed pass, part of CI
npm run test:fuzz                                 # the fuzz files on their own
FUZZ_ITERATIONS=200000 npm run test:fuzz          # a long local run
FUZZ_SEED=1234 npm run test:fuzz                  # replay a reported failure
```

`npm test` uses a fixed seed and a small budget, so pull requests cannot go flaky.
`.github/workflows/fuzz.yml` runs nightly (and on demand) with a fresh random seed
and a large budget, and uploads the seed plus corpus when it fails. Every failure
prints the command that reproduces it.

When a fuzzer finds something, add the input to
`tests/fixtures/fuzz-corpus.json` with a note on what it broke.
`tests/fuzz-corpus.test.ts` replays the corpus deterministically as part of the
normal suite, so the finding no longer depends on the fuzzer generating it again.

## Dependency scanning

Dependencies are scanned with [osv-scanner](https://google.github.io/osv-scanner/)
(pinned in `devenv.nix`, so the same scan runs locally and in CI):

```bash
npm run scan        # vulnerabilities + license report
npm run scan:vulns  # vulnerabilities only (used as the CI gate)
```

The scan covers `package-lock.json` (the npm tree). It does **not** cover
`streamdeck_manifest.deno.lock`: osv-scanner has no Deno-lockfile extractor. That
file only locks dev-time manifest-generation tooling (`ajv`, `@std/*`) and is not
shipped in the packed plugin.

Advisories that the scan deliberately ignores are listed in `osv-scanner.toml`; see
"Accepted advisories" below.

## Vendored Property Inspector dependency

The Property Inspectors used to load `sdpi-components.js` from
`https://sdpi-components.dev` at PI-open time, with no Subresource Integrity and
no Content Security Policy. A PI webview has full access to
`SDPIComponents.streamDeckClient`, so anyone able to alter that response — the
domain, a hijacked DNS answer, or any TLS-terminating position — could execute
arbitrary script in the PI, write any action setting (including the device IP and
custom command parameters), and read back all global settings. The bundle is
therefore vendored:

| | |
|---|---|
| File | `de.schwetschke.sd.eiscp-avr-remote.sdPlugin/ui/vendor/sdpi-components.js` |
| Source | `https://sdpi-components.dev/releases/v4/sdpi-components.js` |
| Version | v4.0.1 |
| Size | 55823 bytes |
| SHA-256 | `f6c0dfd2ed68e18084b9952842b86e3850cf837d674704700c2a0718e0a24f6b` |

Verify the vendored copy with:

```bash
shasum -a 256 de.schwetschke.sd.eiscp-avr-remote.sdPlugin/ui/vendor/sdpi-components.js
```

**Updating it** (we no longer receive upstream fixes automatically — that is the
deliberate trade-off):

1. Download the new release and diff it against the vendored copy.
2. Confirm it stays self-contained: no `fetch`/`XMLHttpRequest`/`Worker`, no
   `eval`/`new Function`, and no external hosts. The 4.0.1 bundle satisfies all
   of these.
3. Replace the file, update the version/size/SHA-256 above.
4. Open one PI of every kind and confirm the **Device IP dropdown and the
   dynamic parameter selects still populate** — that is the regression that the
   `sdpi-select` upgrade-order behaviour documented in CLAUDE.md causes.

Each PI also carries a Content Security Policy:

```
default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline';
img-src 'self' data:; font-src 'self'; connect-src ws://127.0.0.1:* ws://localhost:*
```

`script-src` names no host and no scheme, so a remote bundle still cannot be loaded at
all. It no longer refuses inline script, though. Until 2026-12-06 it was
`script-src 'self'`, and a check against a `file://` origin (PIs are loaded as `file://`
documents) showed local scripts running and inline scripts refused.

**Why `'unsafe-inline'`.** OpenDeck, the open-source host that runs the plugin on Linux,
appends an inline `<script>` shim to every PI page it serves; the shim is what connects
the PI to OpenDeck. Measured on 2026-12-06 with OpenDeck 2.14.3: under `script-src 'self'`
the PI never opened its WebSocket, and with `'unsafe-inline'` added it registered at once.
A hash or nonce would allow only that shim. But the shim's text is OpenDeck's and can
change with any release, so the user decided on 2026-12-06 to allow inline script on all
PI pages.

**What that costs.** The CSP no longer stops script that an attacker manages to inject
into a PI page. The remaining defence is how the PIs render: every string that came off
the network goes into the DOM through text APIs (`textContent`, `createElement`), and
`innerHTML` builds only static markup from the page's own code (see "Property Inspector
(PI) notes" in `CLAUDE.md`). Keep it that way: with this policy, one `innerHTML` that
carries receiver text can run script in the PI.

Each PI's init block still lives in `ui/init/<pi-name>.js` rather than inline. There is
no reason to undo that, and it keeps the pages working if the strict policy is ever
restored. `style-src` needs `'unsafe-inline'` because Lit falls back to injecting
a `<style>` element when constructable stylesheets are unavailable, and
`connect-src` must permit the loopback WebSocket the PI uses to talk to Stream
Deck.

## Frozen third-party data: the face cascade

The face detector's training data is not code and is not ours. It is treated the same way
as the vendored Property Inspector bundle above — checked in, hashed, and derived by a
generator rather than fetched at build time, so a build is reproducible and this question
has an answer:

| | |
|---|---|
| File | `src/actions/generated/face-cascade.ts` (generated) |
| Source | `https://raw.githubusercontent.com/opencv/opencv/4.x/data/lbpcascades/lbpcascade_frontalface.xml` |
| SHA-256 of the source | `6f5f20091b0d20311c929bcd8c927074e50bd0ac6424321016c679f43cf5ebcf` |
| Size | 50.6 KB of XML in, 19.9 KB of TypeScript out |
| Licence | Apache-2.0 — the file carries no notice of its own, so OpenCV's repository licence applies |

Regenerate with `npm run generate:cascade` (or `-- ./local-copy.xml`). The generator
records the source and hash in the generated file's header, and reproduces a per-file
licence notice verbatim when there is one — `lbpcascade_frontalface_improved.xml` carries
a three-clause BSD notice, this one does not, and it checks rather than assuming.

**`pico.js` was rejected on licence grounds**, not on technical ones: the repository
states no licence at all (`license: null` from the GitHub API) and does not even contain
the cascade its examples load.

Nothing is loaded at runtime and no network access is involved once generated.

## License posture

All bundled and dev dependencies use permissive licenses
(MIT, ISC, Apache-2.0, BSD-2-Clause, BSD-3-Clause, BlueOak-1.0.0, 0BSD). No
copyleft (GPL/LGPL/AGPL) licenses are present. The plugin itself is MIT (see
`LICENSE`).

## Advisory history

### 2026-05-31 — initial hardening (19 advisories cleared)

A baseline `osv-scanner` run reported 19 advisories (12 high, 7 medium), all in
build/dev tooling except `ws` (a transitive runtime dependency of
`@elgato/streamdeck`). All were resolved by updating — no version pins were
required:

- 17 were fixed within existing version ranges via `npm audit fix`
  (`ajv`, `brace-expansion`, `fast-uri`, `lodash`, `minimatch`, `picomatch`,
  `rollup`, `tar`, `ws`, `yaml`).
- The remaining 2 (`serialize-javascript`,
  [GHSA-5c6j-r48x-rmvq](https://github.com/advisories/GHSA-5c6j-r48x-rmvq),
  [GHSA-qj8w-gfj5-8c6v](https://github.com/advisories/GHSA-qj8w-gfj5-8c6v)) came
  in transitively through `@rollup/plugin-terser@0.4.4`, which pinned a
  vulnerable `serialize-javascript`. Fixed by upgrading the dev dependency
  `@rollup/plugin-terser` `^0.4.4 → ^1.0.0`.

Post-remediation: `npm run scan:vulns` reports no issues.

## Pinned dependency overrides

### `brace-expansion` → `^5.0.12`

Pulled in transitively by `minimatch` (dev-only), which requires `^2.0.1`.

- [GHSA-3jxr-9vmj-r5cp](https://github.com/advisories/GHSA-3jxr-9vmj-r5cp) (7.7)
  — fixed in 2.1.2, reachable in range.
- [GHSA-mh99-v99m-4gvg](https://github.com/advisories/GHSA-mh99-v99m-4gvg) (7.5)
  — fixed only in 5.0.8, i.e. past `minimatch`'s range, so an override is the only
  way to clear it without waiting for `minimatch` to move.

The override was `^5.0.8` until 2026-12-06. On that day osv-scanner reported three
newer advisories against the resolved 5.0.9:
[GHSA-6j4f-fj2g-mc7p](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p) (fixed in
5.0.10), [GHSA-q2hr-2g5m-vwhr](https://github.com/advisories/GHSA-q2hr-2g5m-vwhr)
(fixed in 5.0.12) and
[GHSA-qhr7-859c-m2p7](https://github.com/advisories/GHSA-qhr7-859c-m2p7) (fixed in
5.0.11). The override therefore moved to `^5.0.12`; `package-lock.json` now resolves
5.1.2.

`brace-expansion` is a small, stable glob-brace utility and the consumer is
dev-only tooling. Verified after the original `^5.0.8` override: `npm run typecheck`, `npm test`,
`npm run build`, `npm run validate` and `npm run pack` all pass, and
`npm run scan:vulns` reports no issues. Drop the override once `minimatch` widens
its range.

Add further entries the same way: the advisory ID, why the parent's range does not
cover it, and what was verified.

## Accepted advisories

An advisory that cannot be fixed now and does not reach the plugin is accepted in
`osv-scanner.toml` at the repository root, so `npm run scan:vulns` stays a usable gate.
Each entry there carries the advisory ID, a reason and an expiry date (`ignoreUntil`).
After that date osv-scanner reports the advisory again, and someone has to check the
reason anew.

### `zod` 3.25.76 — GHSA-mrhx-c7xc-m3w5, accepted until 2027-03-06

[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) (8.2): a zod
array schema without a length limit exhausts memory when it validates a huge array.
`zod` 3.25.76 comes in transitively: `@elgato/streamdeck` 2.1.0 depends on
`@elgato/utils`, which depends on `zod`.

- **Why it is accepted.** The plugin never validates data with zod. From
  `@elgato/utils` it imports only the type `JsonValue`, and zod appears there only in
  the option-list schemas of `lists/option.js`, which the plugin does not call. No
  receiver or network data goes through zod.
- **Why it is not fixed.** The fix is in zod 4, which `@elgato/utils` 0.7.1
  uses; that version comes with `@elgato/streamdeck` 3.x. That is a major SDK upgrade.
- **Checked** on 2026-12-06 with a grep of `src/` for imports of `zod` and
  `@elgato/utils`.
- **Limit.** The reasoning holds only for the current use. Check it again if the plugin
  starts to call any option-list helper of `@elgato/utils`, and when the SDK is
  upgraded.

**To accept another advisory**, add an `[[IgnoredVulns]]` entry with `id`, `reason` and
`ignoreUntil` to `osv-scanner.toml`. Then add a subsection here with the same ID and
expiry, the reason, what was checked and when, and when the reason stops holding.
