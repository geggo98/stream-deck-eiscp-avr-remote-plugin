# Interface binding spike, November 2026: getting past a VPN route

**TL;DR:** On macOS and Linux, only a native socket option set through koffi (Mechanism C)
gets traffic to the receiver past a more specific VPN route. On Windows, plain Node
`net.connect({ localAddress })` (Mechanism B) is enough. Choosing a source address alone
does nothing on macOS and Linux.

All measurements were taken on 2026-11-27.

---

## 1. The problem

The plugin talks to the receiver in three ways: TCP port 60128 (eISCP), UDP port 60128
(ECN discovery, the broadcast query that finds receivers; see "Device discovery" in
`CLAUDE.md`), and HTTP to the receiver's own web server (cover art). A user running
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
exactly as it prefers a real VPN's route.

Three mechanisms were compared:

| | Mechanism | What it does |
|---|---|---|
| **A** | no binding | Baseline. The operating system picks the route. |
| **B** | `net.connect({ localAddress })` | Pure Node. Sets the source address to the LAN interface's address. |
| **C** | native socket option through koffi | Binds the socket to an interface by name or index. |

**koffi** is a foreign function interface library that lets Node call C functions such as
libc `setsockopt`. Version 3.3.7 (published 2026-11-05) was used.

**Rule for every run: variant A must fail.** If A connects, the stand-in route is not in
effect and the run proves nothing.

---

## 3. macOS

Setup: macOS 26.6.2, Node 24.13.0, run as a normal user (uid 501). The sockets needed no
root. Target: the real receiver at `10.2.0.32` in the LAN `10.2.0.0/24` on interface
`en0` (host address `10.2.0.106`, interface index 14).

VPN stand-in route: a blackhole route, which discards every packet sent along it.

```
sudo route -n add -host 10.2.0.32 127.0.0.1 -blackhole
route -n get 10.2.0.32      # gateway 127.0.0.1, interface lo0, flags BLACKHOLE
sudo route -n delete -host 10.2.0.32
```

A first attempt routed the host into an existing `utun` interface (the interface type
OpenVPN uses on macOS). `route -n add -host 10.2.0.32 -interface utun8` failed with
"Network is unreachable", because that `utun` had no IPv4 address. **A real OpenVPN
`utun` route was not tested.**

| Variant | No extra route | With blackhole route |
|---|---|---|
| A | connected, 41 ms | timeout after 4000 ms |
| B (`localAddress` 10.2.0.106) | connected, 34 ms | timeout after 4000 ms |
| C (`IP_BOUND_IF`, en0) | connected, 77 ms | connected; local address 10.2.0.106; 1026 ms first run, then 19, 20, 15 ms |

B fails like A: on macOS the source address does not influence the route choice.

**Mechanism C on macOS** uses `IP_BOUND_IF`, a macOS socket option that pins a socket to
one interface, identified by its index. koffi loads `/usr/lib/libSystem.B.dylib` and the
plugin calls `socket(AF_INET=2, SOCK_STREAM=1, 0)`, then
`setsockopt(fd, IPPROTO_IP=0, IP_BOUND_IF=25, &index, 4)` with
`index = if_nametoindex("en0") = 14`. Node then takes over the descriptor:
`new net.Socket({ fd })` followed by `.connect({ host, port })`.

A nonexistent interface name (`en9`) makes `if_nametoindex` return 0. That is reported as
"no such interface" before any connect.

**Precondition seen during the spike.** At first the receiver was unreachable even without
any extra route: ping lost 100 % of packets, connect failed with `EHOSTDOWN`, and the
routing entry was flagged `REJECT` after a failed ARP lookup. A minute later it was
reachable; the unit was in network standby (powered down but still answering on the
network; see "Live test receiver" in `CLAUDE.md`). **A spike or test must confirm that the
baseline connects before it changes any route.**

Not measured on macOS:

- **UDP.** An ECN discovery query got no answer from the receiver even without any extra
  route, so the run proved nothing.
- **HTTP over a bound socket.**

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
**A kill switch implemented in the firewall was not tested**; the VM had no `nft` or
`iptables`. The settings UI must tell users that enabling the binding can bypass their
kill switch.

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
  WireGuard).
- Linux is not a supported platform today: the `OS` list in
  `de.schwetschke.sd.eiscp-avr-remote.sdPlugin/manifest.json` names macOS and Windows. The
  plan is Linux through OpenDeck, an open-source application that runs Stream Deck plugins
  on Linux. Whether OpenDeck needs a Linux entry in that manifest was not investigated.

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
| macOS | C: `IP_BOUND_IF` through koffi (B fails) | yes |
| Linux | C1: `SO_BINDTODEVICE` through koffi (B fails) | yes |
| Windows | B: `localAddress` | no |

Linux preconditions:

- kernel 5.7 or newer;
- the interface is the one whose connected IPv4 subnet contains the receiver address;
- the effective `rp_filter` of that interface is not 1 (read `/proc`, report it);
- the binding applies only when the user enabled it, because it also bypasses route-based
  kill switches.

Consequences for the implementation:

- **koffi is needed on macOS and Linux only.** It is a native module. Its prebuilt binary
  probably cannot be inside the single-file Rollup bundle (`bin/plugin.js`; see "Build
  System" in `CLAUDE.md`), so it would have to ship next to
  `plugin.js` and load lazily. This is not measured; the maintainer must check it.
- **A named interface that does not exist must fail loudly**, with no silent fallback to
  normal routing. Both systems report it before any connect: errno 19 on Linux, interface
  index 0 on macOS.

## 7. Limits and open items

Not measured:

- UDP on macOS
- HTTP over a bound socket on macOS
- a real OpenVPN with a real tun device, on all three systems
- a firewall-based kill switch
- Linux kernels older than 5.7
- IPv6
- OpenDeck specifics, including whether it needs a manifest entry
- a `dgram` route to the file descriptor that avoids DEP0112

## 8. Reproduction

Two rules apply to every run: **confirm the baseline connects first**, and **check the
source address on the server side**.

Stand-in routes:

| System | Add | Check | Remove |
|---|---|---|---|
| macOS | `sudo route -n add -host 10.2.0.32 127.0.0.1 -blackhole` | `route -n get 10.2.0.32` | `sudo route -n delete -host 10.2.0.32` |
| Linux | `ip route add 10.77.0.32/32 dev tun0` | `ip route get 10.77.0.32` | `ip route del 10.77.0.32/32` |
| Windows | `route add 10.37.129.2 mask 255.255.255.255 10.211.55.1 metric 1 if 6` | `Find-NetRoute` | `route delete 10.37.129.2` |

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
