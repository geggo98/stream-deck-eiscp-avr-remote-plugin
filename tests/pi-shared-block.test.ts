/**
 * The markup every Property Inspector shares, checked as structure rather than by eye.
 *
 * `ui/eiscp-pi.js` builds its panels by concatenating string literals, and a browser
 * will happily render an unbalanced one — nesting whatever follows inside the div that
 * was never closed. That is not hypothetical: re-ordering these blocks dropped a
 * `</div>` and swallowed the entire cover-art setting into a hint, and nothing failed.
 * A Property Inspector is otherwise only verifiable with an eye on the panel.
 *
 * The expressions are pure string concatenation, so they can be evaluated on their own
 * without a DOM. Nothing here runs the panel's logic — only the markup it produces.
 */
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import vm from "node:vm";

const source = readFileSync(
	new URL("../de.schwetschke.sd.eiscp-avr-remote.sdPlugin/ui/eiscp-pi.js", import.meta.url),
	"utf8",
);

/**
 * Evaluate one `<target>.innerHTML = "…" + "…";` expression from the file.
 *
 * Deliberately not a regex over the markup itself: what matters is the string the
 * browser is actually handed, after the concatenation the source is written in.
 */
function markupOf(target: string): string {
	const start = source.indexOf(`${target}.innerHTML =`);
	assert.ok(start >= 0, `no ${target}.innerHTML assignment found`);
	const from = source.indexOf("=", start) + 1;
	const end = source.indexOf(";\n", from);
	assert.ok(end > from, `unterminated ${target}.innerHTML assignment`);
	const expression = source.slice(from, end);
	// Parenthesised: the expression starts on the next line, and `return` followed by a
	// newline is a `return;` — the first version of this helper silently yielded
	// undefined for every block.
	return new Function(`return (${expression})`)() as string;
}

/** Tag names in the order they open or close, ignoring void and self-closing tags. */
function tagSequence(html: string): { name: string; closing: boolean }[] {
	const out: { name: string; closing: boolean }[] = [];
	for (const m of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)\b[^>]*?(\/?)>/g)) {
		const [, slash, name, selfClosing] = m;
		if (selfClosing === "/") continue;
		if (["input", "br", "img", "hr", "meta", "link"].includes(name!.toLowerCase())) continue;
		out.push({ name: name!.toLowerCase(), closing: slash === "/" });
	}
	return out;
}

function assertBalanced(html: string, what: string): void {
	const stack: string[] = [];
	for (const tag of tagSequence(html)) {
		if (!tag.closing) {
			stack.push(tag.name);
			continue;
		}
		const open = stack.pop();
		assert.equal(open, tag.name, `${what}: </${tag.name}> closes <${open ?? "nothing"}>`);
	}
	assert.deepEqual(stack, [], `${what}: left open ${stack.join(", ")}`);
}

const deviceBlock = markupOf("c");
const sharedBlock = markupOf("extras");

