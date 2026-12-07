# Interface binding spike, November 2026: getting past a VPN route

**TL;DR:** On macOS and Windows, plain Node `net.connect({ localAddress })` (Mechanism B)
gets TCP and UDP traffic to the receiver past a more specific VPN route. On Linux only a
native socket option set through koffi (Mechanism C1) does; choosing a source address does
not bypass the VPN route there. On macOS, B fails only against an artificial blackhole route, which turned
out not to represent a real VPN. The native macOS option `IP_BOUND_IF` (Mechanism C) worked
in every macOS case and stays documented as an optional second step.

A follow-up on 2026-12-06 (section 4a, end of section 3) confirmed this with real OpenVPN
in TLS mode and server-pushed host routes: C1 beats the pushed route on Linux unless
`rp_filter` is strict, and B beats it on macOS. On Linux the binding bypasses a
route-based kill switch and a firewall kill switch that allows the LAN. **A strict
firewall kill switch** (output dropped except through the tunnel) **still blocks it**.

The measurements in sections 3 to 5 were taken on 2026-11-27, except where marked. A first
macOS run used a blackhole route as the VPN stand-in and concluded that B fails on macOS. A second macOS run with a real OpenVPN
client contradicted that conclusion; this document reflects the second run and keeps the
first as a labelled, unrepresentative measurement (section 3).

---

## 1. The problem

The plugin talks to the receiver in three ways: TCP port 60128 (eISCP), UDP port 60128
(ECN discovery, the broadcast query that finds receivers; see "Device discovery" in
`docs/agent/device-discovery.md`), and HTTP to the receiver's own web server (cover art). A user running
OpenVPN reported that the VPN installs a route for the receiver's address that wins
over the local LAN route, so every packet goes into the tunnel and the receiver is
unreachable.

The planned fix is an "Advanced" setting: the plugin binds its sockets to a chosen
network interface, or detects the LAN or Wi-Fi interface itself. This spike answers
the question that decides the implementation: **which socket-level mechanism actually
bypasses such a route, on each operating system?**

## 2. Method

Each variant is a small Node script; the scripts are not committed, and section 8 shows
the calls that matter. A script opens a TCP connection to the receiver port, or
sends a UDP datagram, and reports the result, the elapsed time and the socket's local
address.

The VPN is emulated by a **VPN stand-in route**: a host route (`/32`) to the target. It
is more specific than the connected LAN subnet route, so the operating system prefers it,
exactly as it prefers a real VPN's route. On macOS the second run did not emulate the route
but let a real OpenVPN client install it (section 3).

Three mechanisms were compared:

| | Mechanism | What it does |
|---|---|---|
| **A** | no binding | Baseline. The operating system picks the route. |
| **B** | `net.connect({ localAddress })` | Pure Node. Sets the source address to the LAN interface's address. |
| **C** | native socket option through koffi | Binds the socket to an interface by name or index. |

On Linux, C was tried in two forms: **C1** sets the option and then hands the unconnected
descriptor to Node, which connects; **C2** connects with a blocking libc `connect()` and
hands Node the connected descriptor. On macOS only the C1 form was used, called C there.

**koffi** is a foreign function interface library that lets Node call C functions such as
libc `setsockopt`. Version 3.3.7 (published 2026-11-05) was used.

**Rule for every run: variant A must fail.** If A connects, the stand-in route is not in
effect and the run proves nothing.

---

## 3. macOS

Setup: macOS 26.6.2, Node 24.13.0, koffi 3.3.7. The socket calls ran as a normal user
(uid 501) and needed no root; only adding routes and starting OpenVPN did. Target: the
real receiver at `10.2.0.32` in the LAN `10.2.0.0/24` on interface `en0` (host address
`10.2.0.106`, interface index 14).

**Mechanism C on macOS** uses `IP_BOUND_IF`, a macOS socket option that pins a socket to
one interface, identified by its index. koffi loads `/usr/lib/libSystem.B.dylib` and the
test script calls `socket(AF_INET=2, SOCK_STREAM=1, 0)`, then
`setsockopt(fd, IPPROTO_IP=0, IP_BOUND_IF=25, &index, 4)` with
`index = if_nametoindex("en0") = 14`. Node then takes over the descriptor:
`new net.Socket({ fd })` followed by `.connect({ host, port })`. For UDP, "bound" below
means a `dgram` socket bound to `10.2.0.106`; "bound plus `IP_BOUND_IF`" means the same
socket with the option set as well.

