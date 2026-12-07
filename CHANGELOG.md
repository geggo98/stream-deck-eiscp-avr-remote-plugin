# Changelog

## [1.6.0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/compare/v1.5.2...v1.6.0) (2026-12-07)


### Features

* switch 4K upscaling from the deck, and add a Super Resolution dial ([4d82852](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/4d82852add12d41073ce4b474a9b039ddda1558a))


### Build System

* **deps:** normalize package-lock.json peer metadata [skip ci] ([0cb4035](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/0cb403569a2d5fb59cdb54866e6b2302fd7c2de8))

## [1.5.2](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/compare/v1.5.1...v1.5.2) (2026-12-07)


### Build System

* bump the npm-dependencies group across 1 directory with 9 updates ([3b0b870](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/3b0b870fde949e25b5a9152c961a7c4039af28cd))
* bump the npm-dependencies group across 1 directory with 9 updates ([af09e3d](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/af09e3d68fb1d65303994faac3e78d72066860e2))


### Continuous Integration

* bump the github-actions group across 1 directory with 4 updates ([2de35ab](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/2de35ab30ad568a4d2e3d1d0817e6dd33c4e6d5d))

## [1.5.1](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/compare/v1.5.0...v1.5.1) (2026-12-07)


### Documentation

* split CLAUDE.md into topic files read on demand ([c8b1be5](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/c8b1be5c58c761fdea0d4e759592b6b3a245d5c2))


### Build System

* **deps:** upgrade @elgato/streamdeck to 3.0.7 ([03a5460](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/03a5460790806ee4dc78fe86a27568439d5a72d0))
* **deps:** upgrade @elgato/streamdeck to 3.0.7, split CLAUDE.md ([b46a855](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/b46a8556bc17b797df159c1bcf6ea8977f4f52f3))

## [1.5.0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/compare/v1.4.0...v1.5.0) (2026-12-06)


### Features

* **net:** bind receiver connections to a chosen network interface ([425543b](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/425543bffc2113ab604da6bc6df8f0887fc90adc))
* **net:** try the next priority interface, warn on rp_filter and on a failed settings load ([f9030aa](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/f9030aad0401889b88835c6abe3c35dea8a971f8))
* **ui:** add an Advanced section for the network interface binding ([8458da8](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/8458da8354fec14cc32793f6bbd2ea83950b64fb))
* **ui:** allow inline script for OpenDeck and retry the device list ([c87808f](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/c87808ffe1cfb631ee11e4e6a98ca925843f86a0))


### Bug Fixes

* **test:** make name-store and discovery SDK-free ([eee5529](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/eee55295cd9f0ac470d406eb554340598a658318))


### Documentation

* **net:** correct the macOS spike result with a real OpenVPN route ([0908fb8](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/0908fb827496c68a0267a20e647c14af80db31de))
* **net:** document the interface binding and the flaky full suite ([b422457](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/b422457b1f31ddb1f49282425bb13310559fc28e))
* **net:** record the interface-binding spike for VPN route bypass ([290a7d0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/290a7d0379fbc4010c85b231b0970086d87bb1a5))
* record the Linux, OpenDeck and macOS TLS measurements ([f61687c](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/f61687ca4660237768a107e9d1c1593a72235ac3))
* **security:** point the dependency scan section at the accepted advisories ([b21c5a9](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/b21c5a95fe108d63450cd6309a66503fcbd879a8))


### Build System

* **deps:** accept the zod advisory until the SDK 3 upgrade ([8a775f8](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/8a775f898f760639b76df3ad3cb2daa8198ad39c))
* **deps:** update brace-expansion, fast-uri, serialize-javascript, ws, terser and @elgato/cli ([c535ecb](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/c535ecbe832956995689393f46e0ef8abfcba13c))
* **devenv:** update devenv modules to match CLI 2.4 ([9a09c66](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/9a09c664591c36bdc704108ad17514c21a3783ae))
* **koffi:** ship koffi as files next to the bundle, never inside it ([7d8d8d8](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/7d8d8d8f8d6065c4a6f80afa24fd125b0ecdd8ba))

## [1.4.0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/compare/v1.3.0...v1.4.0) (2026-08-09)