describe("the shared Property Inspector markup", () => {
	it("is balanced, so nothing ends up nested in a hint", () => {
		assertBalanced(deviceBlock, "device block");
		assertBalanced(sharedBlock, "shared block");
	});

	it("puts the device first, on its own", () => {
		// The one setting every action needs before anything else can work.
		assert.match(deviceBlock, /setting="deviceIp"/);
		assert.match(deviceBlock, /setting="customIp"/);
		// And nothing plugin-wide leaks into it — that block is appended after whatever
		// the page itself offers, which is how the ordering works without every panel
		// having to spell it out.
		assert.doesNotMatch(deviceBlock, /wakeOnPress|showOnTrackChange|coverOverHttp/);
	});

	it("orders the plugin-wide settings the way they are used", () => {
		// Device, then what a press does, then the track display, then where the cover
		// comes from. Asserted by position, because the order is the requirement.
		const order = ["wakeOnPress", "showOnTrackChange", "trackChangeSeconds", "coverOverHttp"];
		const positions = order.map((id) => sharedBlock.indexOf(id));
		for (const [i, at] of positions.entries()) assert.ok(at >= 0, `${order[i]} is missing`);
		for (let i = 1; i < positions.length; i++) {
			assert.ok(
				positions[i]! > positions[i - 1]!,
				`${order[i]} should come after ${order[i - 1]}, got ${positions[i]} vs ${positions[i - 1]}`,
			);
		}
	});

	it("keeps the per-action settings off sdpi's global binding", () => {
		// A `global`-bound input keeps its own snapshot of the whole settings object and
		// writes all of it back; that is how a panel left open during name discovery once
		// reverted the learned names.
		const perAction = /<sdpi-(checkbox|range)[^>]*setting="(showOnTrackChange|trackChangeSeconds)"[^>]*>/g;
		const bound = [...sharedBlock.matchAll(perAction)];
		assert.equal(bound.length, 2, "both per-action inputs are present");
		for (const m of bound) assert.doesNotMatch(m[0]!, /\bglobal\b/, m[0]);
	});

	it("gives every hint a class, never bare text", () => {
		// Plain text in a Property Inspector inherits black, which is invisible on the
		// dark panel — sdpi-components themes only its own components. Matched as a class
		// *token*, not as the whole attribute: a hint may carry a second class for other
		// reasons (see the hideable block below) and still be themed.
		for (const html of [deviceBlock, sharedBlock]) {
			for (const div of html.matchAll(/<div\b[^>]*>/g)) {
				assert.match(div[0]!, /class="[^"]*\b(pi-hint|pi-warn|pi-check|sdpi-item)\b[^"]*"|id="/, div[0]);
			}
		}
	});

	it("marks the whole track-change block so it can be hidden as one", () => {
		// The Now Playing dial hides it: showing the track permanently makes the preview
		// redundant, and `showOnTrackChange` doubles as membership in the cooperating
		// panel group, which that dial must not join. Hiding the checkbox while leaving
		// its explanation behind would be worse than not hiding it at all — so the count
		// is asserted, not merely the presence.
		const marked = [...sharedBlock.matchAll(/class="[^"]*\bjs-track-change\b/g)];
		assert.equal(marked.length, 4, "checkbox, duration, and both hints");
		// Everything between the checkbox and the cover-art item belongs to it.
		const from = sharedBlock.indexOf('setting="showOnTrackChange"');
		const to = sharedBlock.indexOf('<sdpi-item label="Cover art">');
		assert.ok(from > 0 && to > from);
		const between = sharedBlock.slice(from, to);
		for (const item of between.matchAll(/<(sdpi-item|div)\b[^>]*>/g)) {
			assert.match(item[0]!, /js-track-change/, `left behind when the block is hidden: ${item[0]}`);
		}
	});
});

describe("the Advanced network binding section", () => {
	const from = sharedBlock.indexOf("<details");
	const to = sharedBlock.indexOf("</details>");

	it("is one closed <details> and nothing of the feature sits outside it", () => {
		assert.ok(from >= 0 && to > from, "no <details> section");
		assert.equal([...sharedBlock.matchAll(/<details\b/g)].length, 1);
		// Closed by default: an `open` attribute would show it to everyone.
		assert.doesNotMatch(sharedBlock.slice(from, sharedBlock.indexOf(">", from)), /\bopen\b/);
		const outside = sharedBlock.slice(0, from) + sharedBlock.slice(to);
		assert.doesNotMatch(outside, /netBinding|interface|VPN/i, "binding text leaked out of the section");
		assert.doesNotMatch(deviceBlock, /netBinding|VPN/i);
	});

	it("sits last, after the cover-art setting, so nothing above it moves", () => {
		assert.ok(sharedBlock.indexOf("coverOverHttp") < from);
		assert.equal(sharedBlock.slice(to + "</details>".length).trim(), "");
	});

	it("warns about the Linux kill switch and states the purpose in the section itself", () => {
		const section = sharedBlock.slice(from, to);
		assert.match(section, /kill switch/);
		assert.match(section, /class="pi-warn"/);
		assert.match(section, /VPN/);
	});

	it("uses no sdpi component, so nothing is bound to the global settings", () => {
		assert.doesNotMatch(sharedBlock.slice(from, to), /<sdpi-|\bglobal\b/);
	});
});

/** The pure helpers the panel exports, taken from the real file in a stubbed page. */
type NetBinding = Record<"moveEntry" | "bindingValue" | "bindingModel" | "describeBinding", (...args: any[]) => any>;