A nonexistent interface name (`en9`) makes `if_nametoindex` return 0. That is reported as
"no such interface" before any connect.

### Baseline without an extra route

| Variant | TCP | UDP unicast `10.2.0.32` | UDP subnet broadcast `10.2.0.255` |
|---|---|---|---|
| A | connected, 41 ms | reply, 15 ms | reply, 18 ms |
| B (`localAddress` 10.2.0.106) | connected, 34 ms | reply, 22 ms | reply, 23 ms |
| C (`IP_BOUND_IF`, en0) | connected, 77 ms | — | — |

**ECN unit type.** The ECN discovery query has the form `!<unit type>ECNQSTN`, where the
unit type is one character that names the kind of device addressed. This receiver, a
Pioneer, answers only unit type `p` (`!pECNQSTN`). Unit type `1` (`!1ECNQSTN`, the Onkyo
type) gets no reply, with or without an extra route. The first macOS run sent only `!1`,
got no answer, and wrongly recorded UDP as unmeasured. The repository's discovery code
(`discoverEiscpDevices` in `src/adapter/eiscp/discover.ts`) sends both types.

### Stand-in 1: a blackhole route (not representative)

A blackhole route discards every packet sent along it. This route points at the loopback
interface `lo0`, which no VPN does.

```
sudo route -n add -host 10.2.0.32 127.0.0.1 -blackhole
route -n get 10.2.0.32      # gateway 127.0.0.1, interface lo0, flags BLACKHOLE
sudo route -n delete -host 10.2.0.32
```

| Variant | TCP with blackhole route |
|---|---|
| A | timeout after 4000 ms |
| B (`localAddress` 10.2.0.106) | timeout after 4000 ms |
| C (`IP_BOUND_IF`, en0) | connected; local address 10.2.0.106; 1026 ms first run, then 19, 20, 15 ms |

With this route, B fails like A. The result is kept because it shows where B stops working
and that C does not depend on the route type. It is **not** evidence about VPN routes: the
real OpenVPN route below gives the opposite answer for B.

A first attempt to route the host into an existing `utun` interface (the interface type
OpenVPN uses on macOS) failed: `route -n add -host 10.2.0.32 -interface utun8` reported
"Network is unreachable", because that `utun` had no IPv4 address. Stand-in 2 solves this
by letting OpenVPN create and configure its own `utun`.

### Stand-in 2: a real OpenVPN route

A real OpenVPN 2.6.23 client (from nixpkgs), run as root in **static-key point-to-point
mode**: both ends share one pre-generated key file and there is no TLS handshake. Its peer
is a closed UDP port on `127.0.0.1`, so OpenVPN creates a real `utun` device and installs a
real route, while the encrypted packets go nowhere.

```
openvpn --dev utun --dev-type tun --ifconfig 10.8.0.2 10.8.0.1 \
  --secret <keyfile> --cipher AES-256-CBC --auth SHA256 \
  --local 127.0.0.1 --lport 11941 --remote 127.0.0.1 11942 --proto udp \
  --route 10.2.0.32 255.255.255.255 vpn_gateway --route-nopull
```

Notes on the command:

- `--dev-type tun` is required together with `--dev utun`.
- `--secret` (static-key mode) is deprecated in 2.6 and prints warnings. The option
  `--allow-deprecated-insecure-static-crypto` does not exist in 2.6.23.
- `vpn_gateway` is OpenVPN's name for the remote tunnel address, here `10.8.0.1`.

OpenVPN opened `utun9`. `route -n get 10.2.0.32` showed gateway `10.8.0.1`, interface
`utun9`, flags `UP,GATEWAY,DONE,STATIC,PRCLONING`.

The route was then changed to the interface form without a gateway:

```
sudo route change -host 10.2.0.32 -interface utun9
route -n get 10.2.0.32      # gateway: index: 40 utun9, interface utun9
```

