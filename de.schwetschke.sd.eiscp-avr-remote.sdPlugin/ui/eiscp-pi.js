/**
 * Shared Property Inspector helpers.
 *
 * Populates command/parameter dropdowns from window.EISCP_COMMANDS (generated
 * by `npm run generate:commands` into commands.js) so the PI never has to be
 * hand-synced with the registry. Load order in each PI:
 *   sdpi-components.js  ->  commands.js  ->  eiscp-pi.js  ->  init/<pi-name>.js
 *
 * The per-PI init script is a separate file rather than an inline <script>
 * because the PIs carry a Content-Security-Policy that refuses inline script
 * (see SECURITY.md). Shared styling lives in eiscp-pi.css.
 */
(function () {
	"use strict";

	const COMMANDS = () => window.EISCP_COMMANDS || [];

	/** How long to wait for the plugin's device-list reply before offering a way out. */
	/** The appended block of plugin-wide settings; one per panel. */
	const SHARED_SETTINGS_ID = "eiscpSharedSettings";
	const DEVICE_LIST_TIMEOUT_MS = 6000;
	// When the first request is lost, ask again. OpenDeck drops a message the PI sends
	// before its `propertyInspectorDidAppear` (measured 2026-12-06 on OpenDeck 2.14.3: the
	// first `getDevices` got no answer, a repeat after the PI had appeared did). Stream
	// Deck does not need this, so the retries stop at the first reply; both delays sit
	// inside DEVICE_LIST_TIMEOUT_MS so the manual-IP fallback still comes last.
	const DEVICE_LIST_RETRY_MS = [1500, 3500];

	/**
	 * Re-send the device-list request after each delay until `isAnswered()` is true.
	 * `schedule` is `setTimeout`-shaped; injected so a test needs no real clock.
	 * @returns a function that cancels the timers still pending.
	 */
	function retryDeviceList(send, isAnswered, delays, schedule, cancel) {
		const ids = delays.map((ms) =>
			schedule(() => {
				if (!isAnswered()) send();
			}, ms),
		);
		return () => ids.forEach((id) => cancel(id));
	}

	// Anything that depends on "is a usable device IP configured?" registers here:
	// the Device IP select, the custom-IP field and the plugin-wide global setting
	// can each change it, and the Auto-Discover button has to follow.
	const ipListeners = new Set();
	function onEffectiveIpChanged(fn) {
		ipListeners.add(fn);
		fn();
	}
	function notifyIpChanged() {
		for (const fn of ipListeners) {
			try {
				fn();
			} catch (e) {
				/* a broken listener must not stop the others */
			}
		}
	}

	// The plugin-wide fallback IP (global settings). resolveDeviceIp() in the
	// plugin falls back to it, so an action with nothing selected can still be
	// perfectly functional — the PI must not claim otherwise.
	let globalDeviceIp = "";
	try {
		SDPIComponents.streamDeckClient
			.getGlobalSettings()
			.then((gs) => {
				globalDeviceIp = (gs && gs.deviceIp) || "";
				notifyIpChanged();
			})
			.catch(() => {
				/* leave the fallback empty */
			});
	} catch (e) {
		/* sdpi client not ready; the per-action value is still evaluated */
	}

	/** The IP this action would actually use, mirroring the plugin's resolveDeviceIp. */
	function effectiveDeviceIp() {
		const sel = document.querySelector('[setting="deviceIp"]');
		const custom = document.querySelector('[setting="customIp"]');
		const selected = sel && sel.value ? String(sel.value) : "";
		if (selected && selected !== "custom") return selected;
		const manual = custom && custom.value ? String(custom.value).trim() : "";
		if (manual) return manual;
		return globalDeviceIp;
	}

	/** Show/hide a "Custom..." text field when its select is set to "custom". */
	function setupCustomToggle(selectSetting, customItemId, isForced) {
		const selectEl = document.querySelector('[setting="' + selectSetting + '"]');
		const customItem = document.getElementById(customItemId);
		if (!selectEl || !customItem) return;
		const update = () => {
			const on = selectEl.value === "custom" || (isForced && isForced());
			customItem.style.display = on ? "block" : "none";
		};
		selectEl.addEventListener("valuechange", update);
		setTimeout(update, 200);
		return update;
	}

	/**
	 * Show `targets` only while `select` holds one of `values`.
	 *
	 * The dropdown-shaped twin of `revealWhen`, and it needs the same care about
	 * timing: the value arrives after the component has upgraded, so until it does the
	 * declared `default` is a better guess than "none of them" — otherwise a panel
	 * opens with its dependent controls hidden and they appear a moment later.
	 */
	function revealWhenValue(select, values, targets) {
		if (!select || !targets || targets.length === 0) return;
		const wanted = Array.isArray(values) ? values : [values];
		const sync = () => {
			const current =
				select.value === undefined || select.value === null ? select.getAttribute("default") : select.value;
			const on = wanted.indexOf(current) !== -1;
			for (const el of targets) el.style.display = on ? "" : "none";
		};
		select.addEventListener("valuechange", sync);
		let tries = 0;
		const settle = setInterval(() => {
			sync();
			if (++tries > 20) clearInterval(settle);
		}, 100);
		sync();
	}

	/**
	 * Show `targets` only while `toggle` is on, and keep saying so as settings arrive.
	 *
	 * An inert slider under a switched-off checkbox invites the reading that it does
	 * something on its own, so the dependent controls are hidden rather than disabled.
	 */
	function revealWhen(toggle, targets) {
		if (!toggle || !targets || targets.length === 0) return;
		const sync = () => {
			// The value arrives late (settings are fetched after the upgrade), so read the
			// property rather than the attribute and re-check on every change. Until it
			// does arrive the declared default is the better guess than "off": a checkbox
			// that defaults to on would otherwise hide its own dependants on every open,
			// for as long as the poll below takes to notice.
			const on =
				toggle.value === undefined || toggle.value === null
					? toggle.getAttribute("default") === "true"
					: toggle.value === true || toggle.value === "true";
			for (const el of targets) el.style.display = on ? "" : "none";
		};
		toggle.addEventListener("valuechange", sync);
		// Settings land asynchronously; poll briefly rather than guess a delay.
		let tries = 0;
		const settle = setInterval(() => {
			sync();
			if (++tries > 20) clearInterval(settle);
		}, 100);
		sync();
	}

	/**
	 * Inject the shared Device IP selector + custom-IP field into a container.
	 *
	 * `options.trackChange: false` drops the short track-change display from the shared
	 * block. For the Now Playing dial that setting is not merely redundant — it *is*
	 * membership in the cooperating panel group (see `joinStrip`), so a dial that already
	 * shows the track permanently must not be able to join one.
	 */
	function renderDeviceIp(containerId, options) {
		const c = document.getElementById(containerId);
		if (!c) return;
		// sdpi-select renders only the options present at first paint and ignores
		// any injected via innerHTML or appended later, so a hand-built dropdown
		// stays empty. Use the sdpi-components "datasource" round-trip instead: the
		// plugin answers a "getDevices" request with the discovered receivers (see
		// src/actions/pi-devices.ts); hot-reload lets it push the list as discovery
		// completes. The list includes a "Custom IP…" entry that reveals the field.
		c.innerHTML =
			'<sdpi-item label="Device IP">' +
			'  <sdpi-select setting="deviceIp" placeholder="Select device"' +
			'    datasource="getDevices" loading="Scanning the network…" hot-reload></sdpi-select>' +
			"</sdpi-item>" +
			'<div id="deviceIpScanning" class="pi-hint" style="display:none;">' +
			"  Scanning for more devices…" +
			"</div>" +
			'<div class="sdpi-item" id="deviceIpFallback" style="display:none; margin:2px 4px 6px;">' +
			'  <span id="deviceIpHint" class="pi-warn"></span>' +
			"</div>" +
			'<div class="sdpi-item" style="justify-content:flex-end; margin:0 4px 4px;">' +
			'  <button id="manualIpBtn" style="font-size:12px;">Enter IP manually</button>' +
			"</div>" +
			'<sdpi-item label="Custom IP" id="customIpItem" style="display:none;">' +
			'  <sdpi-textfield setting="customIp" placeholder="192.168.1.100"></sdpi-textfield>' +
			"</sdpi-item>" +
			"";

		// Everything below is the same for every action, and it belongs *after* whatever
		// the page itself offers: the device comes first, then what this element does,
		// then the settings that apply to the whole plugin. Appended to the body rather
		// than injected at the top, so no Property Inspector has to spell the order out.
		let extras = document.getElementById(SHARED_SETTINGS_ID);
		if (!extras) {
			extras = document.createElement("div");
			extras.id = SHARED_SETTINGS_ID;
			document.body.appendChild(extras);
		}
		extras.innerHTML =
			'<sdpi-item label="Standby">' +
			'  <div class="pi-check">' +
			'    <input type="checkbox" id="wakeOnPress" checked>' +
			'    <label for="wakeOnPress">Wake the receiver when a key is pressed</label>' +
			"  </div>" +
			"</sdpi-item>" +
			'<div class="pi-hint">' +
			"  In standby the receiver ignores everything except power and input selection," +
			"  so keys are shown dimmed and a press wakes it first." +
			"</div>" +
			// Now-playing preview. Bound with plain `setting=` because these are
			// per-action settings — deliberately NOT sdpi's `global` attribute, which
			// keeps a snapshot of the whole settings object taken when the panel opened
			// and writes all of it back; that is how a PI left open during name
			// discovery once reverted the learned names.
			'<sdpi-item label="Now playing" class="js-track-change">' +
			'  <sdpi-checkbox setting="showOnTrackChange"' +
			'    label="Show briefly when the track changes"></sdpi-checkbox>' +
			"</sdpi-item>" +
			'<sdpi-item label="Show for" id="trackChangeSecondsItem" class="js-track-change" style="display:none;">' +
			'  <sdpi-range setting="trackChangeSeconds" min="1" max="30" step="1"' +
			'    default="5" showlabels></sdpi-range>' +
			"</sdpi-item>" +
			'<div class="pi-hint js-track-change">' +
			"  Replaces this element's own face with the title, artist and cover art for a" +
			"  few seconds, then puts it back. Only on a track change — not while the" +
			"  time counts up." +
			"</div>" +
			'<div class="pi-hint js-track-change">' +
			"  Dials that sit next to each other and watch the same receiver share one" +
			"  display: one shows the cover, the others the title and artist, and a title" +
			"  too long for one of them carries on across the next. They come back together," +
			"  after the longest time any of them is set to." +
			"</div>" +
			'<sdpi-item label="Cover art">' +
			'  <div class="pi-check">' +
			'    <input type="checkbox" id="coverOverHttp" checked>' +
			'    <label for="coverOverHttp">Fetch cover art from the receiver\'s web server</label>' +
			"  </div>" +
			"</sdpi-item>" +
			'<div class="pi-hint">' +
			"  Faster and far lighter on the receiver than the copy it streams over the" +
			"  control connection, and it means a cover is there straight away instead of" +
			"  only after the next track. Whichever way the receiver is set to deliver" +
			"  artwork is left alone \u2014 that setting is shared with every other app on" +
			"  your network." +
			"</div>" +
			// Everything about interface binding sits in this one closed section; the
			// body is built on first open (see setupNetworkBinding), so a panel that
			// never opens it asks the plugin nothing.
			'<details id="netBindingDetails" class="pi-advanced">' +
			"  <summary>Advanced</summary>" +
			'  <div class="pi-hint">' +
			"    Network interface: choose which network connection the plugin uses to reach the" +
			"    receiver. Only needed when a VPN sends the receiver\u2019s address into the tunnel" +
			"    and the receiver cannot be reached. Leave it on System routing otherwise." +
			"  </div>" +
			'  <div class="pi-warn">' +
			"    On Linux a bound connection leaves outside the tunnel: it passes a VPN" +
			"    kill switch that works with routes or allows the LAN. A strict firewall" +
			"    kill switch still blocks it: the connection then times out." +
			"  </div>" +
			'  <div id="netBindingBody" class="pi-nb"></div>' +
			"</details>";

		// Applied here rather than left out of the markup above, so that assignment stays
		// a single concatenated expression — `tests/pi-shared-block.test.ts` evaluates it
		// whole, and it is the only check this panel's structure gets.
		if (options && options.trackChange === false) {
			for (const el of extras.querySelectorAll(".js-track-change")) el.style.display = "none";
		}

		// The manual field must be reachable *without* the plugin: it used to appear
		// only when the dropdown's "Custom IP…" entry was selected, and that entry
		// arrives in the plugin's reply — so when the plugin was not answering there
		// was no way to type an address at all. An escape hatch cannot depend on the
		// thing it is an escape hatch from.
		let manualForced = false;
		const refreshCustomVisibility = setupCustomToggle("deviceIp", "customIpItem", () => manualForced);
		const manualBtn = c.querySelector("#manualIpBtn");
		if (manualBtn) {
			manualBtn.addEventListener("click", () => {
				manualForced = true;
				if (refreshCustomVisibility) refreshCustomVisibility();
				const field = document.querySelector('[setting="customIp"]');
				if (field && typeof field.focus === "function") field.focus();
			});
		}

		// The wake-on-press switch. Read straight from the global settings, but
		// written back through the plugin (see src/actions/pi-wake.ts): a
		// `global`-bound component would rewrite the whole settings object from a
		// snapshot taken when this panel opened, and take the learned names with it.
		const wake = extras.querySelector("#wakeOnPress");
		if (wake) {
			try {
				SDPIComponents.streamDeckClient
					.getGlobalSettings()
					.then((gs) => {
						// Absent means on: waking is the default.
						wake.checked = !gs || gs.wakeOnPress !== false;
					})
					.catch(() => {
						/* leave it at the default */
					});
				wake.addEventListener("change", () => {
					SDPIComponents.streamDeckClient.send("sendToPlugin", {
						event: "setWakeOnPress",
						value: wake.checked,
					});
				});
				// A rejected write is answered with the value that is actually stored.
				SDPIComponents.streamDeckClient.sendToPropertyInspector.subscribe((ev) => {
					const p = ev && ev.payload ? ev.payload : ev;
					if (!p || p.event !== "setWakeOnPress") return;
					wake.checked = p.value !== false;
				});
			} catch (e) {
				/* sdpi client not ready; the checkbox stays at its default */
			}
		}

		// Only offer the duration once the preview is switched on. Skipped when the block
		// is hidden altogether — `revealWhen` would otherwise show the slider again.
		if (!options || options.trackChange !== false) {
			revealWhen(extras.querySelector('[setting="showOnTrackChange"]'), [
				extras.querySelector("#trackChangeSecondsItem"),
			].filter(Boolean));
		}

		// Same round trip as the wake switch above, for the same reason: a `global`-bound
		// input would rewrite the whole settings object from a stale snapshot.
		const cover = extras.querySelector("#coverOverHttp");
		if (cover) {
			try {
				SDPIComponents.streamDeckClient
					.getGlobalSettings()
					.then((gs) => {
						// Absent means on.
						cover.checked = !gs || gs.coverOverHttp !== false;
					})
					.catch(() => {
						/* leave it at the default */
					});
				cover.addEventListener("change", () => {
					SDPIComponents.streamDeckClient.send("sendToPlugin", {
						event: "setCoverOverHttp",
						value: cover.checked,
					});
				});
				SDPIComponents.streamDeckClient.sendToPropertyInspector.subscribe((ev) => {
					const p = ev && ev.payload ? ev.payload : ev;
					if (!p || p.event !== "setCoverOverHttp") return;
					cover.checked = p.value !== false;
				});
			} catch (e) {
				/* sdpi client not ready; the checkbox stays at its default */
			}
		}

		setupNetworkBinding(extras.querySelector("#netBindingDetails"), extras.querySelector("#netBindingBody"));

		// Keep dependent UI (the Auto-Discover button) in step with either input.
		const selectEl = document.querySelector('[setting="deviceIp"]');
		if (selectEl) selectEl.addEventListener("valuechange", notifyIpChanged);
		const customEl = document.querySelector('[setting="customIp"]');
		if (customEl) {
			customEl.addEventListener("valuechange", notifyIpChanged);
			customEl.addEventListener("input", notifyIpChanged);
		}

		// Watchdog: the dropdown shows its "loading" text until the plugin replies,
		// so a plugin that is not running left it on "Scanning the network…" forever
		// with no explanation. Time out, say so, and reveal the manual field. Mirrors
		// the watchdog renderDiscover already had for its own messages.
		const fallback = c.querySelector("#deviceIpFallback");
		const hint = c.querySelector("#deviceIpHint");
		let answered = false;
		const watchdog = setTimeout(() => {
			if (answered) return;
			if (hint) {
				hint.textContent =
					"No device list from the plugin — is it running? Enter the IP manually below.";
			}
			if (fallback) fallback.style.display = "flex";
			manualForced = true;
			if (refreshCustomVisibility) refreshCustomVisibility();
		}, DEVICE_LIST_TIMEOUT_MS);

		retryDeviceList(
			() => {
				try {
					SDPIComponents.streamDeckClient.send("sendToPlugin", { event: "getDevices" });
				} catch (e) {
					/* sdpi client not ready; the watchdog above still offers the manual field */
				}
			},
			() => answered,
			DEVICE_LIST_RETRY_MS,
			setTimeout,
			clearTimeout,
		);

		// The plugin answers immediately from what it already knows (last used
		// receiver, previous scan) and refreshes the list in the background, so the
		// reply carries a `scanning` flag: say that more devices may still turn up
		// instead of leaving a short list looking complete.
		const scanning = c.querySelector("#deviceIpScanning");
		try {
			SDPIComponents.streamDeckClient.sendToPropertyInspector.subscribe((ev) => {
				const p = ev && ev.payload ? ev.payload : ev;
				if (!p || p.event !== "getDevices") return;
				answered = true;
				clearTimeout(watchdog);
				if (fallback) fallback.style.display = "none";
				if (scanning) scanning.style.display = p.scanning ? "block" : "none";
				// An adopted or pre-selected IP arrives with the list; the
				// Auto-Discover button has to notice it.
				setTimeout(notifyIpChanged, 0);
			});
		} catch (e) {
			/* sdpi client not ready; the watchdog still offers the manual field */
		}
	}

	// --- Network interface binding (Advanced) ---------------------------------
	//
	// Plain elements written through sendToPlugin, for the reason the wake switch
	// gives: a `global`-bound sdpi component rewrites the whole settings object.
	// The helpers up to `describeBinding` are pure and exported for the tests.

	const NB_MODES = [
		["system", "System routing (default)"],
		["priority", "Prefer these interfaces"],
		["pinned", "Pin one interface"],
	];

	/** A new array with the entry at `index` moved by `delta`; unchanged when it would fall off an end. */
	function moveEntry(list, index, delta) {
		const to = index + delta;
		if (index < 0 || index >= list.length || to < 0 || to >= list.length) return list.slice();
		const out = list.slice();
		const [item] = out.splice(index, 1);
		out.splice(to, 0, item);
		return out;
	}

	/**
	 * The value for `setNetworkBinding`, or `undefined` while it would be refused:
	 * a priority list needs one name, a pin exactly one. The plugin refuses those
	 * too; asking first keeps a half-finished choice from showing as an error.
	 */
	function bindingValue(model) {
		if (model.mode === "system") return { mode: "system", interfaces: [], onNoneAvailable: "system" };
		if (model.mode === "priority") {
			if (model.order.length === 0) return undefined;
			return { mode: "priority", interfaces: model.order.slice(), onNoneAvailable: model.onNone === "error" ? "error" : "system" };
		}
		if (model.mode === "pinned") {
			if (!model.pinned) return undefined;
			return { mode: "pinned", interfaces: [model.pinned], onNoneAvailable: "system" };
		}
		return undefined;
	}

	/** The editable model out of a plugin reply (settings as stored). */
	function bindingModel(reply) {
		const st = (reply && reply.settings) || {};
		const mode = st.mode === "priority" || st.mode === "pinned" ? st.mode : "system";
		const names = Array.isArray(st.interfaces) ? st.interfaces.filter((n) => typeof n === "string") : [];
		return {
			mode,
			order: mode === "priority" ? names : [],
			pinned: mode === "pinned" ? names[0] || "" : "",
			onNone: st.onNoneAvailable === "error" ? "error" : "system",
		};
	}

	/** Plain-language status lines, each `{ text, warn }`. */
	function describeBinding(reply) {
		const lines = [];
		const status = (reply && reply.status) || {};
		const mech = reply && reply.mechanism;
		const st = (reply && reply.settings) || {};
		if (status.active && status.active.name) {
			const how = status.active.mechanism === "native-device" ? "bound to the device" : "bound to its address";
			lines.push({ text: "In use: " + status.active.name + " (" + status.active.address + "), " + how + ".", warn: false });
		} else if (!st.mode || st.mode === "system") {
			lines.push({ text: "Using system routing.", warn: false });
		} else {
			lines.push({ text: "No interface in use yet; it is chosen when the plugin next connects.", warn: false });
		}
		if (status.lastWarning) lines.push({ text: status.lastWarning, warn: true });
		if (mech === "native-device") {
			const native = status.native;
			if (st.nativeDisabled) {
				lines.push({ text: "Native binding (Linux) is switched off: " + (st.nativeDisabled.reason || "a crash was detected") + ".", warn: true });
			} else if (native === "unavailable") {
				lines.push({ text: "Native binding (Linux) is unavailable; system routing is used.", warn: true });
			} else if (native === "ok") {
				lines.push({ text: "Native binding (Linux): working.", warn: false });
			} else {
				lines.push({ text: "Native binding (Linux): not used yet.", warn: false });
			}
		}
		if (reply && reply.error) lines.push({ text: "Not saved: " + reply.error, warn: true });
		return lines;
	}

	function nbEl(tag, className, text) {
		const el = document.createElement(tag);
		if (className) el.className = className;
		if (text !== undefined) el.textContent = text;
		return el;
	}

	function nbSelect(options, value, onChange) {
		const sel = nbEl("select", "pi-nb-select");
		for (const [v, label] of options) {
			const o = document.createElement("option");
			o.value = v;
			o.textContent = label;
			sel.appendChild(o);
		}
		sel.value = value;
		sel.addEventListener("change", () => onChange(sel.value));
		return sel;
	}

	function nbButton(label, title, onClick, disabled) {
		const b = nbEl("button", "pi-nb-btn", label);
		b.type = "button";
		b.title = title;
		b.disabled = !!disabled;
		b.addEventListener("click", onClick);
		return b;
	}

	/**
	 * Build the section's body. Every name here came off the interface table or the
	 * stored settings, so it goes in through `textContent`, never as markup.
	 */
	function setupNetworkBinding(details, body) {
		if (!details || !body) return;
		let reply;
		let model = bindingModel(undefined);
		let requested = false;

		const send = (event, value) => {
			try {
				const msg = { event };
				if (value !== undefined) msg.value = value;
				SDPIComponents.streamDeckClient.send("sendToPlugin", msg);
			} catch (e) {
				/* sdpi client not ready */
			}
		};
		const commit = () => {
			const value = bindingValue(model);
			if (value) send("setNetworkBinding", value);
			else render();
		};

		function render() {
			body.textContent = "";
			if (!reply) {
				body.appendChild(nbEl("div", "pi-hint", "Asking the plugin…"));
				return;
			}
			const candidates = Array.isArray(reply.candidates) ? reply.candidates : [];
			const suggested = typeof reply.suggested === "string" ? reply.suggested : "";
			const label = (name) => {
				const c = candidates.find((x) => x.name === name);
				return c ? name + " (" + c.address + ")" : name + " (not available)";
			};

			const modeRow = nbEl("div", "pi-nb-row");
			modeRow.appendChild(nbEl("span", "pi-nb-label", "Route through"));
			modeRow.appendChild(
				nbSelect(NB_MODES, model.mode, (mode) => {
					model.mode = mode;
					// A choice with nothing selected would be refused; start from the
					// interface on the receiver's own network when there is one.
					if (mode === "priority" && model.order.length === 0 && suggested) model.order = [suggested];
					if (mode === "pinned" && !model.pinned && suggested) model.pinned = suggested;
					commit();
				}),
			);
			body.appendChild(modeRow);

			if (model.mode === "priority") {
				body.appendChild(nbEl("div", "pi-hint", "The first interface in the list that is connected is used. Order it with the arrows."));
				model.order.forEach((name, i) => {
					const row = nbEl("div", "pi-nb-row");
					row.appendChild(nbEl("span", "pi-nb-name", label(name)));
					row.appendChild(nbButton("↑", "Move up", () => { model.order = moveEntry(model.order, i, -1); commit(); }, i === 0));
					row.appendChild(nbButton("↓", "Move down", () => { model.order = moveEntry(model.order, i, 1); commit(); }, i === model.order.length - 1));
					row.appendChild(nbButton("Remove", "Remove from the list", () => { model.order = model.order.filter((_, j) => j !== i); commit(); }));
					body.appendChild(row);
				});
				const addable = candidates.filter((c) => !model.order.includes(c.name));
				if (addable.length > 0) {
					const addRow = nbEl("div", "pi-nb-row");
					addRow.appendChild(nbEl("span", "pi-nb-label", "Add"));
					addRow.appendChild(
						nbSelect([["", "Choose an interface…"], ...addable.map((c) => [c.name, c.name + " (" + c.address + ")"])], "", (name) => {
							if (!name) return;
							model.order = model.order.concat([name]);
							commit();
						}),
					);
					body.appendChild(addRow);
				}
				if (model.order.length === 0) body.appendChild(nbEl("div", "pi-warn", "Add at least one interface; nothing is saved until then."));
				const noneRow = nbEl("div", "pi-nb-row");
				noneRow.appendChild(nbEl("span", "pi-nb-label", "If none is connected"));
				noneRow.appendChild(
					nbSelect([["system", "Fall back to system routing"], ["error", "Show an error"]], model.onNone, (v) => {
						model.onNone = v;
						commit();
					}),
				);
				body.appendChild(noneRow);
			} else if (model.mode === "pinned") {
				body.appendChild(nbEl("div", "pi-hint", "Only this interface is used. If it is not connected, the connection fails instead of falling back."));
				const names = candidates.map((c) => c.name);
				if (model.pinned && !names.includes(model.pinned)) names.push(model.pinned);
				const pinRow = nbEl("div", "pi-nb-row");
				pinRow.appendChild(nbEl("span", "pi-nb-label", "Interface"));
				pinRow.appendChild(
					nbSelect([["", "Choose an interface…"], ...names.map((n) => [n, label(n)])], model.pinned, (name) => {
						model.pinned = name;
						commit();
					}),
				);
				body.appendChild(pinRow);
				if (!model.pinned) body.appendChild(nbEl("div", "pi-warn", "Choose an interface; nothing is saved until then."));
			}

			// What is connected right now, so the user can tell a name from the list
			// apart from the real thing.
			const listTitle = nbEl("div", "pi-hint", candidates.length > 0 ? "Connected interfaces:" : "No connected IPv4 interface was found.");
			body.appendChild(listTitle);
			for (const c of candidates) {
				body.appendChild(nbEl("div", "pi-nb-item", c.name + "  " + c.address + (c.suggested ? "  (on the receiver’s network)" : "")));
			}

			for (const line of describeBinding(reply)) body.appendChild(nbEl("div", line.warn ? "pi-warn" : "pi-hint", line.text));

			const disabled = reply.settings && reply.settings.nativeDisabled;
			if (disabled) {
				body.appendChild(nbButton("Re-enable native binding", "Try the native binding again", () => send("reenableNativeBinding")));
			}
		}

		details.addEventListener("toggle", () => {
			if (!details.open || requested) return;
			requested = true;
			render();
			send("getNetworkBinding");
		});
		try {
			SDPIComponents.streamDeckClient.sendToPropertyInspector.subscribe((ev) => {
				const p = ev && ev.payload ? ev.payload : ev;
				if (!p || p.event !== "networkBinding") return;
				reply = p;
				// What the plugin stored is the truth, including a refusal.
				model = bindingModel(p);
				render();
			});
		} catch (e) {
			/* sdpi client not ready; the section stays closed-looking */
		}
	}

	/** Populate a command <sdpi-select>, grouped into optgroups by category. */
	function buildCommandSelect(selectEl, filter) {
		if (!selectEl) return;
		const groups = {};
		for (const cmd of COMMANDS()) {
			if (filter && !filter(cmd)) continue;
			(groups[cmd.category] = groups[cmd.category] || []).push(cmd);
		}
		for (const category of Object.keys(groups).sort()) {
			const og = document.createElement("optgroup");
			og.label = category;
			for (const cmd of groups[category]) {
				const o = document.createElement("option");
				o.value = cmd.code;
				o.textContent = cmd.name + " (" + cmd.code + ")";
				og.appendChild(o);
			}
			selectEl.appendChild(og);
		}
	}

	/** Populate a parameter <sdpi-select> from a command's values (+ optional extras). */
	function buildParamSelect(selectEl, code, extras) {
		if (!selectEl) return;
		// Remove previously generated options, keep any declared in markup with data-keep.
		Array.from(selectEl.querySelectorAll("option:not([data-keep]), optgroup")).forEach((n) => n.remove());
		const cmd = COMMANDS().find((c) => c.code === code);
		const values = cmd ? cmd.values : [];
		for (const v of values) {
			const o = document.createElement("option");
			o.value = v.param;
			o.textContent = v.name + " (" + v.param + ")";
			selectEl.appendChild(o);
		}
		for (const ex of extras || []) {
			const o = document.createElement("option");
			o.value = ex.value;
			o.textContent = ex.label;
			selectEl.appendChild(o);
		}
	}

	/**
	 * Inject an "Auto-Discover" button (with a warning + live progress) that asks
	 * the plugin to sweep every option and learn its name from the receiver.
	 */
	function renderDiscover(containerId, optionLabel) {
		const c = document.getElementById(containerId);
		if (!c) return;
		const label = optionLabel || "option";
		c.innerHTML =
			'<div class="sdpi-item">' +
			'  <button id="discoverBtn" class="sdpi-item-value" style="width:100%;">Auto-Discover ' +
			label +
			" names</button>" +
			"</div>" +
			'<div id="discoverWarn" style="display:none; margin:8px 4px; font-size:12px;">' +
			'  <p class="pi-warn">This cycles the receiver through every ' +
			label +
			" to read each name from its display. The " +
			label +
			" will change repeatedly and is restored at the end.</p>" +
			'  <button id="discoverConfirm">Discover</button>&nbsp;' +
			'  <button id="discoverCancel">Cancel</button>' +
			"</div>" +
			'<div id="discoverNeedsIp" class="pi-hint" style="display:none;">' +
			"  Select a device IP above to enable Auto-Discover." +
			"</div>" +
			'<div id="discoverStatus" class="pi-hint" style="display:none;"></div>';

		const btn = c.querySelector("#discoverBtn");
		const warn = c.querySelector("#discoverWarn");
		const status = c.querySelector("#discoverStatus");
		const needsIp = c.querySelector("#discoverNeedsIp");
		const show = (el, on) => {
			if (el) el.style.display = on ? "block" : "none";
		};

		// A sweep talks to the receiver, so it is meaningless without an address:
		// the plugin would answer "No device IP configured" and the key would just
		// flash an alert. Disable it until an IP would actually be resolved — which
		// includes the plugin-wide global setting, not only this action's selection.
		onEffectiveIpChanged(() => {
			const hasIp = effectiveDeviceIp() !== "";
			if (btn) {
				btn.disabled = !hasIp;
				btn.style.opacity = hasIp ? "" : "0.5";
				btn.style.cursor = hasIp ? "" : "not-allowed";
				btn.title = hasIp ? "" : "Select a device IP first";
			}
			show(needsIp, !hasIp);
			if (!hasIp) {
				show(warn, false);
				show(status, false);
			}
		});

		// Watchdog: if the plugin never answers (e.g. it was just restarted),
		// don't leave the status stuck on "Starting discovery…" forever.
		const WATCHDOG_MS = 10000;
		let watchdog = null;
		const stopWatchdog = () => {
			if (watchdog) {
				clearTimeout(watchdog);
				watchdog = null;
			}
		};
		const armWatchdog = () => {
			stopWatchdog();
			watchdog = setTimeout(() => {
				status.textContent = "No response from plugin — is it running?";
				show(btn, true);
			}, WATCHDOG_MS);
		};

		btn.addEventListener("click", () => show(warn, true));
		c.querySelector("#discoverCancel").addEventListener("click", () => show(warn, false));
		c.querySelector("#discoverConfirm").addEventListener("click", () => {
			// Defence in depth: the panel is hidden when no IP resolves, but never
			// start a receiver sweep that the plugin can only reject.
			if (effectiveDeviceIp() === "") {
				show(warn, false);
				return;
			}
			show(warn, false);
			show(status, true);
			show(btn, false);
			status.textContent = "Starting discovery…";
			try {
				SDPIComponents.streamDeckClient.send("sendToPlugin", { action: "discover" });
				armWatchdog();
			} catch (e) {
				status.textContent = "Could not start: " + e;
				show(btn, true);
			}
		});

		try {
			SDPIComponents.streamDeckClient.sendToPropertyInspector.subscribe((ev) => {
				const p = ev && ev.payload ? ev.payload : ev;
				if (!p || p.event !== "discover") return;
				if (p.phase === "progress") {
					armWatchdog(); // sweep steps take seconds; re-arm on each event
					status.textContent = "Discovering… " + p.done + ": " + (p.current || "");
				} else if (p.phase === "done") {
					stopWatchdog();
					// `count` is steps, `named` is options that came back with a name.
					// They are not the same number: a sweep against a receiver in
					// standby walks a few steps and learns nothing, and reporting the
					// steps as "names" claimed a success that had not happened.
					//
					// A MISSING `named` is not zero. PI files reload on their own while
					// the plugin only picks up changes on a restart (see CLAUDE.md), so
					// this panel can be newer than the plugin answering it — and then
					// claiming "no names" would be the same lie in the other direction.
					// And the denominator is the options reached, never the steps: a step
					// whose code broadcast misses its window adds a step without adding an
					// option (the recorded LMD sweep is 9 steps over 8 modes), which would
					// have reported a flawless run as "8 of 9 named".
					const steps = p.count || 0;
					const named = typeof p.named === "number" ? p.named : undefined;
					const options = typeof p.options === "number" ? p.options : undefined;
					// Some receivers steer themselves: this one jumps back to whatever
					// network input is playing, a few seconds after the input leaves it.
					// The sweep cannot tell that frame from the answer to its own step,
					// so the walk simply ends early — and every message below would then
					// describe a short run as a complete one, or blame the power state of
					// a receiver that is awake and playing.
					if (p.interrupted) {
						status.textContent =
							"Stopped early — the receiver kept changing the input by itself" +
							(named ? " (" + named + " named)" : "") +
							". Try again with playback stopped.";
						show(btn, true);
						return;
					}
					// A listening-mode sweep reads its names off the display, and a playing
					// source writes its track title there — so the plugin refuses every
					// reading rather than storing a title as a mode name. Expected, not
					// broken, and the only message that lets the user act on it.
					if (p.sourcePlaying && !named) {
						status.textContent =
							"Nothing read — a source was playing and its text was on the display. " +
							"Pause it and run Auto-Discover again.";
						show(btn, true);
						return;
					}
					if (named === undefined) {
						status.textContent = "Done — " + steps + " steps. Re-open the action to see the names.";
					} else if (named > 0) {
						status.textContent =
							options === undefined
								? "Done — " + named + " options named in " + steps + " steps. Re-open the action to see them."
								: "Done — " + named + " of " + options + " options named. Re-open the action to see them.";
					} else {
						status.textContent =
							"Done, but no names were read in " + steps + " steps — is the receiver switched on?";
					}
					show(btn, true);
				} else if (p.phase === "error") {
					stopWatchdog();
					status.textContent = "Failed: " + (p.message || "unknown error");
					show(btn, true);
				}
			});
		} catch (e) {
			/* sdpi client not ready; button still sends, progress just won't show */
		}
	}

	window.EiscpPI = {
		retryDeviceList,
		DEVICE_LIST_RETRY_MS,
		renderDeviceIp,
		setupCustomToggle,
		buildCommandSelect,
		buildParamSelect,
		renderDiscover,
		revealWhen,
		// The name editor's list is per receiver, so it has to follow the same
		// selection the Auto-Discover button does.
		onEffectiveIpChanged,
		effectiveDeviceIp,
		revealWhenValue,
		netBinding: { moveEntry, bindingValue, bindingModel, describeBinding, setupNetworkBinding },
	};
})();