### Features

* **image:** read a cover's colour and a half-resolution copy of it ([6458c23](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/6458c23a683a3333423d19d065ada7bfbf0476fc))
* **ui:** keep the touch strip's crop off people's faces ([e0fe881](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/e0fe881f8e1eb6d448e2d2a55015e2b1310e4eb1))
* **ui:** let the Now Playing dial switch face-aware cropping off ([91c38dc](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/91c38dcc0675f4fe43be7818d99c990431b7b805))


### Documentation

* record what real album art did to the face-aware crop ([060213a](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/060213a70db2a12a563f8b289a5384d2c76785ab))

## [1.3.0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/compare/v1.2.0...v1.3.0) (2026-08-09)


### Features

* **actions:** add a Now Playing key and offer the preview in every PI ([9f20f7d](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/9f20f7d8b425e2b7c08c6b0590b91265bcfef91a))
* **eiscp:** fetch cover art over HTTP, without ever setting the device's mode ([0219c1e](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/0219c1e7b5331c27a9a2b47b78c0ee1869bda2e6))
* **eiscp:** reassemble the receiver's cover art, bounded and self-verifying ([38a42cd](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/38a42cdae7718cc56060b4a9906292690b83b71a))
* **eiscp:** record a change of playback state ([9816364](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/98163648a029d6766b7ccd4b4c04fdfebf806d46))
* **eiscp:** track now-playing metadata pushed by the receiver ([75a6952](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/75a69529cbe42b92a59f6e099766c555392a61a6))
* **ui:** add a Now Playing dial with cover and progress bar ([4257262](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/4257262c4747e62a5f734172984fdd352d40e843))
* **ui:** assign now-playing roles across adjacent touch strips ([f63f57f](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/f63f57fb26d392a24899c0eebc046c3a4c3c6bde))
* **ui:** composite cover art with a scrim and a glyph into one image ([eb94f94](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/eb94f94fef0389ed72a1721c345ea08283398fe1))
* **ui:** draw the elapsed fraction on a key, as a ring or a bar ([1b3ed84](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/1b3ed849377e1b123cd7b51ebe28fac3e1fb205f))
* **ui:** let adjacent dials share one now-playing display ([d43ea08](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/d43ea0801c0850518f90ac7a0f6d19cac0c16188))
* **ui:** let any element briefly show what just started playing ([7d4dd25](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/7d4dd251eec0c20ffe1400a441d1cec248571b01))
* **ui:** let the Now Playing key show its cover ([8e2915f](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/8e2915fb2c6b569a3df4883884b22e80e35e51dc))
* **ui:** pick the progress colour from the cover it will sit on ([52aae93](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/52aae93a88ef7ca41563d4c28083342d8aee5a79))
* **ui:** read a cover's brightness without taking a dependency ([dcf0189](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/dcf018959b9847c8513f8e6b65cb1a087412adcc))


### Bug Fixes

* **eiscp:** confirm what is playing before announcing it ([4777e21](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/4777e21112b0a13ecb301d4b792eb5597d8bfd63))
* **eiscp:** give the now-playing state a lifetime it survives ([df0b8b3](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/df0b8b39b7701a3ebdb3a931541b4789c0409090))
* **eiscp:** strip JPEG application segments on receipt ([96f79d0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/96f79d0e3d0b61bd98b379bb21dcd7128adb16aa))
* **ui:** stop the cover sticking to the strip, and stop querying NTC ([6a394ef](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/6a394ef1c9b9092504754e376d71153736432923))


### Performance

* **eiscp:** cap the query rate per receiver and cache the cover by content ([ca62b4b](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/ca62b4b77d7b3dc66ede25418b481d5ff8f7a368))


### Refactoring

* **ui:** order the Property Inspector by how its settings are used ([7015e41](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/7015e41c236a037ddf670452492e683a36152a5b))
* **ui:** spend spare strip segments on text, not on the cover ([c321e33](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/c321e33f12b877caf1d2bc5fafe374710494aad3))


### Documentation

* record what the receiver and the deck actually do with metadata ([b4a6da7](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/b4a6da708573c18b61436784afb5ad2575acf229))
* record what the receiver and the renderer actually do ([ad0efc7](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/ad0efc784f7be5047e007ff6d1e340a1ed509c89))