function netBinding(): NetBinding {
	const window: Record<string, any> = {};
	vm.runInNewContext(source, { window, document: {}, setTimeout, clearTimeout, console });
	const raw = window.EiscpPI.netBinding as Record<string, (...args: any[]) => any>;
	// Objects built inside the context have another realm's prototypes, which
	// deepStrictEqual refuses; a JSON round trip brings them home.
	const home = (v: unknown): unknown => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
	return Object.fromEntries(Object.entries(raw).map(([k, fn]) => [k, (...a: any[]) => home(fn(...a))])) as NetBinding;
}

describe("the network binding helpers", () => {
	const nb = netBinding();

	it("moves an entry one step and stops at both ends", () => {
		assert.deepEqual(nb.moveEntry(["a", "b", "c"], 2, -1), ["a", "c", "b"]);
		assert.deepEqual(nb.moveEntry(["a", "b", "c"], 0, 1), ["b", "a", "c"]);
		assert.deepEqual(nb.moveEntry(["a", "b", "c"], 0, -1), ["a", "b", "c"]);
		assert.deepEqual(nb.moveEntry(["a", "b", "c"], 2, 1), ["a", "b", "c"]);
	});

	it("does not mutate the list it was given", () => {
		const list = ["a", "b"];
		nb.moveEntry(list, 0, 1);
		assert.deepEqual(list, ["a", "b"]);
	});

	it("builds the value the plugin accepts, and none while a choice is incomplete", () => {
		assert.deepEqual(nb.bindingValue({ mode: "system", order: ["x"], pinned: "y", onNone: "error" }), {
			mode: "system",
			interfaces: [],
			onNoneAvailable: "system",
		});
		assert.deepEqual(nb.bindingValue({ mode: "priority", order: ["en0", "en1"], pinned: "", onNone: "error" }), {
			mode: "priority",
			interfaces: ["en0", "en1"],
			onNoneAvailable: "error",
		});
		assert.deepEqual(nb.bindingValue({ mode: "pinned", order: ["en0"], pinned: "en1", onNone: "error" }), {
			mode: "pinned",
			interfaces: ["en1"],
			onNoneAvailable: "system",
		});
		assert.equal(nb.bindingValue({ mode: "priority", order: [], pinned: "", onNone: "system" }), undefined);
		assert.equal(nb.bindingValue({ mode: "pinned", order: [], pinned: "", onNone: "system" }), undefined);
	});

	it("reads the model back from what is stored and ignores garbage", () => {
		const m = nb.bindingModel({ settings: { mode: "priority", interfaces: ["en0", 5, "en1"], onNoneAvailable: "error" } });
		assert.deepEqual(m, { mode: "priority", order: ["en0", "en1"], pinned: "", onNone: "error" });
		assert.equal(nb.bindingModel({ settings: { mode: "bogus" } }).mode, "system");
		assert.equal(nb.bindingModel(undefined).mode, "system");
	});

	it("describes the active interface, a recorded warning and a disabled native mode", () => {
		const lines = nb.describeBinding({
			mechanism: "native-device",
			settings: { mode: "pinned", interfaces: ["eth0"], nativeDisabled: { at: "t", reason: "the process crashed" } },
			status: { native: "disabled", lastWarning: "using system routing", active: { name: "eth0", address: "10.0.0.2", mechanism: "native-device" } },
		});
		const text = lines.map((l: { text: string }) => l.text).join("\n");
		assert.match(text, /In use: eth0 \(10\.0\.0\.2\)/);
		assert.match(text, /using system routing/);
		assert.match(text, /switched off: the process crashed/);
		assert.ok(lines.filter((l: { warn: boolean }) => l.warn).length >= 2);
	});

	it("shows the native line on Linux only", () => {
		const mac = nb.describeBinding({ mechanism: "local-address", settings: { mode: "pinned" }, status: { native: "not-needed" } });
		assert.doesNotMatch(mac.map((l: { text: string }) => l.text).join("\n"), /Native/);
	});
});

