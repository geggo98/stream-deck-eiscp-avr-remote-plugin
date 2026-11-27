/**
 * Fixture-driven mock eISCP receiver (test double).
 *
 * A TCP server that behaves like the captured VSX-S520D:
 *  - answers `<CMD>QSTN` from a response map (default: the real answers in
 *    tests/fixtures/command-responses.json)
 *  - ignores commands in `ignore` entirely, like the real unit ignores
 *    SPA/SPB (and DIR) — the client's query then times out
 *  - echoes set commands back as state broadcasts (the receiver's
 *    auto-status behaviour), including UP/DOWN stepping and TG toggling
 *  - replies use the exact wire format of the captured device:
 *    eISCP frame around `!1<CMD><VALUE>\x1a\r\n`
 *
 * **Power state matters.** Measured on the real unit
 * (`tests/fixtures/standby-behaviour-capture.json`): in network standby it still
 * answers every query, but a SET is dropped *silently* — no echo, no state
 * change — except `SLI`, which powers it on. `power`/`standbySets`/
 * `standbyWakeCommands` model that, and both device variants (drops sets vs.
 * honours them) are selectable, because not every receiver behaves alike.
 *
 * The default is a receiver that is **on**, so a test that just wants to exercise
 * set commands does not have to know any of this. Note the captured response map
 * was recorded in standby (its `PWR` is `00`), which is why `power` overrides it
 * rather than following it — a double that answers "standby" while honouring
 * every set would be a receiver that does not exist.
 *
 * Shared by the transport/client/connection-manager behaviour tests.
 */

import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer, type Server, type Socket } from "node:net";
import { readFileSync } from "node:fs";