| Variant | Gateway route via `utun9` | Interface route to `utun9` |
|---|---|---|
| A, TCP | timeout after 4003 ms | timeout after 4002 ms |
| B, TCP (`localAddress` 10.2.0.106) | connected, 15 ms; five repeats 11–13 ms (5 of 5); left through `en0` | connected, 83, 26, 17 ms (3 of 3) |
| C, TCP (`IP_BOUND_IF`, en0) | connected, 26, 34, 17 ms | connected, 35 ms |
| UDP unicast, unbound | no reply after 2.5 s | no reply |
| UDP unicast, bound to 10.2.0.106 only | reply, 21 and 20 ms (2 of 2) | reply, 22 ms |
| UDP unicast, bound plus `IP_BOUND_IF` | reply, 26 ms | reply, 32 ms |
| UDP subnet broadcast, unbound | reply, 15 ms | — |

The subnet broadcast `10.2.0.255` is not covered by the host route, so it reaches the LAN
even unbound.

**Result:** with a real OpenVPN-style route, gateway or interface form, Mechanism B in plain
Node is enough on macOS, for TCP and for UDP.

**Why the blackhole route behaved differently: a hypothesis.** macOS probably honours a
bound source address when it chooses among ordinary interface routes, but not for a route
that points at the loopback interface. This was **not verified** in the kernel source or by
a targeted test.

**Test-design pitfall: a stand-in route must be the same kind of route the real VPN
installs.** The blackhole route was more specific than the LAN route, which was the only
property checked, and it still gave the opposite answer for B.

**Precondition seen during the spike.** At first the receiver was unreachable even without
any extra route: ping lost 100 % of packets, connect failed with `EHOSTDOWN`, and the
routing entry was flagged `REJECT` after a failed ARP lookup. A minute later it was
reachable; the unit was in network standby (powered down but still answering on the
network; see "Live test receiver" in `docs/agent/live-pi-cdp-and-test-receiver.md`). **A spike or test must confirm that the
baseline connects before it changes any route.**

### Follow-up 2026-12-06: TLS mode with a pushed route

An OpenVPN server and client pair in TLS mode ran on the same Mac. The server pushed
`route 10.2.0.32 255.255.255.255` (gateway form), and the client installed it into a
`utun` device. The check used `nc -z` against the receiver's eISCP port instead of a
Node script:

| Variant | Result |
|---|---|
| A, unbound `nc -z` | failed, exit 1 |
| B, `nc -z -s <address of en0>` | connected |

So Mechanism B holds on macOS against a route that a TLS server pushes, not only against
the static-key routes above. Only TCP was checked, and only the gateway form.

### Limits of the macOS run

- Real OpenVPN process and real `utun` device. Static-key mode for every table above; TLS
  mode with a pushed route only for the TCP check in the follow-up.
- Host routes (`/32`) only. Not tested: `redirect-gateway` (OpenVPN replacing the default
  route) and a VPN route with the same prefix as the connected LAN subnet.
- One macOS version (26.6.2).
- HTTP over a bound socket was not measured. It uses the same TCP socket path, so B is
  expected to work for HTTP as well; that is an expectation, not a measurement.

---

## 4. Linux

Setup: a Debian bookworm VM in OrbStack (a Linux VM manager for macOS), arm64, kernel
7.2.12, Node 24.22.3, koffi 3.3.7.

The Linux setup was tested twice on the same day: an **initial run**, and an independent
**review run** that repeated the tests under other users and settings. Results from the
review run are marked as such.

Topology: a network namespace `lan` holds a TCP echo server on `10.77.0.32:60128`. A
virtual Ethernet pair connects it to the default namespace, where its end is interface
`lan0` with `10.77.0.2/24`. A dummy interface `tun0` (address `10.8.0.2`) carries the VPN
stand-in route `10.77.0.32/32 dev tun0`. `ip route get 10.77.0.32` confirmed that `tun0`
is chosen. The server sends a greeting first, so a success also proves that receiving
works, not only sending.

