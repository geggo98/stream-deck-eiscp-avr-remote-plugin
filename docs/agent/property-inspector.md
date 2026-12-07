# Property Inspector (PI) notes

How the Property Inspector pages are built: option-name editor, `sdpi-select` upgrade trap, Device IP datasource and its reply and push order. Read it when you edit anything in `*.sdPlugin/ui/` or a PI message handler.

## Property Inspector (PI) notes

PIs are static HTML in `*.sdPlugin/ui/` using SDPI Components v4
(`sdpi-components.dev`); shared helpers live in `ui/eiscp-pi.js`.

- The **option-name editor** (`ui/name-editor.js`, in `discover.html` and
  `dial-discover.html`) lists one row per option: the code, the user's own name, and
  underneath it what the receiver called it — always visible, since that is the thing
  the checkbox switches between. Four rules it lives by:
  - **Plain elements, not sdpi-components.** These names are plugin-persisted globals,
    and a `global`-bound input writes the whole settings object back from its own
    snapshot — the failure `pi-wake.ts` exists to prevent, and this panel is the one
    that is open while Auto-Discover learns names. It also sidesteps the `sdpi-select`
    upgrade trap below entirely.
  - **Rows are built with the DOM, never `innerHTML`.** Every name in them came off the
    network.
  - **The plugin resolves the host from `getRememberedActionSettings`**, never
    `action.getSettings()` — this request fires when the panel *opens*, and that round
    trip's `didReceiveSettings` re-enters the action's own handler and re-binds it.
  - The list is requested on open, when the effective IP changes, and when a sweep
    reports `done` (a sweep is what fills it); writes are debounced and answered with
    the value **as stored**, which is not always what was typed.

- **`sdpi-select` only picks up `<option>`s from DOM mutations that happen
  AFTER the component upgraded** (verified empirically against sdpi-components
  v4, 2026-07-19). Consequences:
  - Static markup options work — but only because `sdpi-components.js` loads
    in the `<head>`, so the parser streams the options in after the element
    upgraded. Keep that load order.
  - `appendChild`/`innerHTML` on an *already-upgraded* select works too (this
    is why `buildParamSelect` in `ui/eiscp-pi.js` works).
  - Options that are already children at upgrade time are NEVER rendered.
    That was the real "empty dropdown" bug: injecting a complete
    `<sdpi-select>…<option>…</sdpi-select>` via `innerHTML` upgrades the
    element with its options pre-existing — the dropdown stays empty. The
    same applies to options kept across a rebuild (e.g. `data-keep` options
    present since before the upgrade stay invisible).
  - For dynamic lists the **`datasource`** round-trip remains the robust path
    (the component renders its own items); the Device IP dropdown uses it.
- The **Device IP** dropdown is a datasource:
  `<sdpi-select setting="deviceIp" datasource="getDevices" hot-reload>`. The plugin
  answers via `handleDeviceListMessage` (`src/actions/pi-devices.ts`, pure logic
  in `pi-device-list.ts`) and replies `{ event: "getDevices", items: [...] }`
  (items are grouped `{label, children:[{label,value}]}` or flat
  `{label,value}`). The list always carries the remembered receiver, the asking
  action's own selection (`pinned` — a value missing from the items renders as an
  empty field) and a "Custom IP…" entry; a blocked discovery (e.g. the macOS
  local-network firewall) is labelled "Discovery failed — check Local Network
  permission" instead of pretending the LAN is empty.
- **The reply is immediate; the scan pushes afterwards.** `planDeviceListReply`
  answers from the cache plus `pinned` right away (stale-while-revalidate) and
  only then starts the 2.5 s broadcast, whose result is pushed as a second
  `getDevices` message — `hot-reload` makes `sdpi-select` re-render it *without* a
  new request. Awaiting discovery first was the reason every action added after
  the 8 s cache TTL expired opened its PI on "Scanning the network…" (that TTL is
  always cold by the time a user drags in the next key). The loading text is left
  for the genuine cold start, where there is nothing to show.
- **A `getDevices` message without `items` blanks the dropdown.** The hot-reload
  subscriber renders `payload.items` from *any* message whose `event` matches the
  datasource name, so status must ride on the items message as an extra field
  (`{event, items, scanning}`), never as a separate event. `ui/eiscp-pi.js` reads
  `scanning` to show the "Scanning for more devices…" hint.
- The handler is served from the shared `EiscpActionBase.onSendToPlugin`, so every
  action's PI gets it. Actions that override `onSendToPlugin` (the learned-name
  cyclers/dials, for Auto-Discover) **must call `super.onSendToPlugin`**.