export interface MockReceiverOptions {
	/** command -> parameter map answering QSTN; defaults to the captured fixture. */
	responses?: Record<string, string>;
	/** Commands the mock never answers (queries into them time out). */
	ignore?: readonly string[];
	/** Echo set commands back as state broadcasts (default true). */
	echoSets?: boolean;
	/**
	 * Power state the mock starts in (default "on"). Overrides `PWR` in the
	 * response map. `PWR` sets always take effect, so a test can wake it.
	 */
	power?: "on" | "standby";
	/**
	 * What a SET (other than `PWR`) does while the mock is in standby:
	 *  - `"ignore"` (default): dropped in silence — the measured VSX-S520D
	 *  - `"echo"`: answered with the *unchanged* value, i.e. acknowledged but not applied
	 *  - `"accept"`: applied and echoed as if the unit were awake
	 */
	standbySets?: "ignore" | "echo" | "accept";
	/**
	 * Commands whose SET powers the unit on out of standby and is then applied.
	 * Defaults to `["SLI"]`, which is what the real unit does (input selection
	 * wakes it; the capture shows `!1SLI02` followed by `!1PWR01`).
	 */
	standbyWakeCommands?: readonly string[];
	/**
	 * Serve cover art over HTTP, the way the real unit does.
	 *
	 * Measured on the VSX-S520D: `http://<ip>/album_art.cgi` answers unauthenticated
	 * with a valid JPEG, follows the track immediately, and — notably — sends a
	 * non-standard `Content-size` header instead of `Content-Length`. The double
	 * reproduces that quirk, because it is the reason a naive client ends up with the
	 * header block inside the image, and the reason the plugin cannot rely on a
	 * declared length to bound the download.
	 */
	http?: {
		/** Bytes served at the art path. Omit for a server that 404s. */
		art?: Buffer;
		/** Path served; defaults to the measured "/album_art.cgi". */
		path?: string;
		/**
		 * Send the body and never finish it — the unbounded stream a size cap has to
		 * survive. The plugin must abort rather than allocate.
		 */
		neverEnds?: boolean;
		/** Claim this many bytes in a (standard) Content-Length header. Default: none. */
		declaredLength?: number;
		/** Send the body in chunks, so no Content-Length is declared and only the byte count can stop a reader. */
		chunked?: boolean;
		/** Answer every request with this status and a body that never ends (an error page that keeps the socket busy). */
		holdOpenStatus?: number;
	};
	/**
	 * Announce the cover as a URL (`NJA` image type 2) rather than streaming it.
	 *
	 * This is the receiver's LINK mode. The plugin must serve whichever mode it finds
	 * and never switch it, so the double can be put in either.
	 */
	jacketArtMode?: "data" | "link";
	/**
	 * A streaming source that plays on one input and stops when the input leaves it.
	 *
	 * **The end is not announced.** Nothing sends a "stopped" — the metadata frames
	 * simply cease. That is the whole point of modelling it: a consumer cannot wait for
	 * a message that never comes, so anything that keeps showing the last known track
	 * keeps showing it forever.
	 *
	 * Not observable on the reference VSX-S520D, which is why it lives here rather than
	 * in a capture: that unit hops back to its network input by itself while music is
	 * still arriving, so the input never stays away long enough to see it. Other
	 * receivers do not, and the plugin has to be right on those too.
	 */
	playback?: {
		/** `SLI` value this source plays on. */
		input: string;
		title?: string;
		artist?: string;
		album?: string;
		/** Total track length in seconds, reported through `NTM`. */
		totalSeconds?: number;
		/** ms between `NTM` ticks; omit or 0 for a source with no clock. */
		tickMs?: number;
	};
	/**
	 * Accept connections and never answer anything — the half-open receiver that
	 * looks alive to TCP while every query times out.
	 */
	silent?: boolean;
	/**
	 * Hand out a port with nothing listening on it, so connects fail fast with
	 * ECONNREFUSED. The handle still works; it just has no server behind it.
	 */
	refuseConnections?: boolean;
	/** Artificial delay before every reply, in ms. */
	replyDelayMs?: number;
	/**
	 * Replay a recorded exchange instead of synthesising answers: the frames
	 * captured from the real unit by `npm run capture:names`.
	 *
	 * Behaviour the synthetic echo cannot express and the sweep depends on: the
	 * input *name* (FLD) leads the input *code* by ~1 s on the real device, other
	 * commands broadcast in between, and UP does not step numerically through the
	 * codes. See tests/fixtures/name-discovery-capture.json.
	 */
	replay?: CapturedExchangeSource;
	/**
	 * Scale for the captured inter-frame delays. 0 (default) replays in captured
	 * order but immediately, which keeps tests fast; 1 replays in real time.
	 */
	replayTimeScale?: number;
	/**
	 * A receiver that steers itself: a moment after the input is moved *away* from
	 * `input`, it goes back there, unasked.
	 *
	 * The measured VSX-S520D does this while AirPlay is playing, and it is the only
	 * behaviour here that nothing requests — which is the whole point, because every
	 * other thing this double does is an answer to something. It announces the input,
	 * then a listening mode of its own (measured 9-337 ms later), then puts text on
	 * the display. That sequence is how a listening mode came to be called "Airplay".
	 *
	 * `display` is a *list* on purpose: a real display scrolls, so consecutive reads
	 * differ. A single frozen string is a different receiver — one whose readout is
	 * persistent — and the sweep's majority rule will rightly believe it.
	 */
	autoReturn?: {
		/** The input it falls back to. */
		input: string;
		/** How long after the input leaves before it hops back. */
		afterMs: number;
		/** Listening mode announced with the hop, if any (`LMD`). */
		mode?: string;
		/** Display texts shown after the hop, in order, cycled. Plain text; hex-encoded here. */
		display?: readonly string[];
		/** Gap between the input and the mode/display frames (default 10 ms, as measured). */
		announceGapMs?: number;
		/**
		 * A receiver that hops back even while the source is paused.
		 *
		 * "Pausing stops the hop" is device knowledge, not something this repository has
		 * measured, so the other kind of receiver has to be testable too: it is what the
		 * sweep's detect-and-report path exists for, and what a "no" from the live probe
		 * would leave us with.
		 */
		ignoresPause?: boolean;
	};
}

/** One frame as recorded by scripts/capture-name-discovery.ts. */
export interface CapturedFrame {
	dir: "out" | "in";
	ms: number;
	iscp: string;
	command?: string;
	parameter?: string;
	hex?: string;
}

/** A recorded sweep (or any frame list) to replay. */
export interface CapturedExchangeSource {
	frames: CapturedFrame[];
}

/** An outbound message and the inbound frames the real device answered it with. */
interface ReplayExchange {
	key: string;
	responses: { command: string; parameter: string; afterMs: number }[];
}