**`SO_BINDTODEVICE`** is a Linux socket option (option 25 at level `SOL_SOCKET` = 1) that
restricts a socket to one interface, named by a string.

### TCP

| Variant | Result | Interface counters |
|---|---|---|
| A | timeout 6000 ms; local address 10.8.0.2 (the `tun0` address) | `tun0` tx 4 → 10, `lan0` tx stays 12 |
| B (`localAddress` 10.77.0.2) | timeout 6000 ms | `tun0` tx 10 → 17 |
| C1 (`SO_BINDTODEVICE` "lan0", then `new net.Socket({ fd }).connect(...)`) | connected, echo in 2 ms | `lan0` tx +6, `tun0` tx +0 |
| C2 (blocking libc `connect()`, then wrap the connected fd) | works | — |

- B fails because the main routing table ignores the source address. With
  `ip rule add from 10.77.0.2 lookup 100` it connects in 3 ms, but that needs root and a
  policy rule, which the plugin cannot add.
- C1 behaves the same as root and as unprivileged uid 1000. The review run
  repeated it as uid 501 and uid 65534 with all capabilities dropped (`CapEff` 0): it works.
- C2 blocks the event loop, and Node's `'connect'` event does not fire. **C1 is preferred.**
- A nonexistent interface: `setsockopt` returns -1 with errno 19 ("No such device"),
  before any connect.
- A VPN that uses a policy-routing table instead of a plain route (`ip rule` pref 5270,
  table 52, the style WireGuard and Tailscale use) gives the same result: A and B fail,
  C works.

### Route changes and kill switches

A held bound connection survived when the `tun0` host route was replaced by a blackhole
route. The review run further found that **new** bound connections also succeed while the
route is `blackhole`, `unreachable` or `prohibit`. So Mechanism C also bypasses a
route-based VPN kill switch (a VPN feature that blocks all traffic outside the tunnel).
The VM of this run had no `nft` or `iptables`; the firewall kill switch was measured on
2026-12-06 (section 4a). It is not bypassed when it is strict. The settings UI must tell
users which kill switches the binding bypasses.

### UDP

| Destination | Unbound, no option | Bound to 10.77.0.2 | `SO_BINDTODEVICE` |
|---|---|---|---|
| unicast `10.77.0.32` | no reply | no reply | reply (also unprivileged, confirmed by the review run) |
| subnet broadcast `10.77.0.255` | reply | reply | reply (with or without binding) |
| limited broadcast `255.255.255.255` | no reply (follows the default route via `eth0`) | reply | reply |

Setting the option on a `dgram` socket needed its file descriptor from the private handle
`socket._handle.fd`, which prints deprecation warning DEP0112 on Node 24 (Node's warning
for access to the internal `dgram` handle). A proper
fd-based route for `dgram` was not explored.

### HTTP

`http.get` with an agent whose `createConnection` returns the bound socket: status 200,
`image/jpeg`, 100 352 bytes read, aborted after about 300 ms by destroying the request.
Afterwards there were 0 established connections to the server port. Same result
unprivileged. A plain unbound socket timed out after 6 s.

### Reverse-path filtering: a silent failure

The review run found a precondition that the initial run missed. **Reverse-path filtering**
(`rp_filter`) makes the kernel drop an incoming packet if the route back to its sender
would leave through a different interface. Value 0 is off, 1 is strict, 2 is loose.

With `rp_filter=1` on the LAN interface, Mechanism C fails silently: the SYNs leave via
`lan0`, but the SYN-ACK is dropped because the reverse route to the receiver points at
the tunnel. The kernel counter `TcpExtIPReversePathFilter` rose from 0 to 7.
Subnet-broadcast discovery replies are dropped too. `rp_filter=2` works. The initial run had
`rp_filter=0` everywhere.

The effective value is the larger of `/proc/sys/net/ipv4/conf/all/rp_filter` and
`/proc/sys/net/ipv4/conf/<interface>/rp_filter`. Nothing unprivileged can change it, so
the plugin should read these files and show a clear message instead of an unexplained
timeout.

### Limits of the Linux run

- Unprivileged `SO_BINDTODEVICE` needs Linux 5.7 or newer; older kernels need
  `CAP_NET_RAW`. Not tested on an older kernel.