### Build System

* **ts:** make unreachable code an error, not a suggestion ([dfcb42c](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/dfcb42ca9cfee1f7e487da9963f92ec7bc639652))

## [1.2.0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/compare/v1.1.0...v1.2.0) (2026-08-09)


### Features

* **names:** let the user name an option the receiver names badly ([f58a515](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/f58a5152169ed3ff574b0612ac2c88d4d3295cc5))
* **ui:** put the option names in the panel that discovers them ([6e0fa24](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/6e0fa24ffaba659478505bc8d0bf00760b812137))


### Bug Fixes

* **ui:** adding an option to the editor is a local act ([482d7ff](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/482d7ff30242ccbd1faee3e7513ec23237bf182d))
* **ui:** make the panel's own text legible ([8754e92](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/8754e926c91b0f2edc859e2e5dbc739f426e1a59))

## [1.1.0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/compare/v1.0.2...v1.1.0) (2026-08-09)


### Features

* **sweep:** silence the receiver before walking its inputs ([74e81a4](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/74e81a47466eb4b9605b4cff5f7b9482bf5fa377))


### Bug Fixes

* **names:** a playing source is not a listening mode ([535afb3](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/535afb3786a14e28f1011c815dac319a2c40b267))
* **names:** name the input a refused readout belonged to ([82adae6](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/82adae661beaeabf676a9cff21d8a1fe9e2bccc9))
* **names:** stop learning a track title as the listening mode ([095e5be](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/095e5be1c5761a0900752c570e43a966a02f643d))
* **names:** the display does not belong to the input that is selected ([dc21bc8](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/dc21bc83c4af2265bee326b3f9ce2b918cb4af9b))
* **protocol:** decode device text as UTF-8 instead of masking the high bit ([b139775](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/b13977515910401aebbcbf9dabdbb871c03ccba7))
* **registry:** move hand-written spec-label logic out of the generated file ([fbaf3fe](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/fbaf3fe14037d925da9c5295ff921ccadb453253))
* **sweep:** ask what the transport is doing when nothing was broadcast ([c9e50f4](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/c9e50f4010556d0dc6fcae9a8161a32ebb7ee6ed))


### Refactoring

* **names:** put the exact label comparisons where the spec labels live ([dde327b](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/dde327b293db6821b7380b9fa6668bc8b0b84403))


### Documentation

* correct the bundler-escape note — esbuild is not the only option ([bf21fb5](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/bf21fb51dc12717ba47785bef3cf10735df61d10))


### Build System

* **deps:** stop proposing TypeScript majors, and say when to stop ignoring them ([b000f49](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/b000f496816e1f31189a517eb12635c10f18080b))
* **deps:** take the two dev-dependency patches osv-scanner flags ([c449ea8](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/c449ea80ce693ed9d4d77dcd04704a415619581d))
* **hooks:** refuse to commit sources containing raw control bytes ([9f8738c](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/9f8738c8052975191c6fcd3cc5f6731e7dabf080))

## [1.0.2](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/compare/v1.0.1...v1.0.2) (2026-07-26)


### Bug Fixes

* **discover:** report what the sweep found, not how many steps it took ([2d59623](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/2d59623401b31e7f4d5cca5adaa62ded54b956a9))

## [1.0.1](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/compare/v1.0.0...v1.0.1) (2026-07-26)


### Build System

* **deps:** pull in the dependency updates, minus TypeScript 7 ([a33401c](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/a33401c531b5d2721771b3603ab8fa59256df500))


### Chores

* release 1.0.1 ([5a03fd0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/5a03fd0902bc795a889be4050845070c747d2162))

## [1.0.0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/compare/v0.3.0...v1.0.0) (2026-07-26)


### Features

* **names:** re-measure a doubtful input name and take the majority ([56a27d9](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/56a27d91eefc841312ceb9d847ec269826ddb036))
* pre-fill new actions with the last used receiver ([39123f8](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/39123f8575f8b933c0f998e011231e8d9066b972))
* show the receiver's power state on every key and dial ([9ab9b9f](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/9ab9b9f07c17e91f066c5813372e16f9bb522ee4))


