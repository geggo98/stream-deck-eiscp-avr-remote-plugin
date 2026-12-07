# Network interface binding (VPN bypass)

The opt-in setting that makes the plugin's sockets leave through a chosen interface: modes, per-platform mechanisms, crash marker, koffi packaging, socket sites, Linux preconditions, OpenDeck results and measurements. Read it before you change `src/adapter/net/`, binding settings, `copy-koffi.ts` or any code that opens a socket.

## Network interface binding (VPN bypass)

A VPN can install a route for the receiver's address that is more specific than the LAN
route; every packet then goes into the tunnel and the receiver is unreachable. The fix is
an opt-in setting that makes the plugin's sockets leave through a chosen interface.
`docs/interface-binding-spike-2026-11.md` has the measurements behind every mechanism
choice below; read it before changing one.

**Three modes**, parsed defensively by `parseBindingSettings` (`binding-settings.ts`):
anything missing, malformed or oversized is `system`, because a broken value must never
turn into a binding to an interface nobody chose.

| mode | behaviour |
|---|---|
| `system` (default) | today's behaviour; the OS picks the route. **Never loads native code.** |
| `priority` | ordered list; the first interface with an active, non-internal IPv4 address wins. `onNoneAvailable` decides: `system` (fall back) or `error` (fail). |
| `pinned` | exactly one interface; missing means the connection fails, with no fallback. |

Everything sits in a collapsed **Advanced** `<details>` section of the Device IP block
that every PI shares (`renderDeviceIp` in `ui/eiscp-pi.js`), whose body is built on first open, so a panel nobody opens asks the
plugin nothing. It writes through `setNetworkBinding` → `updateGlobalSettings`
(`src/actions/network-binding.ts`), not sdpi's `global` attribute, for the reason the
wake-on-press checkbox gives. The candidate list puts the interface whose subnet contains
the action's receiver first (longest prefix wins, so a /24 LAN beats a /8 tunnel).

**The mechanism differs per platform, and only the measurement decides it**
(`mechanismFor` in `resolve.ts`):

- **macOS and Windows: `localAddress`**, pure Node. Setting the source address is enough
  to get past a real OpenVPN route on macOS and past a host route on Windows.
- **Linux: `SO_BINDTODEVICE` through koffi** (`native-linux.ts`). The main routing table
  ignores the source address, so `localAddress` goes into the tunnel anyway.
- **The macOS result was first measured the wrong way round.** A blackhole route to
  `lo0` served as the VPN stand-in, `localAddress` failed against it, and the conclusion
  was "macOS needs native code". A real OpenVPN `utun` route reversed that. The
  stand-in's only checked property was "more specific than the LAN route"; **a stand-in
  must be the kind of route the real VPN installs**, or it tests a different kernel path.

**A missing interface and a failing mechanism are different failures, on purpose**
(`makeBoundSocket`, `src/adapter/net/index.ts`, which never throws into its caller):

- A **missing interface** is a configuration outcome and follows the mode rules. On
  Linux the kernel can still refuse a name the OS listed a moment ago (`ENODEV`); that
  counts as missing too, and `BindingUnavailableError` carries it, so the Device IP
  dropdown does not send the user to the macOS firewall settings for a setting they
  chose themselves.
- A failing **mechanism** is not the user's mistake: koffi missing or failing to load, a
  native call failing with anything but `ENODEV`, a guard that cannot write its marker,
  or native mode disabled after a crash. The plugin then uses **system routing**,
  reports `native: "unavailable"`/`"disabled"` to the PI, and logs one warning per
  distinct message (`status.ts`, bounded at 50) — a receiver that is offline is
  retried every few seconds, and a warning per attempt would bury the log.
- `setMechanismFailurePolicy("error")` makes a mechanism failure fail the connection
  instead. The scripts set it; the plugin keeps `"system"`. A script told which
  interface to use must not quietly measure the VPN route.
- **In `priority` mode a refused interface moves on to the next one.** When the kernel
  refuses the chosen interface with `ENODEV` (Linux), `makeBoundSocket` adds it to a
  `refused` set, re-resolves with `resolveBinding(..., skip)` and tries the next listed
  interface. Only when none is left does `onNoneAvailable` decide. `pinned` never moves
  on. The loop is bounded by the number of listed interfaces. This closed the earlier
  known gap, in which an `ENODEV` went straight to `onNoneAvailable`.

**Native code runs under a crash marker** (`native-guard.ts`). A crash inside a foreign
call kills the process before any `catch` or log line, so the only surviving trace is a
file written before the call:

- `guardedNative` writes the marker **synchronously** before each native section and
  deletes it afterwards; a thrown error is not a crash and deletes it too. Nested
  sections share the outermost marker.
- **No writable marker, no native call.** An unguarded crash would loop forever because
  nothing could ever record it, so the section is refused — which is a mechanism
  failure, i.e. system routing. The directory (`<tmpdir>/<plugin id>`) is injected by
  `plugin.ts`, because the adapter must not know the SDK's paths, and `guardedNative`
  recreates it, because a temp cleaner may remove an empty directory mid-session.