- IPv4 only, one arm64 kernel, emulated VPN only (dummy interface, no real OpenVPN or
  WireGuard). Section 4a adds a real OpenVPN.
- Linux is not a supported platform today: the `OS` list in
  `de.schwetschke.sd.eiscp-avr-remote.sdPlugin/manifest.json` names macOS and Windows. The
  plan is Linux through OpenDeck, an open-source application that runs Stream Deck plugins
  on Linux. Whether OpenDeck needs a Linux entry in that manifest was not investigated in
  this run; `docs/agent/network-interface-binding.md` ("Linux under OpenDeck") has the later answer.

---

## 4a. Linux follow-up, 2026-12-06: firewall kill switch and real OpenVPN

Setup: the same kind of VM as section 4 (Debian bookworm in OrbStack, arm64, kernel
7.2.12-orbstack, Node 24.22.3), with the shipped koffi from `native/koffi/index.cjs`,
OpenVPN 2.6 and nftables from apt (the exact OpenVPN version was not recorded). Named
network namespaces `host`, `lan` and `vpnsrv`. The stand-in receiver is a Node TCP
listener on `10.77.0.32:60128` that sends `HELLO <side> peer=<source ip>`, so the reply
tells the LAN side from the tunnel side. No real LAN host was contacted.

Variants as in section 4: A plain `net.connect`; B `localAddress: 10.77.0.2` (the `lan0`
address); C `SO_BINDTODEVICE` "lan0", then `new net.Socket({ fd }).connect()` (C1 above).
Timeout 4 s. Every run passed the rule that A must not reach the LAN.

### Firewall kill switch (nftables)

Topology as in section 4: `lan0` with `10.77.0.2/24`, dummy `tun0` with `10.8.0.2/24`, and
the route `10.77.0.32/32 dev tun0`. `rp_filter` was 0 on `all`, `lan0` and `tun0`.

| Rule set | A | B | C | Evidence |
|---|---|---|---|---|
| 0: no firewall | timeout | timeout | connected, 8 ms, `HELLO LAN peer=10.77.0.2` | A and B go into the dummy `tun0`, which answers nothing |
| (i) strict: output `policy drop`; accept only `oifname lo`, `oifname tun0` and the VPN server `203.0.113.1` | timeout | timeout | **timeout** | `tun0` accept counter 9 packets (the SYNs of A and B); explicit `drop` counter 5 packets (C); `lan0` tx grew by 1 packet only, so no SYN left `lan0` |
| (ii) "allow LAN": as (i) plus `ip daddr 10.77.0.0/24 accept` | timeout | timeout | **connected**, 10 ms | LAN accept counter 5 packets (C); the drop counter rose by 1 packet, not attributed |
| (iii) route-based: `10.77.0.32/32` replaced by `blackhole` | `EINVAL` | `EINVAL` | **connected**, 5 ms | `ip route get` itself answers `Invalid argument` for the blackhole route |

C's packets leave through `lan0`, so a rule set that drops output on `lan0` drops them.
**The binding bypasses a route-based kill switch and a firewall kill switch that allows
the LAN, but not a strict firewall kill switch.** The strict case fails as a silent drop:
the connect times out, and the user sees an unreachable receiver, not a policy message.

### Real OpenVPN in TLS mode with pushed routes

A throwaway CA and EC certificates made with `openssl`, `dh none`, UDP, `topology subnet`.
The server runs in `vpnsrv` (`192.168.50.1`, tunnel `10.9.0.1`), the client in `host`
(`192.168.50.2`, tunnel `10.9.0.2`). The address `10.77.0.32` exists on the LAN side
(banner `LAN`) and in `vpnsrv` (banner `TUNNEL`). The client reached "Initialization
Sequence Completed" in every run. In the `def1` run it logged `route add command failed`
once; this was not analysed, and the `0/1` and `128/1` routes were installed.

`ip route get 10.77.0.32` in `host`:

| Run | Before the VPN | After the VPN |
|---|---|---|
| push32: pushed `route 10.77.0.32 255.255.255.255` | `dev lan0 src 10.77.0.2` | `via 10.9.0.1 dev tun0 src 10.9.0.2` |
| def1: pushed `redirect-gateway def1` | `dev lan0` | `dev lan0 src 10.77.0.2`, unchanged: the connected `/24` beats the pushed `0/1` and `128/1` |
| def1+32: both | `dev lan0` | `via 10.9.0.1 dev tun0` |

Results. `rp_filter` was set on `all`, `default`, `lan0`, `tun0` and `ph0` at once:

| Run | `rp_filter` | A | B | C |
|---|---|---|---|---|
| push32 | 0 | TUNNEL, source `10.9.0.2` | timeout | LAN, source `10.77.0.2` |
| push32 | 1 (strict) | TUNNEL | timeout | **timeout** |
| push32 | 2 (loose) | TUNNEL | timeout | LAN |
| def1 | 0, 1 and 2 | LAN | LAN | LAN |
| def1+32 | 0 | TUNNEL | timeout | LAN |
| def1+32 | 1 (strict) | TUNNEL | timeout | **timeout** |
| def1+32 | 2 (loose) | TUNNEL | timeout | LAN |

Every cell is the same for root and for uid 501 with all capabilities dropped (`CapEff`,
`CapPrm` and `CapBnd` all zero).

- B fails against a pushed host route, as against the dummy route in section 4. B reaches
  the LAN only when no more specific route exists (def1 alone), and then A does too.
- C beats the pushed route unless `rp_filter` is strict. The reply comes from
  `10.77.0.32` on `lan0` while the reverse route points to `tun0`. This confirms the
  `rp_filter` precondition of section 4 with a real VPN. The drop counter was not read,
  so "dropped by `rp_filter`" is inferred from switching this one setting between 0, 1
  and 2.
- `redirect-gateway def1` alone does not affect a receiver inside the connected LAN
  subnet. A receiver outside the LAN subnet was not tested.

### Kernels older than 5.7: still not measured

OrbStack VMs and containers share one fixed kernel (7.2.12), so an older kernel was not
available. On 7.2.12, root and uid 501 without capabilities gave the same result in every
run, which is consistent with unprivileged `SO_BINDTODEVICE` from 5.7 on. The
`CAP_NET_RAW` requirement on older kernels stays unmeasured.

### Limits of the follow-up

- A stand-in listener only: no real receiver, no real LAN. IPv4, TCP, arm64, one kernel.
- nftables only: no iptables, firewalld or ufw, no kill switch keyed on a fwmark or a
  cgroup, no `oifname "lan0"` accept rule, no input-chain rules, no IPv6 rules.
- OpenVPN only (UDP, `topology subnet`): no WireGuard, no VPN route with the same prefix
  as the LAN, no receiver outside the LAN subnet, no `route-nopull`.
- The tunnel is real OpenVPN, but over a virtual Ethernet pair on one host kernel.
- UDP (`dgram`) and the HTTP agent path were not tested.

---

## 5. Windows

Setup: Windows 11 ARM64 in Parallels Desktop, Node 24.22.3 win-arm64 from nodejs.org (zip
SHA-256 verified against `SHASUMS256.txt`).

Topology: two adapters. "Ethernet" (index 6, Parallels Shared NAT, `10.211.55.4/24`)
stands in for the VPN; "Ethernet 2" (index 10, host-only network, `10.37.129.3/24`) stands
in for the LAN. A test listener on the Mac host at `10.37.129.2:60128` sends "HELLO" only
to connections whose source address is `10.37.129.3` and drops all others. So a HELLO
means the traffic really left through the LAN adapter.

VPN stand-in route in the VM:

```
route add 10.37.129.2 mask 255.255.255.255 10.211.55.1 metric 1 if 6
```

`Find-NetRoute` then selects interface 6.

| Variant | TCP | UDP |
|---|---|---|
| A | source 10.211.55.4, listener closed without HELLO (two runs of two) | no reply; listener logged source 10.37.129.2, rejected |
| B (`localAddress` 10.37.129.3) | connected, HELLO, source 10.37.129.3, 4 ms (repeated twice) | `dgram` bound to 10.37.129.3: HELLO; listener logged source 10.37.129.3, answered |