### Bug Fixes

* **names:** stop learning the volume and tone readout as an input name ([9019974](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/90199747a73432dab751f2c2b16871778f8764f1))
* repair plugin launch and make the PI usable when the plugin is down ([84e2033](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/84e20330b22e2dbfc2ad1634dba5a42e7534c34c))
* **security:** bound and sanitise device-supplied data ([3be9098](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/3be9098713d786bdf1934dae6b657a027fe81603))
* **security:** bound the eISCP receive path ([f5015e4](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/f5015e493190c64c2ddf5c1d648be07f509ec0c5))
* **security:** guard against amplifying PI messages into unbounded work ([1cc713f](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/1cc713fd86daf313091d66b7093ec79f6e8b8ec1))
* **security:** harden the dev-only scanner and DNS-SD tooling ([81d9822](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/81d98225441ba2159f207ff0a058283adb31e39b))
* **security:** keep the plugin alive when a promise escapes ([6cb7357](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/6cb73574b15d73e13710c158a0d341368dae0d68))
* **security:** never ship the Node inspector or TRACE logging ([c66c98d](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/c66c98d911966f6ee72a03a0f389f3800f1379d2))
* **security:** validate and bound eISCP discovery input ([7d41a3c](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/7d41a3ceb9d9d677b057d45f88d405787938d24e))
* **security:** validate outbound commands and the configured device IP ([611c152](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/611c152b31843296bccb9d961445f17bfa87a97f))
* **security:** vendor sdpi-components and add a CSP to every PI ([06235b1](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/06235b15a26fc380d2f25f8bff3eb251663f02c0))
* **test:** stop the sweep replay from starving its own socket reads ([62499fb](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/62499fb0ef20d963e8667bd33cc714b61fff5474))


### Documentation

* **security:** add the review report, threat model and dependency fixes ([5151e22](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/5151e22c0b8a5d0713bf70febc29d9026b95860b))


### Chores

* release 1.0.0 ([de25e81](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/de25e814ff91ead0df50afb4496c98c2becab92e))

## [0.3.0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/compare/v0.2.0...v0.3.0) (2026-07-20)


### ⚠ BREAKING CHANGES

* **actions:** actions without a configured device IP no longer target 10.2.0.32; users must pick a receiver in the Property Inspector once.

### Features

* **actions:** treat a missing device IP as unconfigured ([bdb0b50](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/bdb0b50f7dca26c47738f7beb36f404fa0854bb8))
* **eiscp:** evict long-disconnected clients from the pool ([e1ed7fc](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/e1ed7fc036f220db06f8470e16c5a27436f74ee3))


### Bug Fixes

* **actions:** clear stuck degraded titles; make the connect timeout real ([3e0b685](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/3e0b685f8e429abcda057850b829030993ead2c9))
* **actions:** close the remaining adversarial-review findings ([0c319f3](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/0c319f3cec576ec358860e26981e025fe5213884))
* **actions:** guard re-binds against stale continuations and typing floods ([a6cf9d3](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/a6cf9d3248bbb40ce554b5e339d55069672b36e4))
* **actions:** name-store persist retry, sweep restore, PI watchdog ([ad39b3e](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/ad39b3e6abd98c7fe72d0d9eff41d0a232686990))
* **actions:** stop dropping SDK promise rejections ([bca4e7f](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/bca4e7f38ef490c3ef9436acfe8f5cb580cc7c02))
* **actions:** surface a failed restore after a successful sweep ([e865b18](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/e865b189defb98f75bf6dbe0735e12c55086b5fe))
* **adapter:** stop importing the SDK for logging in the adapter layer ([c5af66c](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/c5af66c3c0ab8c928648025250cc337c4377172a))
* **discovery:** stop silencing dnssd and per-IP connect errors ([205e89b](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/205e89bacf2e0d98aab8dd5cad9c55101e6245eb))
* **discovery:** surface broadcast-discovery socket errors ([b77a2b1](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/b77a2b1f28d0a080676870346143b31a1b0e6611))
* **eiscp:** close two eviction races found by the adversarial review ([e2a869b](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/e2a869b428efb624e1f1f801cf55d7afe81ee68c))
* **eiscp:** guard error re-emit and subscriber dispatch ([5b5e82f](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/5b5e82f815f5841de63fdf730fc0054c10c6141e))
* **eiscp:** harden the transport socket lifecycle ([19fb540](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/19fb540548ff4471d7aca5bb0df6874dd7d09f2e))
* **eiscp:** honest delivery feedback for sent commands ([54b7ddb](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/54b7ddbebc10196aeb87efedfa90dbebb72fd2a7))
* **eiscp:** query timeout context, fail fast on close, log garbage ([dd1d749](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/dd1d749a93d5d87f3c6b5081fac85b37b81a2146))
* **eiscp:** share one in-flight connect across concurrent callers ([0482712](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/04827129d30af8948a153bae9d691f7de4cd8c7d))
* **pi:** make the Auto-Discover text readable and trim the scrollbar ([868316c](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/868316c0b6ed31d12d2b3fd4d17640386ddf3bc0))


