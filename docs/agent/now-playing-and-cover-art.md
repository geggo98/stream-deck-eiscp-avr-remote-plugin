# Now-playing metadata and cover art

Measured receiver behaviour for now-playing metadata, cover art over eISCP and HTTP, the Now Playing key, progress ring, composed-image rules, and the cooperating and permanent dial panels. Read it when you change `now-playing.ts`, `jacket-art.ts`, `art-http.ts`, the strip panels or any cover rendering.

## Now-playing metadata and cover art

Measured on the reference VSX-S520D under **AirPlay** on 2026-07-26, and several of
these findings contradict what the project's CLAUDE.md used to say. The numbers matter, so they are
here rather than in a commit message.

| Fact | Consequence |
|---|---|
| `NTI`/`NAT`/`NAL` **do** arrive unsolicited on every track change, ~90 ms apart | The old note "this firmware never sends NTI/NAT/NAL" came from a capture taken while *browsing a list*, not while playing. No polling is needed. |
| The AirPlay-specific family `ATI`/`AAT`/`AAL`/`ATM`/`AST` ("Airplay Model Only") **times out on all five** | The NET/USB commands are the working path. A spec-derived implementation would have built the wrong one. |
| The **cover arrives ~760 ms before the text** | By the time a track change is detectable from the text, the art is already in hand — so the trigger is the text, and nothing has to wait. |
| A cover is **45 217 B or 97 357 B** (JPEG 512×512) | The pre-existing `raw-dump.bin` fixture at 20 752 B is the *smallest* of three samples. A 64 KB cap would truncate real art. |
| 368/792 frames of 246 hex characters, **792 frames in 443 ms**, median gap 0 ms | ~1 800 frames/s. Nothing may render or log per frame. |
| `NJA QSTN` answers **`"BMP"`**, not `ENA`/`DIS` | The enable state reads back as an image-type token. |
| `NTM` ticks once a second; `NMS` field `t` says whether the time means anything, field `s` whether seeking is allowed (measured `x` = **not** allowed) | The progress bar is device-backed, not estimated. `NTR` is `----/----` under AirPlay and unusable. |
| **`NMS` cannot be obtained by asking.** `prime()` queries it and gets nothing usable; the receiver volunteers it **on a track change, ~94 ms after the cover** (measured 2026-08-09, 11:20:36.326 → .420) | `timeDisplay` therefore stays `unknown` for the whole of the track a plugin restart lands in. `overlayProgress` treats `unknown` as "nobody has told us" and believes `NTM`'s numbers, rejecting only the stated-meaningless `off` and `elapsed`. Without that a restart mid-track meant no progress at all until the song ended. |
| `NMS` field `ii` and `NLT` service are **`44`**, which the spec does not assign | Do not map service ids you cannot look up. |
| `FLD` shows the **track title** during AirPlay | Confirms why the name-store's metadata veto exists; it now runs continuously while music plays. |

Structure of the code:

- **`jacket-art.ts`** — a bounded state machine with a pure core (`nextArtState`) plus
  a per-host accumulator. Caps come from the measurements, not the spec's maxima.
  Three rules that each cost something to learn: hex is validated **before** decoding
  (`Buffer.from(x,"hex")` does not throw, it silently stops at the first bad pair);
  the container is taken from the **magic bytes**, not the declared `t` (the vendor
  workbook ships two different `t` enumerations); and `t=2` (URL) is **never
  followed** — the payload is a peer-chosen address.
- **`now-playing.ts`** — pure parsers plus a tracker over the ConnectionManager's
  observers. The interest gate is the first statement in the message handler, because
  during a transfer it runs ~1 800 times a second: a plugin with no now-playing
  element does nothing at all. `primed` must be a per-host **flag**, not "was the
  state empty" — the initial fill is three messages, so only the first looks empty and
  the other two would register as track changes.
- **`onTrackChange` is separate from `onUpdate` precisely so `NTM` cannot trigger it.**
  A once-a-second tick re-triggering a short display would mean it never goes away.