Both adapters report `WeakHostSend` and `WeakHostReceive` as Disabled. That is the
Windows **strong host model**: a packet whose source address belongs to one interface is
sent only through that interface. This is the likely reason B works on Windows; it was not
proven separately.

Two test-design pitfalls:

1. **A stand-in route with a dead gateway is skipped.** With gateway `10.211.55.254`
   (neighbour state Incomplete), Windows ignored the route, A silently took the LAN adapter,
   and the test passed for the wrong reason. Real VPN gateways answer, so the stand-in
   needs a live gateway.
2. **"Connected" alone proves nothing.** With the live NAT gateway the traffic still
   reaches the host machine. The listener has to check the source address.

Not tested on Windows: Mechanism C (not needed) and IPv6.

---

## 6. Recommendation

This recommendation follows from the measurements above.

| System | Mechanism | Native code |
|---|---|---|
| macOS | B: `localAddress` (works with a real OpenVPN route, TCP and UDP) | no |
| Linux | C1: `SO_BINDTODEVICE` through koffi (B fails) | yes |
| Windows | B: `localAddress` | no |

On macOS, Mechanism C (`IP_BOUND_IF` through koffi) stays documented as an optional second
step, for the case that B fails on another macOS version or another route type. C worked in
every macOS case measured here, including the blackhole route where B failed.

Linux preconditions:

- kernel 5.7 or newer;
- the interface is the one whose connected IPv4 subnet contains the receiver address;
- the effective `rp_filter` of that interface is not 1 (read `/proc`, report it);
- the binding applies only when the user enabled it, because it also bypasses route-based
  kill switches and firewall kill switches that allow the LAN (a strict firewall kill
  switch still blocks it, section 4a).

Consequences for the implementation:

- **koffi is needed on Linux only**, and optionally on macOS for Mechanism C. It is a native
  module. Its prebuilt binary probably cannot be inside the single-file Rollup bundle
  (`bin/plugin.js`; see "Build System" in `CLAUDE.md`), so it would have to ship next to
  `plugin.js` and load lazily. This is not measured; the maintainer must check it.
- **Detecting a missing interface before any connect** is possible with Mechanism C1 on
  Linux (errno 19) and Mechanism C on macOS (interface index 0). How the plugin reacts depends on
  the mode (see below).

### Settings model

These are design decisions by the maintainer, not measurements.

The setting has three modes:

| Mode | Behaviour |
|---|---|
| `system` (default) | Today's behaviour: the operating system chooses the route. Never loads native code. |
| `priority` | The user orders a list of interfaces; the first one that is available is used. A per-setting choice `onNoneAvailable` decides whether the connection then falls back to system routing or fails. |
| `pinned` | Exactly one interface. If it does not exist, the connection fails loudly, with no fallback to system routing. |

Further rules:

- The whole feature sits in a collapsed "Advanced" section of the settings panel.
- `priority` and `pinned` load native code only where the mechanism needs it: on Linux
  (C1), and on macOS only if Mechanism C is switched on as the second step. On Windows, and
  on macOS with B, they stay plain Node. "Native mode" below means `priority` or `pinned`
  while it uses koffi.
- If koffi is missing, fails to load, or the native mode crashed, the plugin uses system
  routing and says so in the panel.
- A crash is detected with a marker file. The plugin writes it before native code runs and
  deletes it afterwards. A marker left over at start means the native code crashed the
  plugin; the native mode then stays disabled until the user re-enables it.

## 7. Limits and open items

Not measured:

- HTTP over a bound socket on macOS (expected to behave like TCP, see section 3)
- `redirect-gateway` on macOS; a receiver outside the LAN subnet under `redirect-gateway`
  on Linux; a real VPN on Windows; WireGuard
- a VPN route with the same prefix as the connected LAN subnet
- macOS versions other than 26.6.2
- the kernel mechanism behind B's different results on macOS (section 3, hypothesis)
- firewall kill switches other than the nftables output rules of section 4a
- Linux kernels older than 5.7: OrbStack shares one fixed kernel (7.2.12)
- IPv6
- a `dgram` route to the file descriptor that avoids DEP0112