### Refactoring

* **actions:** close the any-hole in the settings index signature ([ad75e1c](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/ad75e1c36953cccfe8dd9fb241332603c8eb11d0))
* **actions:** discriminate DedicatedSpec and derive literal ids ([304d27f](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/304d27fbf3bf197e1301c86a88eec9560fdee837))
* **actions:** pull stepper ranges from the command registry ([bf05117](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/bf05117ea3c65e8a1160946e6b2acc0ac1ce7321))
* **discovery:** extract DeviceTracker, replace the test theater ([423d7da](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/423d7da9f42484bb5f8d521f4c3b88b5fe5d8659))
* **discovery:** snapshot immutability, DeviceId, rename collisions ([085d21e](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/085d21e591aab44c7792d62cc815d8d6b2adc94b))
* **eiscp:** bind typed event maps to the emitters ([1253478](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/12534782be2688a7842ef6020033e09b2a271688))
* **eiscp:** connection-manager and client API hygiene ([addcc16](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/addcc165ea4b49a1f04de9599c3245605b9e0a95))
* **eiscp:** discriminate CommandDef and inbound frames ([2e74738](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/2e747385510f796a6015ab742fef9da6fef530a6))
* **eiscp:** make the command registry the single label source ([1ec7405](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/1ec74059d7c128ced6629a04ab5e2c55f8b98e92))


### Documentation

* add the 2026-06 review implementation plan ([45787e4](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/45787e4fd275599ecf60834fcb3e3db039f4d78f))
* correct factually wrong comments, remove narration noise ([396609f](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/396609f60e62ad8c48c74a82e870d91a0fa326d3))
* **marketing:** refresh plugin icon and add deck rendering 🤖 ([4ed6d18](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/4ed6d189147f7ac398102299bfdacbb68e1f4d52))
* update CLAUDE.md to match the current code and verified behaviour ([70bdc40](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/70bdc400170aa10252de436323eb0dc972ae81f5))


### Build System

* bump tar to 7.5.20 to clear the osv-scanner pre-push gate ([b7935f7](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/b7935f77277016df070a3de858ccfab3e56274c0))
* bump the npm-dependencies group across 1 directory with 3 updates ([f000228](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/f000228c1b7a385f44796b9bc90f87c7a854c80a))
* **deps:** normalize package-lock.json peer metadata [skip ci] ([60c25ff](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/60c25ffaec96188b6f35681929a8a24166feaaf9))
* enable noUncheckedIndexedAccess ([3c34439](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/3c34439c7e830a48905d2796e7bb4c6b46be2289))
* typecheck tests and scripts, fix the errors this reveals ([aa0a128](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/aa0a1286d729a119263509c847a70d29251be620))


### Continuous Integration

* bump actions/checkout in the github-actions group across 1 directory ([7744c1a](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/7744c1ac1b83e150ef8492aedda2110487fa36e1))
* don't fail the build on flaky deps.dev license scan 🤖 ([f750475](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/f750475c9e1b10c891a3ae1c160b22f20075b4de))
* run the test suite on macOS too ([824ac43](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/824ac4394f3b421ccb2fac0cbce1a3d424062509))

## [0.2.0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/compare/v0.1.0...v0.2.0) (2026-06-04)