### Cover art over HTTP — and why the plugin never sets the mode

Measured 2026-07-27. The receiver serves its cover from its own web server:

```
GET http://<ip>/album_art.cgi   →  200, image/jpeg, valid JPEG 512×512
```

- **No authentication** (`GET /` is 401, this path is not).
- **It follows the track immediately**: a skip, and the very first request already
  returned the new picture (49 742 B → 119 487 B). The widely repeated "static,
  non-refreshing image" is client-side caching — request with `no-store`.
- It answers with a **non-standard `Content-size` header, not `Content-Length`.** That
  is where the folklore about "the image contains headers, strip the first three
  lines" comes from: a client that does not parse HTTP properly keeps the header block.
  It is also why **nothing may bound the download from the headers** — on this device
  there is no declared length at all, so `art-http.ts` streams with a hard cap and
  aborts. `response.arrayBuffer()` is unusable here: it buffers the whole body before
  anything can check the size, so an endless stream would decide how much memory the
  process spends. A mutation test pins this (replacing the streaming read makes the
  "never finishes the body" case take the full 5 s timeout instead of aborting).
- The plugin **never sends `NJALINK`/`NJABMP`/`NJAENA`/`NJADIS`.** Per the vendor
  workbook the setting is device-wide ("If Jacket Art is disable from one of
  controllers, All controllers cannot display Jacket Art"), and the manufacturer's own
  app very likely uses it too — a plugin asserting its preferred mode would fight every
  other controller for it. Both modes are simply served: a `t=2` frame is fetched over
  HTTP, inline frames are reassembled. `tests/art-http.test.ts` greps `src/` to keep it
  that way.
- **The announced URL is not followed as given.** Only its path is taken; the request
  always goes to the receiver the plugin is already connected to. The address is
  device-controlled input.
- Verified end to end against the unit in both modes: in data mode the inline transfer
  won (`frames=406`) and the HTTP copy was silently deduplicated by content hash; in
  LINK mode the announcement was followed (`frames=0`, 79 808 B).

**Never query `NJA`.** Measured twice: while art is streaming, `NJA QSTN` comes back
with a *chunk of the image* rather than the mode token, because `queryCommand`
correlates on the three-character command name alone and the first NJA frame to arrive
settles it.

### The Now Playing key: getting out of the cover's way

The key used to draw the play glyph over the cover and set the track and artist as its
title, unconditionally — between them there was very little picture left. Each
decoration now has to earn its place, and the **defaults changed for keys that already
exist**, which is the point rather than a side effect.

- `np-key-settings.ts` holds the whole rule set, SDK-free so it is testable.
  `glyphFor` draws the glyph only when there is no cover *or* `playStatus` is explicitly
  `pause`/`stop` — an **unknown** play status draws nothing, because guessing puts the
  glyph back over every cover, which is the complaint. `textIsVisible` is the one piece
  of state the key keeps: a mode, a deadline, and a press override that a track change
  clears.
- **The migration reads only `showGlyph: false`.** A stored `true` was also the old
  default, so it cannot be told apart from "never opened the panel"; honouring it would
  leave every existing key exactly as covered up as before.
- **A bind opens the text window.** `onTrackChange` deliberately never fires for the
  first track it sees, so an `onChange` key placed mid-song would otherwise show a cover
  and nothing else — and since every Property Inspector change is a re-bind, this is
  also what lets someone see the setting they just changed.
- **The key no longer joins the generic short track-change display** (`watchTrackChanges`
  is overridden to nothing, and its PI hides the setting). That display would paint a
  *different* face — no progress, its own glyph rule — over the one key that already
  shows the track.
- **What it logs is keyed on change, never on the tick.** This key repaints once a
  second, so anything written per render would bury the log it is meant to explain.
  Four things are recorded, each only when it differs from the last: the configuration
  it bound with (`noteBind` — a slider drag is a stream of re-binds), what it has to
  draw from (`noteFace`, keyed by `faceLogKey`), a press, and — in the tracker —
  a change of `playStatus`. **`faceLogKey` deliberately excludes the elapsed time**;
  putting it in turns a five-minute track into 300 lines, and `tests/np-key-settings.test.ts`
  pins that. The face line is what answers the two questions this key actually generates
  ("why is there no ring", "why is the ring that colour"), and it earned its keep within
  a minute of shipping: it is what surfaced the `NMS` finding above.

### Progress on a key: a ring, a bar, and a colour taken from the cover

A key has no layout, so the elapsed fraction has to become part of the composed image.

- **The ring's perimeter is computed, not declared.** `pathLength` is not in SVG Tiny
  1.2, which is roughly what Qt implements, and `now-playing-face-crop-and-input-loss.md` already records one attribute
  Qt ignored (`preserveAspectRatio`). `ringGeometry` returns the closed form for a
  rounded rectangle and the dash pattern is in absolute units. A full ring is drawn
  plain, because a dash pattern with a zero-length gap is undefined in a partial
  renderer and "full" happens at the end of every track. **The bar is the fallback** if
  `stroke-dasharray` turns out not to be honoured — it is two rectangles and depends on
  nothing.
- **`PROGRESS_STEPS = 100` is load-bearing, not cosmetic.** It is what keeps
  `writeKeyImage`'s de-duplication working now that something repaints at 1 Hz: a step
  is ~1.5 px on the physical key, so two ticks inside one step compose to the identical
  string and nothing is written. `composeShared`'s cache had to be bounded for the same
  reason (`MAX_COMPOSITIONS_PER_ART`) — the progress is part of the picture, so every
  step of it was another ~173 KB entry.
- **The colour comes from the picture, and from the *darkened* picture.** `image-luma.ts`
  reads only the DC coefficient of each 8×8 block — the block's average — which is an
  eight-times smaller image and all a colour decision needs. `effectiveScrim` is exported
  from `cover-image.ts` so the colour and the composer cannot disagree about how dark the
  backdrop will be.
- **`progress-colour.ts` maximises the worst case, and that is the whole rule.** Three
  candidates (white, mid grey `#808080`, black); the winner is the one that stands
  furthest off the backdrop along all but the worst 10 % of the band. Grey can only win
  on a cover that spans both ends, which is exactly what it is for — on an even backdrop
  the better of white and black is always ≥ 0.5 away and grey is ≤ 0.5 by definition.
  Two things it replaced, both wrong when rendered:
  - **Three brightness bands with a light grey in the middle.** With the default scrim a
    bright sleeve lands near 0.53, which the middle band answered with `#B3B3B3` — 0.17
    apart, and on screen that is no ring at all. Rendered against the real receiver's
    artwork before and after; the picture is what settled it.
  - **Section averages over the ring's four sides.** They *hide* a top-to-bottom split,
    because the left and right sides each contain both halves and average to the middle.
    The band's cell distribution keeps the split visible, which is why the sampling is
    per cell with a 10 % tolerance rather than four means.

  A consequence worth knowing before it looks like a bug: **at the default scrim a
  black-and-white cover gets a white ring, not grey.** 0.45 darkening pulls the bright
  half to ~0.54, so white stands 0.46 off it and 0.98 off the dark half — measurably and
  visibly the better choice. Grey wins once the scrim is turned down.
- **The decoder is our own on purpose.** `jpeg-js`, the obvious dependency, last shipped
  in June 2022 and carries CVE-2022-25851 (infinite loop, CVSS 7.5) and CVE-2020-8175.
  Both are **DoS, not RCE** — pure JavaScript cannot corrupt memory — so the mitigations
  that matter are caps and a `try/catch`, not a sandbox, and a worker thread would cost
  more than the decoding. Baseline JPEG and BMP only; progressive, arithmetic or
  malformed answers `undefined`, which means white, which is always an acceptable colour.
  Node's test runner strips types without transforming them, so **no constructor
  parameter properties** — that is why `BitReader` assigns its fields by hand.

### What the hardware accepts for a composed image

Established by probing a throwaway action on a real Stream Deck +, one axis at a time.
**The SDK documentation is wrong on the first point.**

| wrapping | image reference | renders |
|---|---|---|
| base64 data URI | `xlink:href` + `href` | yes |
| base64 data URI | `href` only | **yes** |
| raw SVG string | `xlink:href` + `href` | **no** |
| raw SVG string | `href` only | no |

- `setImage`'s docs say a plain SVG string is accepted. For a composed image it is
  **not**, and the failure is silent — the key falls back to its manifest icon, which
  reads as "the plugin forgot to paint".
- `xlink:href` is unnecessary and **doubles the payload** (the data URI appears once
  per attribute): 346 KB vs 173 KB for the same 97 KB cover.
- A nested `<image href="data:image/jpeg;base64,…">` does render, and that is the only
  way to get two layers into one key image — native image libraries are out of reach
  because Rollup bundles the plugin into a single file.
- Load: four keys repainted from one event cost 5–8 ms of write time even at 346 KB
  each. The write path is not the bottleneck.
- Untried and worth one probe if payload size ever matters: percent-encoding the outer
  SVG instead of base64-wrapping it should save the remaining 33 %.

**The touch strip is physically continuous** — verified against a background image
spanning all four segments, which crosses the boundaries with no visible offset. So
slices sit on exact multiples of `STRIP_SEGMENT_WIDTH` with no bezel correction. It is
a device property, not a documented guarantee, hence one named constant.

### Where the space actually runs out

Not the cover: album art is square and fits into part of a single 200×100 segment.
**Long titles are the constraint** — beside a 92 px cover only ~98 px remain, about
eleven characters, and "Taylor Swift" is twelve. So every extra strip segment buys
*text* width (`rolesForGroupSize`), and `spreadCover` was removed once the layout only
ever assigned one cover segment: unreachable configuration is worse than none.
`composeCoverImage` still slices and is still tested for it.

`text-fit.ts` shrinks through a size ladder, then splits across segments at **word**
boundaries, and only then clips — the layout offers no font family (so the width
estimate is an estimate, biased pessimistic) and no marquee at all. The order of
preference throughout the feature is **spread, then shrink, then clip**.

### Cooperating panels across adjacent dials

Adjacent dials with the track-change display switched on become **one** display: one
panel shows the cover, the others the title, artist and album, and the whole row comes
back together. Membership *is* the opt-in — a neighbour that does not want it breaks
the run rather than leaving a hole. `contiguousGroups` splits on a column gap **and on
a change of `host`**: two receivers on one deck have no shared "what is playing".

- **`enabled` is settable at runtime**, and that is what makes this affordable.
  `FeedbackPayloadItem` is `Partial<Omit<T, "key"|"rect"|"type">>` — only those three
  are immutable — so `layouts/np-panel.json` carries the dial's own face *and* the
  panel and switches between them with `enabled`. There is **no `setFeedbackLayout`
  per track change**; it happens once per bind and only for dials that opted in.
- **A layout switch has no undo**, so `manifestLayout()` reads the original from
  `encoderLayoutFor` (`catalog.ts`) — the same table the manifest is generated from.
  Restoring a `$B1` dial to `$A1` would cost it its progress bar for good.
- **`rolesForGroupSize` alone never spread on real hardware.** It gives the title a
  second segment only from **five** panels up; a Stream Deck + has **four**. So
  `planPanels` plans against the strings that are playing: surplus goes to whichever of
  title/artist is too long, and the album gives way to it. A leftover panel is `"none"`
  and keeps its own face — cutting a one-word title in half, or leaving a blank segment
  mid-row, both look like a crash.
- **The group takes the longest duration any member is set to.** A row that came up
  together and then fell apart panel by panel reads as a fault, not as a setting.
- The overlay now freezes the receiver's **state**, not the finished picture. Still a
  snapshot (the 1 Hz `NTM` cannot get in), but the face is built at render time — which
  is what lets a dial become the cover when its left-hand neighbour is pulled out
  mid-display.
- **The schema's overlap rule is per layout; the one that bites is per face.** Items
  sharing a `zOrder` may not overlap, and this layout deliberately overlaps *across*
  z-orders. That legality hid a real collision: the lone-dial role shows an artist line
  and an elapsed time at once, and those two rects sat on top of each other.
  `tests/layout-json.test.ts` builds every role and checks what it actually switches on
  — plus that every key the code writes exists, because Stream Deck ignores an unknown
  key in silence and the panel just would not appear.

### The Now Playing dial — a permanent display on the same layout

`np-panel.json` carries **three** faces now, still switched only with `enabled`: the
dial's own (`icon`/`label`/`value`/`indicator`, z 10), the cooperating panel
(`cover`/`line1`/`line2`, z 20) and the permanent one, which is the panel plus the
`time` and `progress` items that had been reserved for it. `buildNowPlayingFace`
(`strip-panel.ts`) builds it; `DialActionBase.standingFace` is the hook that puts it on
the strip **ahead of** any track-change display, so a dial that shows the track
permanently cannot interrupt itself.

- **A layout bar reads 0…100 unless it declares a `range`**, and this one does not. The
  face speaks in fractions because that is what `overlayProgress` means, so `panelItems`
  converts. Getting it wrong shows a bar frozen at 1 %, which looks like a stalled
  transfer rather than a units bug.
- **`fit: "cover"`, the opposite of the cooperating panels** — deliberately. There the
  picture *is* the content and cropping it in half is the failure; here it is a backdrop
  behind four lines of text, and `contain` would letterbox a backdrop.
- **The manifest declares `$B1` and the switch happens at runtime.** A custom layout
  named in a manifest `Encoder.layout` is untried in this plugin and its failure mode is
  silence — feedback written into items that do not exist. `setFeedbackLayout` at bind is
  the path that has been verified on hardware, so `wantsPanelLayout()` returns `true` and
  `$B1` stays the honest restore target.
- **The dial path had no image de-duplication, because nothing painted at 1 Hz before.**
  `NTM` ticks once a second and a composed cover is ~173 KB; `dedupeCover` drops only the
  `value` and still writes `enabled`/`opacity`, which is the one place a layout item
  keeping its last value is the mechanism rather than the hazard.
- **The action readout is the only face that lights both halves at once**: cover from the
  panel half, the dial's own items over it (`PanelFace.withOwnFace`, which is what stops
  `sendFeedback` taking its usual early return). It darkens the cover to at least
  `ACTION_SCRIM_FLOOR` — the user's scrim is chosen for a 24 px bold title, and the
  readout puts an 18 px value there instead.
