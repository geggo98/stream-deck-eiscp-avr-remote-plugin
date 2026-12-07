# Receiver power state on the deck

How keys and dials show on, standby and offline, how the status tracker and heartbeat work, and wake on press. Read it when you change rendering, `device-status.ts` or anything that depends on the receiver's power state.

## Receiver power state on the deck

Every key and dial reflects what the receiver actually is, because all three
states used to look identical — and a press even produced a green checkmark for a
command the receiver dropped:

| state | key | dial | how it is known |
|---|---|---|---|
| **on** (`PWR 01`) | unchanged | unchanged | the `PWR` frame, immediately |
| **standby** (`PWR 00`) | icon dimmed (`key-dim.svg`) | icon + texts at `DIM_OPACITY` | the `PWR` frame, immediately |
| **offline** (unplugged, unreachable) | dimmed **+ title `Offline`** | dimmed + `Offline` | connect/send failure at once, else the heartbeat |

- `src/adapter/eiscp/device-status.ts` holds both halves: `nextState` is a pure
  reducer over everything observable (a `PWR` value, any message, connect,
  disconnect, connect failure, a failed probe), and `DeviceStatusTracker` wires it
  to the ConnectionManager's two observers plus a `PWR` heartbeat. Started in
  `plugin.ts` next to the name discovery.
- **State changes are event-driven, never polled for.** A `PWR` frame — including
  the one the receiver sends after the plugin powers it on — flips every bound
  action at once. `HEARTBEAT_MS` (30 s) exists only for the case nothing
  announces: a receiver that vanishes leaves a half-open socket, and kernel TCP
  keep-alive needs minutes. While offline it probes with a 5/10/30/60 s backoff,
  so a receiver that comes back is picked up without a key press.
- **Subscribing is how interest is declared**: `onStatus(host, cb)` starts that
  host's heartbeat and the last unsubscribe stops it — a profile nobody looks at
  costs nothing.
- **The decoration is a pure function of the status inside the normal render**, not
  a separate write. That is deliberate: `Offline` cannot outlive the outage,
  because the next render recomputes it (`statusTitle`, `keyImageFor`,
  `feedbackStatusStyle`). Stuck degraded titles have been a real bug here twice
  (`3e0b685`), and the earlier fix was to add a clearing path — this removes the
  need for one. Repaints always render from the ConnectionManager's **cache**; a
  status change is not a value change, and querying an offline receiver only
  stalls.
- The **Power key is never dimmed in standby** — it is the one key that works
  there. When the receiver is unreachable it dims like everything else.
- Dials keep no state of their own: the five `buildFeedback` implementations return
  a payload and `DialActionBase.sendFeedback` applies the decoration once. Every
  item gets an **explicit** opacity, including `1`, because a layout keeps what it
  was last given.
- **Wake on press** (`GlobalSettings.wakeOnPress`, default on, switchable in every
  PI): in standby a press first sends `PWR 01` and waits for the receiver's own
  confirmation (`waitForStatus`, 3 s cap) before the real command. Best-effort by
  design — a slow or failed wake still sends. With it switched off, a press that
  the receiver will ignore shows `showAlert` instead of `showOk` (`reportPress`).
- The PI's checkbox writes through `sendToPlugin` → `setWakeOnPress` →
  `updateGlobalSettings`, **not** sdpi-components' `global` attribute: a
  `global`-bound input keeps its own snapshot of the whole settings object and
  writes all of it back, so toggling it in a PI that was open while the plugin
  learned names would revert them. Same failure class as the funnel exists for.