- At start, `recoverFromNativeCrash` turns a leftover marker into the persisted
  `networkBinding.nativeDisabled` flag. The order is the point: applied in memory first
  (a connect in between would overwrite the marker), then persisted through
  `updateGlobalSettings`, **only then** the marker deleted. If the settings could not be
  loaded, the marker stays for the next start. The parser keeps the flag even when the
  rest of the value is invalid, since dropping it would re-enable code that crashed.
- Re-enabling is the user's decision: the PI's "Re-enable native binding" button sends
  `reenableNativeBinding`. Nothing clears the flag automatically.

**koffi is never part of the bundle.** `rollup.config.mjs` marks it external,
`scripts/copy-koffi.ts` (run by `npm run build` and `npm run watch`) ships it as files in
`<plugin dir>/native/koffi/` — only the `linux_x64` and `linux_arm64` prebuilds, because
only Linux uses it — and `native-linux.ts` loads it lazily from the path `plugin.ts`
injects. The copy step checks the installed version against `package-lock.json`,
verifies downloaded prebuilds against the lock file's `sha512` integrity, rejects a
`.node` file under 200 000 bytes (a real one is about 1.1 MB), and fails the build with a non-zero exit. The reason it is
loud: a plugin built without the files would fall back to system routing on Linux, and
nobody would notice until a VPN user asked.

**Four socket sites ask `makeBoundSocket` before they connect**, and none of them falls
back to system routing when the binding refuses:

- `transport.ts` (the control connection): a refusal reaches the caller through the
  socket's own `error` event, so state and rejection follow the normal failure path.
- `network-scanner.ts` `checkPort`: a refusal answers "not open"; a probe has no error
  channel.
- `art-http.ts`: `fetch` takes neither a local address nor a socket, so a bound request
  goes through `node:http` with a **single-use `http.Agent` whose `createConnection`
  returns the pinned socket**. The trap: with `agent: false`, Node 24 ignores the
  `createConnection` option (measured: 0 calls), so the cover request would have used
  system routing — exactly the failure this feature exists to prevent — and every test
  that only checked the image would still pass. A response rejected early (bad status,
  declared length over the cap) is cancelled through `discardBody`, or its socket stays
  open until the receiver lets go. A refused binding means no cover; it is cosmetic.
- `discover.ts` (UDP): restricts the broadcast to the bound interface's address and binds
  the `dgram` socket there. **No native code for UDP**: the subnet broadcast works unbound
  on Linux, and setting `SO_BINDTODEVICE` on a `dgram` socket needs the private
  `socket._handle.fd` (deprecation `DEP0112`).

**A change must reach sockets that already exist.** A binding applies only to sockets
made after it, so a settings change calls `ConnectionManager.reconnectAll`, which drops
every connected client and reconnects it on the next tick. Settings that arrive after
the first connects do the same (`notifyBindingSettingsLoaded`, non-`system` modes only):
the cache is empty until `getGlobalSettings()` resolves, and a connect made then used
system routing. **Known gap:** if the global settings cannot be loaded at all, the cache
stays empty for the whole session and every connect uses system routing, even with a
pinned interface. Failing closed would need a design decision, for example blocking
connects until the load succeeds.

**Linux preconditions the plugin cannot fix:**

- **Reverse-path filtering.** With `rp_filter` 1 (strict) on the LAN interface, the
  SYN leaves through the LAN and the SYN-ACK is dropped silently, because the reverse
  route points into the tunnel; discovery replies are dropped too. 2 (loose) works.
  The effective value is the larger of `conf/all` and `conf/<interface>`. Changing it
  needs root. **The plugin detects it but does not fix it:**
  `src/adapter/net/linux-checks.ts` reads `/proc/sys/net/ipv4/conf/all/rp_filter` and
  `/proc/sys/net/ipv4/conf/<interface>/rp_filter`. A native bind that succeeds with an
  effective value of 1 gets a warning in its status: replies may be dropped, set both
  sysctls to 2. It is logged once per distinct text and shown in the PI. The
  wording says "may" because the check does not prove that the reverse route points
  into a tunnel. Limits: the plugin never writes the sysctl, the PI shows the warning
  only as the last binding warning, and nothing blocks the connection.
- **Which kill switches the binding bypasses, measured 2026-12-06 with nftables:** a
  route-based one (new bound connections succeeded with the tunnel route replaced by
  `blackhole`, `unreachable` and `prohibit`) and a firewall one that also accepts the LAN
  subnet ("allow LAN"). A **strict** firewall kill switch (output `policy drop`, only the
  tunnel and the VPN server accepted) still drops the bound SYN on the LAN interface; the
  connect then times out with no policy message. The Advanced section says so in a
  `.pi-warn` line. Spike section 4a has the tables.
- Unprivileged `SO_BINDTODEVICE` needs **kernel 5.7 or newer**; older kernels need
  `CAP_NET_RAW`.

**Linux under OpenDeck.** Researched 2026-12-06 by reading the upstream
`nekename/OpenDeck` source, then measured the same day by running the plugin in
OpenDeck 2.14.3 on NixOS 25.11 (aarch64, Parallels VM) with a virtual Stream Deck +
registered by a small fake-device plugin:

- OpenDeck starts a Node plugin with the system `node` from `PATH` and requires version
  20 or newer. It does not read the manifest's `Nodejs` key or
  `Software.MinimumVersion`.
- On Linux it accepts a manifest whose `OS` lists only `mac` and `windows`. Any
  `windows` entry marks the plugin as supported, and a `.js` `CodePath` takes the Node
  branch before the Wine branch.
- **So the manifest deliberately has no `linux` entry.** The published Elgato manifest
  schema allows only `mac` and `windows` for `OS[].Platform`, with `maxItems` 2, so a
  `linux` entry would fail `npm run verify:manifest`.
- **Measured: the plugin runs unmodified.** OpenDeck started `bin/plugin.js` under the
  system Node (v24.18.0 from nixpkgs), and the plugin logged `passive name discovery
  registered`, i.e. every action registered. Key events and `setImage` worked.
- **OpenDeck does not echo `didReceiveGlobalSettings` to the plugin** after
  `setGlobalSettings`, same as Stream Deck; it goes to the PI only. `getGlobalSettings`
  is answered at start, so the settings gate opens. The `updateGlobalSettings` funnel
  therefore holds as written.
- **koffi loads** from `native/koffi` on NixOS, with and without `programs.nix-ld`, and
  the plugin's own path made `setsockopt(…, SO_BINDTODEVICE, "enp0s5\0", 7) = 0` as an
  unprivileged user. `ldd` reports `libstdc++.so.6 => not found` for the `.node` file,
  but the running Node already has that library loaded, so the load succeeds.
- **The PI never connected with `script-src 'self'`.** OpenDeck appends an inline
  `<script>` shim to every PI page, which calls `connectElgatoStreamDeckSocket`; the
  strict CSP blocked it. Fixed by allowing `'unsafe-inline'` in `script-src` on every
  PI page (user decision, 2026-12-06; `SECURITY.md` has the reasoning and what it costs).
- **The first `getDevices` is lost.** OpenDeck preloads PI pages, so the request reaches
  the plugin before `propertyInspectorDidAppear` and the SDK drops the reply. The PI now
  asks again: `retryDeviceList` in `ui/eiscp-pi.js` re-sends after 1500 ms and 3500 ms
  (`DEVICE_LIST_RETRY_MS`) and stops at the first reply, so Stream Deck sees no extra
  request.
- **The Command dropdown in the PI stayed empty in OpenDeck.** Cause not diagnosed.
- Not tested: a real deck (OpenDeck's USB path and udev rules), a real receiver (the
  connect went to a TCP stand-in without eISCP, so commands, now-playing and cover art
  are untested there), x86_64, and the runtime layout switching of `np-panel.json`.

**Measured on the real native path, 2026-11-27**, in an OrbStack Debian VM (kernel
7.2.12, Node 24.22.3), with the shipped `native/koffi` build: a socket was bound to `lo`
through real `SO_BINDTODEVICE` and connected as an unprivileged user; a device the
kernel does not have gave `ENODEV`, reported as "not available"; a wrong koffi path and
a missing marker directory both fell back to system routing with a warning and no
exception. **No automated test covers this path** — the tests inject a fake koffi
loader. The probe is not committed. To rerun it you need Linux, Node 24, and
`native/koffi` from `npm run build`; call `setKoffiPath(<plugin dir>/native/koffi/index.cjs)`,
`setGuardDirectory(<writable dir>)` and `createDeviceBoundSocket("lo")`, then
`new net.Socket({ fd }).connect(...)` to a listener on `127.0.0.1`.

**Measured 2026-12-06** (spike sections 3 and 4a): real OpenVPN in TLS mode with a
server-pushed `/32` route. On Linux `SO_BINDTODEVICE` beats it unless `rp_filter` is 1;
`localAddress` does not. On macOS `localAddress` beats it (TCP, `nc -s`).
`redirect-gateway def1` alone leaves a receiver in the connected LAN subnet on the LAN.

**Not measured**: HTTP over a bound socket on macOS (same TCP path, so expected to
work); kernels older than 5.7 (OrbStack shares one fixed kernel); firewall kill switches
other than nftables output rules. The spike's section 7 has the full list.

**CLI**: `npm run eiscp -- --interface <name> …` pins for that run, and
`--interface-priority a,b,c` sets a priority list with `onNoneAvailable: "error"`
(`scripts/lib/interface-args.ts`; never persisted). `EISCP_INTERFACE` and
`EISCP_INTERFACE_PRIORITY` do the same, but only for scripts that call
`applyInterfaceArgs` — today that is `eiscp-cli.ts` alone. The scripts load koffi from
`node_modules`, not from `native/koffi`.

**What it logs.** One warning per distinct binding problem (above), one INFO line per
`reconnectAll` (`Network binding changed; reconnecting N receiver(s)`), one WARN when a
crash flag is set (`native interface binding is disabled: … Re-enable it in the Advanced
settings.`), and at DEBUG a cover request that was not made because the binding refused.