- **It never joins a cooperating group.** `showOnTrackChange` *is* that membership
  (`joinStrip`), so the setting is hidden from this dial's Property Inspector rather than
  merely ignored — `renderDeviceIp(id, { trackChange: false })`.
- **Only the user's own turn or press starts the readout.** A value arriving from the
  receiver is not evidence of a user action — it may be the infrared remote — and having
  someone else's volume change interrupt the track display was explicitly not wanted. An
  incoming value only *extends* a window that is already open.

**The pre-fill cooldown must not outlive the state it was protecting.** `prime()` refuses
to ask again within `PRIME_COOLDOWN_MS` (60 s) so that eight elements binding at once cost
the receiver one round of questions. But `bind()` calls `clearSubs` **before** it
re-subscribes, so a host watched by a single element drops to zero listeners for an
instant on every re-bind — and *any* Property Inspector change is a re-bind.
`dropIfUnwatched` then deleted the whole state and the cover, and the re-subscribing
element was refused its pre-fill: a permanent now-playing display went blank until the
next track change, minutes away. `forgetHost` now clears `primedAt` with the state, on
both the unwatched and the eviction path. This bit the shipped **now-playing key** too —
same pattern, less visible, because a key that loses its cover still looks like a key.
`tests/now-playing.test.ts` pins both halves: primed again after a drop, still refused
while somebody is watching.