describe("the network binding panel renders names as text", () => {
	/** A DOM that remembers how each node got its text, and refuses markup. */
	function run(candidateName: string): { texts: string[]; markupWrites: number } {
		let markupWrites = 0;
		const texts: string[] = [];
		const makeEl = (): any => {
			const el: any = {
				children: [] as any[],
				className: "",
				style: {},
				addEventListener() {},
				appendChild(c: any) {
					el.children.push(c);
					return c;
				},
			};
			Object.defineProperty(el, "innerHTML", { set() { markupWrites++; }, get: () => "" });
			Object.defineProperty(el, "textContent", {
				set(v: string) {
					if (v) texts.push(v);
					if (v === "") el.children = [];
				},
				get: () => "",
			});
			return el;
		};
		let toggle: (() => void) | undefined;
		let onReply: ((ev: unknown) => void) | undefined;
		const details: any = { open: true, addEventListener: (_: string, fn: () => void) => (toggle = fn) };
		const body = makeEl();
		const window: Record<string, any> = {};
		const context = {
			window,
			document: { createElement: makeEl },
			setTimeout,
			clearTimeout,
			console,
			SDPIComponents: {
				streamDeckClient: {
					send() {},
					sendToPropertyInspector: { subscribe: (fn: (ev: unknown) => void) => (onReply = fn) },
				},
			},
		};
		vm.runInNewContext(source, context);
		window.EiscpPI.netBinding.setupNetworkBinding(details, body);
		toggle!();
		onReply!({
			payload: {
				event: "networkBinding",
				settings: { mode: "pinned", interfaces: [candidateName] },
				candidates: [{ name: candidateName, address: "10.0.0.2" }],
				status: { lastWarning: candidateName },
				mechanism: "local-address",
			},
		});
		return { texts, markupWrites };
	}

	it("puts an interface name containing markup into the page as text, never as HTML", () => {
		const hostile = "<img src=x onerror=alert(1)>";
		const { texts, markupWrites } = run(hostile);
		assert.equal(markupWrites, 0);
		assert.ok(texts.some((t) => t.includes(hostile)), "the name was rendered at all");
	});
});

// Source of the expected behaviour: the OpenDeck 2.14.3 measurement of 2026-12-06 (a
// getDevices request sent before propertyInspectorDidAppear gets no answer; a repeat
// after it does). Coverage contribution: retryDeviceList and its answered/unanswered branches.
describe("the device-list request is repeated until the plugin answers", () => {
	function load() {
		const window: Record<string, any> = {};
		vm.runInNewContext(source, { window, document: {}, setTimeout, clearTimeout, console });
		return window.EiscpPI as { retryDeviceList: Function; DEVICE_LIST_RETRY_MS: number[] };
	}

	/** A scheduler that records delays and lets the test fire them in order. */
	function fakeClock() {
		const jobs: { ms: number; fn: () => void; cancelled: boolean }[] = [];
		return {
			jobs,
			schedule: (fn: () => void, ms: number) => jobs.push({ ms, fn, cancelled: false }) - 1,
			cancel: (id: number) => (jobs[id]!.cancelled = true),
			fireAll: () => jobs.forEach((j) => !j.cancelled && j.fn()),
		};
	}

	it("sends again after each delay while nothing has answered", () => {
		const { retryDeviceList, DEVICE_LIST_RETRY_MS } = load();
		const clock = fakeClock();
		let sent = 0;
		retryDeviceList(() => sent++, () => false, DEVICE_LIST_RETRY_MS, clock.schedule, clock.cancel);
		assert.deepEqual(clock.jobs.map((j) => j.ms), Array.from(DEVICE_LIST_RETRY_MS));
		clock.fireAll();
		assert.equal(sent, DEVICE_LIST_RETRY_MS.length);
	});

	it("sends nothing once the plugin has answered", () => {
		const { retryDeviceList, DEVICE_LIST_RETRY_MS } = load();
		const clock = fakeClock();
		let sent = 0;
		retryDeviceList(() => sent++, () => true, DEVICE_LIST_RETRY_MS, clock.schedule, clock.cancel);
		clock.fireAll();
		assert.equal(sent, 0);
	});

	it("the retries end before the manual-IP watchdog fires (6 s)", () => {
		const { DEVICE_LIST_RETRY_MS } = load();
		assert.ok(Math.max(...DEVICE_LIST_RETRY_MS) < 6000);
	});

	it("cancel stops the pending retries", () => {
		const { retryDeviceList, DEVICE_LIST_RETRY_MS } = load();
		const clock = fakeClock();
		let sent = 0;
		const stop = retryDeviceList(() => sent++, () => false, DEVICE_LIST_RETRY_MS, clock.schedule, clock.cancel);
		stop();
		clock.fireAll();
		assert.equal(sent, 0);
	});
});