Measured since the first version of this list, on 2026-12-06: real OpenVPN with TLS and
pushed routes on Linux (section 4a) and on macOS (TCP only, section 3), `redirect-gateway
def1` on Linux (section 4a), a firewall kill switch on Linux (section 4a), and OpenDeck
(see "Linux under OpenDeck" in `docs/agent/network-interface-binding.md`).

## 8. Reproduction

Three rules apply to every run: **confirm the baseline connects first**, **check the
source address on the server side**, and **use a stand-in route of the same kind as the
real VPN's route**.

Stand-in routes:

| System | Add | Check | Remove |
|---|---|---|---|
| macOS, blackhole (unrepresentative, section 3) | `sudo route -n add -host 10.2.0.32 127.0.0.1 -blackhole` | `route -n get 10.2.0.32` | `sudo route -n delete -host 10.2.0.32` |
| macOS, real OpenVPN, gateway form | `sudo openvpn --dev utun --dev-type tun --ifconfig 10.8.0.2 10.8.0.1 --secret <keyfile> --cipher AES-256-CBC --auth SHA256 --local 127.0.0.1 --lport 11941 --remote 127.0.0.1 11942 --proto udp --route 10.2.0.32 255.255.255.255 vpn_gateway --route-nopull` | `route -n get 10.2.0.32` (gateway 10.8.0.1, interface `utunN`) | stop the OpenVPN process, then check with `route -n get 10.2.0.32` that the route is gone |
| macOS, real OpenVPN, interface form | with OpenVPN running: `sudo route change -host 10.2.0.32 -interface utunN` | `route -n get 10.2.0.32` (gateway `index: … utunN`) | as above |
| Linux | `ip route add 10.77.0.32/32 dev tun0` | `ip route get 10.77.0.32` | `ip route del 10.77.0.32/32` |
| Windows | `route add 10.37.129.2 mask 255.255.255.255 10.211.55.1 metric 1 if 6` | `Find-NetRoute` | `route delete 10.37.129.2` |

`utunN` is the device OpenVPN reports at start (`utun9` in the measured run). The key file
is an OpenVPN static key; OpenVPN 2.6 creates one with `openvpn --genkey secret <keyfile>`.
For ECN discovery, send both `!pECNQSTN` and `!1ECNQSTN`: the Pioneer receiver used here
(see "Live test receiver" in `docs/agent/live-pi-cdp-and-test-receiver.md`) answers only the first.

Mechanism C on macOS (error handling omitted):

```js
import koffi from "koffi";
import net from "node:net";

const libc = koffi.load("/usr/lib/libSystem.B.dylib");
const socket = libc.func("int socket(int, int, int)");
const setsockopt = libc.func("int setsockopt(int, int, int, const void *, uint32_t)");
const ifNameToIndex = libc.func("uint32_t if_nametoindex(const char *)");

const index = ifNameToIndex("en0");            // 0 = no such interface: fail here
const fd = socket(2 /* AF_INET */, 1 /* SOCK_STREAM */, 0);
const value = Buffer.alloc(4); value.writeUInt32LE(index);
setsockopt(fd, 0 /* IPPROTO_IP */, 25 /* IP_BOUND_IF */, value, 4);
new net.Socket({ fd }).connect({ host: "10.2.0.32", port: 60128 });
```

Mechanism C1 on Linux (error handling omitted):

```js
import koffi from "koffi";
import net from "node:net";

const libc = koffi.load("libc.so.6");
const socket = libc.func("int socket(int, int, int)");
const setsockopt = libc.func("int setsockopt(int, int, int, const void *, uint32_t)");

const fd = socket(2 /* AF_INET */, 1 /* SOCK_STREAM */, 0);
const name = Buffer.from("lan0\0");
const rc = setsockopt(fd, 1 /* SOL_SOCKET */, 25 /* SO_BINDTODEVICE */, name, name.length);
if (rc !== 0) throw new Error("SO_BINDTODEVICE failed");   // errno 19: no such device
new net.Socket({ fd }).connect({ host: "10.77.0.32", port: 60128 });
```