### ⚠ BREAKING CHANGES

* **plugin:** the plugin's user-facing name changes.

### Features

* **actions:** add command registry, connection manager, and universal actions ([88d6b26](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/88d6b26ce877fa792dd776a901bd8072b438a759))
* **actions:** add status feedback, logging, pre-built components, icons, and dynamic PI ([91365e0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/91365e0b58299e6c6dee0981bba868ecc0429892))
* **actions:** learn receiver option names and add Stream Deck+ dials ([cfc1042](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/cfc1042e3589dbf3f8966f1fd6355c259f8de4a5))
* add eISCP and AirPlay device adapters with discovery ([85e71a4](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/85e71a4c5e6cb635d263a6e524637ca6a87c91ff))
* **discovery:** add unified device discovery (TCP scan, incremental updates) ([de575ea](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/de575eafab4a71768f4c0d1fe3db74ab1a426393))
* **manifest:** target the Node 24 runtime (Stream Deck 7.1+) ([d534e8e](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/d534e8e204438973f2f3dc1a85e1a59eed0ac514))


### Bug Fixes

* **pi:** populate Device IP dropdown via datasource; resize marketplace icon ([1205725](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/12057253adfa488d6a433a52c0e9e7c5f1496c93))


### Refactoring

* **plugin:** rename to "eISCP AV Receiver Remote Control" ([3027d65](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/3027d6581625c1eb96d9bee75c6c6b3c952adaba))


### Documentation

* **contributing:** document commit conventions and scopes ([742aad6](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/742aad62e7c2a19a14efc27d4a0364438b930c9d))
* **contributing:** document the AI-assistance commit convention ([e7081b1](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/e7081b102dfa3dfb8c37e6c18e564aee7f99cbc6))
* **eiscp:** add the eISCP command reference ([28b1ba7](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/28b1ba791583c8cdfb14b2c8fdfde07cc47058d9))
* **project:** document publishing, installation, and Marketplace listing ([a84f159](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/a84f1597bca3a28d0b7656d7d1dda86c82fd0096))
* **project:** note hobby-project status and fork/rename guidance ([edbe4e0](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/edbe4e014fefac5d7217cf42469fa0dd20a0aca0))
* **project:** record verified OpenDeck Linux compatibility ([a2fad99](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/a2fad99b83da78c05e1820b5c3179c79cc4e5718))


### Build System

* **deps:** bump dependencies via Dependabot ([87e7c32](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/87e7c32b3260bb15e94e524c39d8f8c8ef01cf9d))
* **deps:** bump grouped npm dependencies via Dependabot ([056b970](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/056b9703885efec5f8e1e802c4faba6977e1f6d8))
* derive the 4-part manifest version from package.json ([f428f7a](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/f428f7ad944c80b933deeea247f98cd45ea5ef13))
* exclude dev artefacts from the packed bundle via .sdignore ([5f8e077](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/5f8e0773cf3c527a9cbce00c6eb6fa5a4708a810))
* load @types/node so node globals typecheck ([6efd7db](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/6efd7db863d5c404cc11916c8fd10e323e94924e))
* **release:** add package metadata, license, README, and packaging scripts ([670bda7](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/670bda702072df5af0039fe26a12b1d086e6c671))


### Continuous Integration

* add SHA-pinned devenv workflows and OSV scanning ([8296dce](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/8296dcee041b444e1ce384f183f8f954a8e64d5d))
* align release workflows with Node 24 and fix the schema check ([bf31095](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/bf31095c74c0f2086ed92b4d603034b51b4ed228))
* automate releases with release-please ([f5758dc](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/f5758dc745bd964697043a66a47a14ed0e04b097))
* gate the build on a standalone typecheck ([8e1623e](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/8e1623eaefe4320565d3fcb4dcbfbb43dbb87cf0))
* harden Dependabot updates (cooldown, lockfile normalization) ([a30815d](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/a30815d863813e8fef17bfc937c2bf605041d4a7))
* keep release-please in the 0.x range ([8ebe9c7](https://github.com/geggo98/stream-deck-eiscp-avr-remote-plugin/commit/8ebe9c77c26867abe56dbe2923ae1846a8296cd3))
