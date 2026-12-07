# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Stream Deck plugin ("eISCP AV Receiver Remote Control") for remote controlling AV receivers that speak the ISCP (Integra Serial Control Protocol) over Ethernet (eISCP). Compatible with many Pioneer, Onkyo and Integra network receivers; this is an independent project, not affiliated with or endorsed by those manufacturers. The version lives in `package.json` (the manifest version is derived from it).

## Development Commands

- `npm run watch` - Development mode with hot-reload; automatically restarts the Stream Deck plugin after builds
- `npm run build` - Production build with minification via Rollup

**Environment:** Uses Nix `devenv` with Node.js 24. Direnv loads the environment automatically when entering the directory.

### Devenv

This project uses [devenv](https://devenv.sh) for reproducible development environments. The environment is defined in `devenv.yaml` and `devenv.nix`.

To verify the environment is working (warnings can be ignored):
```bash
devenv shell -- node --version
```

If direnv is configured, the environment loads automatically when entering the directory. Otherwise, activate it manually with `devenv shell`.

Use `nix search nixpkgs ...` to search for packages (`nixpkgs` is required) and `devenv search ...` to search for options of the `devenv.nix` file. Test your changes with `devenv shell -- pwd`.

## Architecture

### Stream Deck Plugin Architecture

The plugin follows Elgato's Stream Deck SDK architecture:

```
Stream Deck App → Plugin (Node.js) → Action Classes → Settings/Events
                      ↓
               Property Inspector (Web UI) ← User Settings
```

### Key Components

1. **Entry Point** (`src/plugin.ts`) - Initializes Stream Deck connection, registers actions, configures logging
2. **Actions** (`src/actions/`) - Action classes extending `SingletonAction` or `Action` from `@elgato/streamdeck`
3. **Manifest** (`de.schwetschke.sd.eiscp-avr-remote.sdPlugin/manifest.json`) - Plugin metadata, action definitions, requirements
4. **Property Inspectors** (`de.schwetschke.sd.eiscp-avr-remote.sdPlugin/ui/`) - HTML settings panels using SDPI Components v4

### Action Pattern

Actions use TypeScript decorators and extend `SingletonAction` (via the shared
bases in `src/actions/eiscp-action-base.ts`). Handlers take a single event
argument:

```typescript
@action({ UUID: uuidFor("action-name") })
class MyAction extends SingletonAction<Settings> {
  override async onWillAppear(ev: WillAppearEvent<Settings>): Promise<void> { ... }
  override async onKeyDown(ev: KeyDownEvent<Settings>): Promise<void> { ... }
}
```

**Critical:** Action UUIDs must match between TypeScript decorators and
`manifest.json`. For dedicated actions both come from `catalog.ts` (`uuidFor`
only accepts known catalog ids, so typos fail to compile).

### Build System

- **Tool:** Rollup with TypeScript compilation
- **Entry:** `src/plugin.ts`
- **Output:** `de.schwetschke.sd.eiscp-avr-remote.sdPlugin/bin/plugin.js`
- **Watch mode:** Generates source maps, disables minification, auto-restarts plugin


## Always-true invariants

One-line reminders; the reasons, measurements and exceptions are in the linked files.

- **Debug key:** `Nodejs.Debug` is absent from the committed manifest and from every build. Never write `"disabled"`: Stream Deck then refuses to launch the plugin, with nothing in the plugin's log. See `docs/agent/important-notes.md`.
- **Global settings:** write them only through `updateGlobalSettings` (`eiscp-base.ts`); `plugin.ts` is the only direct `setGlobalSettings` caller. See `docs/agent/important-notes.md`.
- **SDK in the adapter layer:** `src/adapter/**` and the tests must not import `@elgato/streamdeck` (log-rotation race); log through `scopedLogger`.
- **No default IP:** `resolveDeviceIp` returns `undefined` when nothing is configured; do not bake in a fallback address.
- **Never query `NJA`:** while art streams, the reply is a chunk of the image, not the mode token. See `docs/agent/now-playing-and-cover-art.md`.
- **Never call `action.getSettings()` to service a PI request:** it re-enters `onDidReceiveSettings` and re-binds. See `docs/agent/important-notes.md`.
- **Wire data is untrusted:** bound it, escape it at every output, keep regexes over it linear. See `docs/agent/security-invariants.md`.
- **The test receiver holds one eISCP connection:** the real VSX-S520D at `10.2.0.32` drops the first connection when a second one arrives, and the plugin reconnects by itself after about 5 s. Stop the plugin before you run a CLI or capture script against it. See `docs/agent/live-pi-cdp-and-test-receiver.md`.
- **A red `npm test` run:** rerun it once before you debug; one failure is a known intermittent one. See `docs/agent/testing-without-hardware.md`.

## Where to read more

The files below hold the long, measured background. Open one only when its trigger applies; they are not loaded with this file.

| File | Read this when you ... |
|---|---|
| `docs/agent/important-notes.md` | touch the manifest, plugin settings, global settings, logging, text decoding, the TypeScript or bundler toolchain, or generated files |
| `docs/agent/power-state.md` | change how keys or dials look in standby or offline, the status tracker, the heartbeat or wake on press |
| `docs/agent/now-playing-and-cover-art.md` | change now-playing metadata, cover art transfer, the Now Playing key or dial, the progress ring, composed key images or the cooperating dial panels |
| `docs/agent/now-playing-face-crop-and-input-loss.md` | change the face-aware cover crop, the cover corpus or `probe:focus`, or how the display reacts when the input source goes away |
| `docs/agent/security-invariants.md` | change code that reads from the network, decodes images, loads native code or renders Property Inspector text |
| `docs/agent/testing-without-hardware.md` | write a test that needs a receiver, use `startMockReceiver`, replay captured traffic, or see the full test run fail |
| `docs/agent/name-learning-and-sweeps.md` | change input or listening-mode name learning, the Auto-Discover sweep, the name editor or the `capture:*` fixtures |
| `docs/agent/property-inspector.md` | edit a Property Inspector page in `*.sdPlugin/ui/`, the Device IP dropdown or a PI message handler |
| `docs/agent/device-discovery.md` | change eISCP broadcast discovery or need several fake receivers |
| `docs/agent/network-interface-binding.md` | change the interface binding (VPN bypass), `src/adapter/net/`, koffi packaging or any code that opens a socket |
| `docs/agent/live-pi-cdp-and-test-receiver.md` | drive the live Property Inspector, or run anything against the real receiver |