/**
 * Group a captured frame list into request/response exchanges: every outbound
 * frame owns the inbound frames that followed it until the next outbound one.
 */
function buildExchanges(frames: CapturedFrame[]): Map<string, ReplayExchange[]> {
	const byKey = new Map<string, ReplayExchange[]>();
	let current: { frame: CapturedFrame; exchange: ReplayExchange } | undefined;
	const flush = (): void => {
		if (!current) return;
		const list = byKey.get(current.exchange.key) ?? [];
		list.push(current.exchange);
		byKey.set(current.exchange.key, list);
		current = undefined;
	};
	for (const frame of frames) {
		if (frame.dir === "out") {
			flush();
			const { command, parameter } = frame;
			if (command === undefined || parameter === undefined) continue;
			current = { frame, exchange: { key: `${command}${parameter}`, responses: [] } };
			continue;
		}
		if (!current || frame.command === undefined || frame.parameter === undefined) continue;
		current.exchange.responses.push({
			command: frame.command,
			parameter: frame.parameter,
			afterMs: Math.max(0, frame.ms - current.frame.ms),
		});
	}
	flush();
	return byKey;
}

export interface ReceivedMessage {
	command: string;
	parameter: string;
}

export interface MockReceiver {
	port: number;
	/** Base URL of the mock's web server, when `http` was requested. */
	httpUrl?: string;
	/** Sockets of the cover web server that are still open. */
	httpOpenConnections(): number;
	/** Announce the cover the way LINK mode does, as a single URL frame. */
	announceArtUrl(): void;
	/**
	 * Start the configured source: announce the track, then tick the clock.
	 *
	 * Explicit rather than automatic because a broadcast before a client is registered
	 * server-side goes into the void — call `waitForClient` first.
	 */
	startPlayback(): void;
	/** Whether the source is currently streaming. */
	isPlaying(): boolean;
	/** Every decoded inbound ISCP message, in arrival order. */
	received: ReceivedMessage[];
	/** Currently connected sockets (server side). */
	sockets: Set<Socket>;
	/** Current state map (mutated by echoed sets). */
	state: Record<string, string>;
	/**
	 * Resolve once at least one client connection is registered server-side.
	 * The server sees the connection a tick after the client's connect()
	 * resolves — broadcasting before that sends into the void.
	 */
	waitForClient(timeoutMs?: number): Promise<void>;
	/** Resolve once at least `count` messages for `command` were received. */
	waitForCommand(command: string, count?: number, timeoutMs?: number): Promise<void>;
	/** Send a framed state broadcast to every connected client. */
	broadcast(command: string, parameter: string): void;
	/** Send raw bytes to every connected client (for reassembly tests). */
	broadcastRaw(bytes: Buffer): void;
	/**
	 * Send raw bytes split into `chunkSize`-byte writes, so the client's framing
	 * has to reassemble them. Fuzzing needs this because chunk boundaries are
	 * where reassembly bugs live, and a single write usually arrives intact.
	 *
	 * @param bytes - Bytes to send.
	 * @param chunkSize - Bytes per write (at least 1).
	 */
	broadcastRawChunked(bytes: Buffer, chunkSize: number): void;
	/**
	 * Destroy every connected socket without a graceful close, simulating a
	 * receiver that drops the connection mid-frame. Unlike `close()` the server
	 * keeps listening, so the client can reconnect.
	 */
	resetConnections(): void;
	close(): Promise<void>;
}

/** Load the captured VSX-S520D query answers (skipping timed-out commands). */
export function loadCapturedResponses(): Record<string, string> {
	const fixture = JSON.parse(
		readFileSync(new URL("../fixtures/command-responses.json", import.meta.url), "utf-8"),
	) as { responses?: { command: string; response: string }[] };
	const map: Record<string, string> = {};
	for (const r of fixture.responses ?? []) {
		if (!r.response.startsWith("ERROR")) map[r.command] = r.response;
	}
	return map;
}

/** Frame an ISCP payload exactly like the captured receiver does. */
export function frameReply(command: string, parameter: string): Buffer {
	const payload = Buffer.from(`!1${command}${parameter}\x1a\r\n`, "ascii");
	const header = Buffer.alloc(16);
	header.write("ISCP", 0, "ascii");
	header.writeUInt32BE(16, 4); // header size
	header.writeUInt32BE(payload.length, 8); // data size
	header.writeUInt8(0x01, 12); // version
	return Buffer.concat([header, payload]);
}

export async function startMockReceiver(options: MockReceiverOptions = {}): Promise<MockReceiver> {
	const state: Record<string, string> = { ...(options.responses ?? loadCapturedResponses()) };
	const ignore = new Set(options.ignore ?? ["SPA", "SPB", "DIR"]);
	const echoSets = options.echoSets ?? true;
	// The captured map was recorded in standby; the power state is an explicit
	// choice here, not an accident of the fixture.
	state["PWR"] = options.power === "standby" ? "00" : "01";
	const standbySets = options.standbySets ?? "ignore";
	const standbyWake = new Set(options.standbyWakeCommands ?? ["SLI"]);
	const received: ReceivedMessage[] = [];
	const sockets = new Set<Socket>();

	const reply = (socket: Socket, command: string, parameter: string) => {
		const send = () => {
			if (!socket.destroyed) socket.write(frameReply(command, parameter));
		};
		if (options.replyDelayMs) setTimeout(send, options.replyDelayMs);
		else send();
	};

	const pushToAll = (command: string, parameter: string): void => {
		for (const socket of sockets) {
			if (!socket.destroyed) socket.write(frameReply(command, parameter));
		}
	};

	/** `68` -> `00:01:08`, the long form this firmware sends even for short tracks. */
	const asClock = (seconds: number): string => {
		const s = Math.max(0, Math.floor(seconds));
		const pad = (n: number) => String(n).padStart(2, "0");
		return `${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
	};

	let playTimer: ReturnType<typeof setInterval> | undefined;
	let elapsed = 0;

	const stopPlayback = (): void => {
		// Deliberately silent. A real source that loses its input does not say goodbye;
		// the frames just stop, and that is the case the plugin has to survive.
		if (playTimer) clearInterval(playTimer);
		playTimer = undefined;
	};

	const startPlayback = (): void => {
		const p = options.playback;
		if (!p) return;
		stopPlayback();
		elapsed = 0;
		// The order the real unit announces in: text first, then the menu status that
		// says whether the clock means anything, then the clock itself.
		if (p.title !== undefined) pushToAll("NTI", p.title);
		if (p.artist !== undefined) pushToAll("NAT", p.artist);
		if (p.album !== undefined) pushToAll("NAL", p.album);
		pushToAll("NST", "Pxx");
		// The measured value, not a constructed one: `maabbstii` where `s` = x (no
		// seeking) and `t` = 1 (elapsed *and* total are meaningful). `ii` = 44 is what
		// this firmware reports and the spec does not assign.
		pushToAll("NMS", "xxxxxx144");
		const total = p.totalSeconds ?? 0;
		pushToAll("NTM", `${asClock(0)}/${asClock(total)}`);
		if (!p.tickMs) return;
		playTimer = setInterval(() => {
			elapsed += 1;
			pushToAll("NTM", `${asClock(elapsed)}/${asClock(total)}`);
		}, p.tickMs);
		playTimer.unref?.();
	};

	// Recorded exchanges, consumed in capture order per request key: the sweep
	// sends the same request many times (SLI UP, FLD QSTN) and each repetition
	// must get the answer the real device gave *that* time round.
	const exchanges = options.replay ? buildExchanges(options.replay.frames) : undefined;
	const timeScale = options.replayTimeScale ?? 0;

	const replayNext = (socket: Socket, command: string, parameter: string): boolean => {
		const queue = exchanges?.get(`${command}${parameter}`);
		if (!queue || queue.length === 0) return false;
		const exchange = queue.shift()!;
		for (const response of exchange.responses) {
			const send = () => {
				if (!socket.destroyed) socket.write(frameReply(response.command, response.parameter));
				state[response.command] = response.parameter;
			};
			const delay = Math.round(response.afterMs * timeScale);
			if (delay > 0) setTimeout(send, delay).unref?.();
			// Keep the captured order without the captured wait.
			else setImmediate(send);
		}
		return true;
	};

	const handleMessage = (socket: Socket, command: string, parameter: string) => {
		received.push({ command, parameter });
		if (ignore.has(command)) return;
		// A dead-but-connected receiver: recorded, never answered.
		if (options.silent) return;
		// Replay wins where a recording exists; anything not recorded falls through
		// to the synthetic behaviour, so a replaying mock is still a usable receiver.
		if (replayNext(socket, command, parameter)) return;

		// Queries are answered in standby too — which is exactly why a query is the
		// only reliable way to find out whether a set took effect.
		if (parameter === "QSTN") {
			// A display that is showing a streaming source's text is *scrolling*: two
			// reads a second apart are two different windows onto the same title. That
			// matters — a frozen readout is a persistent one, and the sweep's majority
			// rule is entitled to believe it.
			if (command === "FLD" && autoReturn?.display?.length && state["SLI"] === autoReturn.input) {
				const text = autoReturn.display[displayIndex++ % autoReturn.display.length]!;
				const hex = Buffer.from(text, "ascii").toString("hex").toUpperCase();
				state["FLD"] = hex;
				reply(socket, "FLD", hex);
				return;
			}
			const value = state[command];
			if (value !== undefined) reply(socket, command, value);
			return;
		}
		// Transport. The real unit answers `NTC` with nothing — its state comes back as
		// `NST` — and a query into it does not answer at all, so this echoes nothing
		// either. What it does do is stop and start the source, which is what decides
		// whether the receiver has anything to hop back *to*.
		if (command === "NTC") {
			if (parameter === "PAUSE" || parameter === "STOP") setSourcePlaying(false);
			else if (parameter === "PLAY") setSourcePlaying(true);
			return;
		}
		if (!echoSets) return;

		// Model the receiver's auto-status echo for sets.
		let next = parameter;
		const current = state[command];
		if (parameter === "UP" || parameter === "DOWN") {
			const num = Number.parseInt(current ?? "00", 16);
			const stepped = parameter === "UP" ? num + 1 : Math.max(0, num - 1);
			next = stepped.toString(16).toUpperCase().padStart(2, "0");
		} else if (parameter === "TG") {
			next = current === "01" ? "00" : "01";
		}

		// Standby: PWR still works (that is how the unit is woken), a wake command
		// works *and* powers it on, everything else is subject to standbySets.
		if (state["PWR"] === "00" && command !== "PWR") {
			if (standbyWake.has(command)) {
				state[command] = next;
				reply(socket, command, next);
				// The real unit reports the value first, then the power change.
				state["PWR"] = "01";
				reply(socket, "PWR", "01");
				return;
			}
			if (standbySets === "ignore") return;
			if (standbySets === "echo") {
				// Acknowledged but not applied: the state stays where it was.
				if (current !== undefined) reply(socket, command, current);
				return;
			}
		}

		state[command] = next;
		reply(socket, command, next);
		if (command === "SLI") scheduleAutoReturn(next);
		// The source follows the input, and only ever in silence: moving away stops the
		// frames with no farewell, moving back starts announcing again.
		if (command === "SLI") {
			if (next === options.playback?.input) startPlayback();
			else stopPlayback();
		}
	};

	// --- a receiver that steers itself -------------------------------------

	const autoReturn = options.autoReturn;
	let autoReturnTimer: ReturnType<typeof setTimeout> | undefined;
	let displayIndex = 0;
	/**
	 * Whether the source is running. A receiver only hops back to something that is
	 * *playing* — a paused source gives it no reason — which is the premise the whole
	 * quieting rests on, and the one thing about it that is modelled here rather than
	 * measured on the unit.
	 */
	let sourcePlaying = true;

	/**
	 * Announce the hop to everyone connected, the way the real unit does: the input
	 * first, then its own listening mode, then the display. Nobody asked for any of
	 * it, which is exactly what makes it worth modelling.
	 */
	const performAutoReturn = (): void => {
		if (!autoReturn || (!sourcePlaying && !autoReturn.ignoresPause)) return;
		state["SLI"] = autoReturn.input;
		for (const socket of sockets) socket.write(frameReply("SLI", autoReturn.input));
		const gap = autoReturn.announceGapMs ?? 10;
		const announce = setTimeout(() => {
			if (autoReturn.mode !== undefined) {
				state["LMD"] = autoReturn.mode;
				for (const socket of sockets) socket.write(frameReply("LMD", autoReturn.mode));
			}
			const texts = autoReturn.display;
			if (texts && texts.length > 0) {
				const text = texts[displayIndex++ % texts.length]!;
				const hex = Buffer.from(text, "ascii").toString("hex").toUpperCase();
				state["FLD"] = hex;
				for (const socket of sockets) socket.write(frameReply("FLD", hex));
			}
		}, gap);
		announce.unref?.();
	};

	/** The hop timer restarts whenever the input moves; it only fires while away. */
	const scheduleAutoReturn = (current: string): void => {
		if (!autoReturn) return;
		if (autoReturnTimer) clearTimeout(autoReturnTimer);
		if (current === autoReturn.input) return; // already home
		if (!sourcePlaying && !autoReturn.ignoresPause) return; // nothing to come back to
		autoReturnTimer = setTimeout(performAutoReturn, autoReturn.afterMs);
		autoReturnTimer.unref?.();
	};

	/** Pausing disarms the hop; resuming re-arms it if the input is currently away. */
	const setSourcePlaying = (playing: boolean): void => {
		sourcePlaying = playing;
		// The receiver acknowledges the transport either way — what differs is whether it
		// still wants its input back. `NST` is *broadcast*, not echoed as `NTC`: that is
		// how a controller learns what the transport did, since NTC answers nothing.
		state["NST"] = playing ? "P--" : "p--";
		for (const socket of sockets) socket.write(frameReply("NST", state["NST"]));
		if (!playing && !autoReturn?.ignoresPause) {
			if (autoReturnTimer) clearTimeout(autoReturnTimer);
			autoReturnTimer = undefined;
			return;
		}
		scheduleAutoReturn(state["SLI"] ?? "");
	};

	/** Incremental inbound parser: eISCP frames or bare ISCP lines. */
	const makeParser = (socket: Socket) => {
		let buffer = Buffer.alloc(0);
		return (data: Buffer) => {
			buffer = Buffer.concat([buffer, data]);
			for (;;) {
				if (buffer.length >= 4 && buffer.subarray(0, 4).toString("ascii") === "ISCP") {
					if (buffer.length < 16) return;
					const dataSize = buffer.readUInt32BE(8);
					if (buffer.length < 16 + dataSize) return;
					const payload = buffer.subarray(16, 16 + dataSize).toString("ascii");
					buffer = buffer.subarray(16 + dataSize);
					const m = /^!.(\w{3})(.*?)[\r\n\x1a]*$/s.exec(payload);
					if (m) handleMessage(socket, m[1]!, m[2]!);
					continue;
				}
				const nl = buffer.findIndex((b) => b === 0x0d || b === 0x0a);
				if (nl === -1) return;
				const line = buffer.subarray(0, nl).toString("ascii");
				buffer = buffer.subarray(nl + 1);
				const m = /^!.(\w{3})(.*)$/.exec(line);
				if (m) handleMessage(socket, m[1]!, m[2]!);
			}
		};
	};

	const server: Server = createServer((socket) => {
		sockets.add(socket);
		socket.on("error", () => {});
		socket.on("close", () => sockets.delete(socket));
		socket.on("data", makeParser(socket));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as { port: number }).port;

	// --- the receiver's web server -----------------------------------------
	//
	// Reproduces the measured quirks rather than an idealised HTTP server: the real
	// unit answers with `Content-size`, not `Content-Length`, which is why a client
	// cannot bound the download from the headers and why the streaming cap matters.
	const artPath = options.http?.path ?? "/album_art.cgi";
	let httpServer: HttpServer | undefined;
	let httpUrl: string | undefined;
	const httpSockets = new Set<import("node:net").Socket>();
	if (options.http) {
		const art = options.http.art;
		httpServer = createHttpServer((req, res) => {
			if (options.http?.holdOpenStatus !== undefined) {
				res.writeHead(options.http.holdOpenStatus, { "Content-Type": "text/plain" });
				res.write("x");
				return; // never ended: the client has to let go
			}
			if ((req.url ?? "").split("?")[0] !== artPath || !art) {
				res.writeHead(404).end();
				return;
			}
			const headers: Record<string, string> = { "Content-type": "image/jpeg" };
			// The device's own spelling. Deliberately not Content-Length.
			headers["Content-size"] = String(art.length);
			if (options.http?.declaredLength !== undefined) {
				headers["Content-Length"] = String(options.http.declaredLength);
			}
			res.writeHead(200, headers);
			if (options.http?.neverEnds) {
				// A body that never completes: write forever, slowly enough not to spin.
				res.write(art);
				const timer = setInterval(() => {
					if (!res.writableEnded) res.write(art);
				}, 5);
				timer.unref?.();
				res.on("close", () => clearInterval(timer));
				return;
			}
			if (options.http?.chunked) {
				// A write before end() makes Node use chunked encoding: no length is declared.
				res.write(art);
				res.end(art);
				return;
			}
			res.end(art);
		});
		httpServer.on("connection", (socket) => {
			httpSockets.add(socket);
			socket.on("close", () => httpSockets.delete(socket));
		});
		await new Promise<void>((resolve) => httpServer!.listen(0, "127.0.0.1", resolve));
		httpUrl = `http://127.0.0.1:${(httpServer.address() as { port: number }).port}`;
	}
	// Bind first so the port is a real, unused one, then let it go: connects to it
	// fail immediately with ECONNREFUSED instead of hanging for the OS timeout.
	if (options.refuseConnections) {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}

	return {
		port,
		httpUrl,
		/** Sockets of the cover web server that are still open. */
		httpOpenConnections: () => httpSockets.size,
		received,
		sockets,
		state,
		startPlayback,
		isPlaying: () => playTimer !== undefined,
		announceArtUrl() {
			// What LINK mode looks like on the wire: one frame, image type 2, carrying
			// the device's own address. Measured payload:
			// "http://10.2.0.32/album_art.cgi".
			const target = httpUrl ?? `http://127.0.0.1:${port}`;
			for (const socket of sockets) {
				if (!socket.destroyed) socket.write(frameReply("NJA", `2-${target}${artPath}`));
			}
		},
		async waitForClient(timeoutMs = 2000) {
			const start = Date.now();
			while (sockets.size === 0 && Date.now() - start < timeoutMs) {
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
			if (sockets.size === 0) throw new Error("no client connected to the mock receiver");
		},
		async waitForCommand(command, count = 1, timeoutMs = 2000) {
			const seen = () => received.filter((m) => m.command === command).length;
			const start = Date.now();
			while (seen() < count && Date.now() - start < timeoutMs) {
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
			if (seen() < count) {
				throw new Error(`expected ${count}x ${command}, got ${seen()}`);
			}
		},
		broadcast(command, parameter) {
			for (const socket of sockets) {
				if (!socket.destroyed) socket.write(frameReply(command, parameter));
			}
		},
		broadcastRaw(bytes) {
			for (const socket of sockets) {
				if (!socket.destroyed) socket.write(bytes);
			}
		},

		broadcastRawChunked(bytes, chunkSize) {
			const size = Math.max(1, Math.floor(chunkSize));
			for (const socket of sockets) {
				if (socket.destroyed) continue;
				for (let offset = 0; offset < bytes.length; offset += size) {
					socket.write(bytes.subarray(offset, offset + size));
				}
			}
		},

		resetConnections() {
			for (const socket of sockets) socket.destroy();
			sockets.clear();
		},
		async close() {
			if (autoReturnTimer) clearTimeout(autoReturnTimer);
			stopPlayback();
			for (const socket of sockets) socket.destroy();
			sockets.clear();
			if (httpServer) {
				// Before close(), not after: a `neverEnds` response holds its socket open
				// and server.close() waits for connections to finish — the teardown would
				// hang on the very case it exists to test. Also done before the early
				// return below, or a refusing mock would leak its web server.
				httpServer.closeAllConnections?.();
				const toClose = httpServer;
				await new Promise<void>((resolve) => toClose.close(() => resolve()));
			}
			// Already closed when handing out a refusing port; closing twice errors.
			if (options.refuseConnections) return;
			await new Promise<void>((resolve) => server.close(() => resolve()));
		},
	};
}
