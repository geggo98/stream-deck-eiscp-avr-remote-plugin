/**
 * Fetch the cover from the receiver's own web server instead of off the wire.
 *
 * Measured on the reference VSX-S520D (2026-07-27): the unit serves
 * `http://<ip>/album_art.cgi` unauthenticated, and it **follows the track
 * immediately** — a skip to the next song and the very first request already
 * returned the new picture (49 742 B -> 119 487 B, both valid JPEG 512x512). The
 * widely repeated claim that this endpoint is "a static, non-refreshing image" is a
 * client-side caching artefact; requesting with `no-store` shows it changing at once.
 *
 * Two reasons to prefer it when it is available:
 *
 *   - **It costs the eISCP link nothing.** In data mode one track change is 368–792
 *     frames of hex at ~1 800 frames/s down the single connection the receiver
 *     allows. Over HTTP it is one request on a separate socket.
 *   - **It works before anything has been pushed.** Inline art only arrives on connect
 *     or on a track change, so a freshly started plugin has no cover until the song
 *     ends. An HTTP request has one straight away.
 *
 * ## The rule about the URL
 *
 * When jacket art is in LINK mode the receiver announces the address itself, in an
 * `NJA` frame with image type `2`. That address is **device-controlled input**, so it
 * is not followed as given: only its path is taken, and the request always goes to the
 * receiver this plugin is already talking to. A receiver that pointed somewhere else —
 * compromised, misconfigured, or simply on a network where the address means something
 * different — would otherwise have the plugin fetching from a host the user never
 * configured.
 */

import { createHash } from "node:crypto";
import http from "node:http";
import type net from "node:net";

import { scopedLogger } from "../logging.ts";
import { makeBoundSocket, type MakeBoundSocketOptions } from "../net/index.ts";
import { MAX_ART_BYTES, type ArtImage, stripJpegMetadata } from "./jacket-art.ts";

const logger = scopedLogger("ArtHttp");

/** The path this firmware serves the cover from, and the fallback when none is announced. */
export const DEFAULT_ART_PATH = "/album_art.cgi";

/** A slow or hanging web server must not hold up anything else. */
export const ART_FETCH_TIMEOUT_MS = 5_000;

/**
 * Reduce a device-announced URL to a path we are willing to request.
 *
 * Returns the path only — never a host. The caller pairs it with the receiver it is
 * already connected to, which is the whole point: whatever the device claims, the
 * request goes where the user pointed the plugin.
 *
 * Rejects anything that is not a plain http(s) URL, so a `file:`, `data:` or
 * credential-carrying address cannot get through.
 */
export function artPathFrom(announced: string | undefined): string {
	if (!announced) return DEFAULT_ART_PATH;
	let parsed: URL;
	try {
		parsed = new URL(announced.trim());
	} catch {
		// Some firmwares may announce a bare path rather than a full URL.
		const trimmed = announced.trim();
		return trimmed.startsWith("/") && !trimmed.startsWith("//") ? trimmed : DEFAULT_ART_PATH;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return DEFAULT_ART_PATH;
	if (parsed.username || parsed.password) return DEFAULT_ART_PATH;
	return `${parsed.pathname}${parsed.search}`;
}

/**
 * Where body chunks come from. The fetch path and the interface-bound
 * `node:http` path both reduce to this, so the size cap below exists exactly once.
 */
interface ChunkSource {
	read(): Promise<{ done: boolean; value?: Uint8Array }>;
	/** Stop the transfer; the peer may still be sending. */
	cancel(): Promise<void>;
	release?(): void;
}

/** What the two transports have in common once the headers are in. */
interface ArtResponse {
	ok: boolean;
	status: number;
	/** The declared `Content-Length`, if any (this firmware sends none). */
	contentLength: string | null;
	body: ChunkSource;
}

/**
 * Read a response body, giving up the moment it exceeds the cap.
 *
 * `response.arrayBuffer()` cannot be used here: it buffers the **whole** body before
 * anything can look at the size, so a server that streams without end — or simply one
 * serving something far larger than a cover — decides how much memory this process
 * spends. That is the exact failure the repo's transport already guards against, and
 * a declared `Content-Length` is no substitute: it is a claim, and this firmware does
 * not even send one (it emits a non-standard `Content-size`), so on the real device
 * the streaming cap is the *only* bound.
 *
 * Chunks are collected and joined once at the end rather than concatenated per read —
 * the per-chunk concat is the quadratic pattern already removed from `ReceiveBuffer`.
 */
async function readBounded(source: ChunkSource, maxBytes: number, host: string): Promise<Buffer | undefined> {
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await source.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				logger.warn(`${host}: cover stream passed the ${maxBytes}-byte limit; aborting`);
				await source.cancel().catch(() => {});
				return undefined;
			}
			chunks.push(value);
		}
	} finally {
		source.release?.();
	}
	return Buffer.concat(chunks, total);
}

/** The global-`fetch` transport: the system-routing path. */
function fromFetch(response: Response): ArtResponse {
	const reader = response.body?.getReader();
	let body: ChunkSource;
	if (reader) {
		body = {
			read: () => reader.read(),
			cancel: () => reader.cancel(),
			release: () => reader.releaseLock?.(),
		};
	} else {
		// No streaming body (a stubbed response in tests, or a runtime without it).
		// Falling back means trusting the peer, so the cap is applied right after the
		// read and this path stays the exception rather than the rule.
		let sent = false;
		body = {
			read: async () => {
				if (sent) return { done: true };
				sent = true;
				return { done: false, value: new Uint8Array(await response.arrayBuffer()) };
			},
			cancel: async () => {},
		};
	}
	return { ok: response.ok, status: response.status, contentLength: response.headers.get("content-length"), body };
}

/**
 * The interface-bound transport. `fetch` cannot take a local address or a
 * pre-made socket, so with a binding active the request goes through
 * `node:http` over the bound socket. Same URL rule as the fetch path: the host is
 * the connected receiver and only the path comes from the announcement.
 */
function requestBound(
	url: string,
	bound: { localAddress?: string; socket?: net.Socket },
	signal: AbortSignal,
): Promise<ArtResponse> {
	return new Promise((resolve, reject) => {
		// `url` was built from the connected receiver's host (which may carry a port, as the
		// test double does), so it is parsed rather than split by hand.
		const target = new URL(url);
		// No pooling: the next request must be bound afresh. `agent: false` would do for the
		// address mechanism, but Node ignores the `createConnection` *option* with it (measured on
		// Node 24: 0 calls), so the pinned socket would silently never be used. A single-use
		// agent whose `createConnection` hands out the pinned socket is honoured.
		const agent = new http.Agent({ keepAlive: false });
		if (bound.socket) {
			agent.createConnection = () => {
				const socket = bound.socket!;
				socket.connect({ host: target.hostname, port: Number(target.port) || 80 });
				return socket;
			};
		}
		const req = http.request({
			host: target.hostname,
			port: Number(target.port) || 80,
			path: `${target.pathname}${target.search}`,
			method: "GET",
			headers: { "Cache-Control": "no-store" },
			signal,
			agent,
			...(bound.socket ? {} : { localAddress: bound.localAddress }),
		});
		req.once("error", reject);
		req.once("response", (res) => {
			const it = res[Symbol.asyncIterator]();
			// A late socket error after we stopped listening must not become an uncaught exception.
			res.on("error", () => {});
			const status = res.statusCode ?? 0;
			resolve({
				ok: status >= 200 && status < 300,
				status,
				contentLength: typeof res.headers["content-length"] === "string" ? res.headers["content-length"] : null,
				body: {
					read: async () => {
						const next = await it.next();
						return next.done ? { done: true } : { done: false, value: next.value as Uint8Array };
					},
					cancel: async () => {
						res.destroy();
					},
				},
			});
		});
		req.end();
	});
}

/** Close a response nobody will read; otherwise its socket stays open until the peer lets go. */
async function discardBody(response: ArtResponse): Promise<void> {
	try {
		await response.body.cancel();
	} catch {
		/* best effort */
	}
}

export interface FetchArtOptions {
	/** Injected in tests. */
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
	maxBytes?: number;
	/** Test seam for the opt-in interface binding (interface table, platform). */
	binding?: MakeBoundSocketOptions;
}

/**
 * The same container check the inline path applies: the bytes decide, not a header.
 *
 * A web server can claim any content type, and this image is about to be handed
 * straight to a renderer.
 */
function verify(bytes: Buffer): ArtImage["type"] | undefined {
	if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
		return bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9 ? "jpeg" : undefined;
	}
	if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return "bmp";
	return undefined;
}

/**
 * Fetch the cover from `host`, using the path the device announced (if any).
 *
 * Resolves to `undefined` on every failure — a missing cover is a cosmetic loss, and
 * this must never be a reason something else breaks. Failures are logged at debug,
 * because a receiver without a web server would otherwise fill the log once per track.
 */
export async function fetchCoverOverHttp(
	host: string,
	announcedUrl?: string,
	options: FetchArtOptions = {},
): Promise<ArtImage | undefined> {
	const doFetch = options.fetchImpl ?? fetch;
	const maxBytes = options.maxBytes ?? MAX_ART_BYTES;
	const path = artPathFrom(announcedUrl);
	// Built from the host we are connected to, never from the announced authority.
	const url = `http://${host}${path}`;

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? ART_FETCH_TIMEOUT_MS);
	timer.unref?.();
	try {
		// `no-store`: the endpoint updates the moment the track does, and a cached
		// response is exactly the "static image" other integrations report.
		const bound = makeBoundSocket(host, options.binding);
		if (bound.kind === "failed") {
			// Never fall back: the user excluded the system route. A missing cover is cosmetic.
			logger.debug(`${host}: cover request not made: ${bound.error.message}`);
			return undefined;
		}
		const response =
			bound.kind === "bound"
				? await requestBound(url, bound, controller.signal)
				: fromFetch(await doFetch(url, { signal: controller.signal, cache: "no-store" }));
		if (!response.ok) {
			logger.debug(`${host}: cover request returned ${response.status}`);
			await discardBody(response);
			return undefined;
		}
		// Check the declared length before reading, so an absurd one costs nothing.
		const declared = Number(response.contentLength);
		if (Number.isFinite(declared) && declared > maxBytes) {
			logger.warn(`${host}: cover of ${declared} bytes exceeds the ${maxBytes}-byte limit`);
			await discardBody(response);
			return undefined;
		}
		const bytes = await readBounded(response.body, maxBytes, host);
		if (!bytes) return undefined;
		const type = verify(bytes);
		if (!type) {
			logger.debug(`${host}: cover response is not a JPEG or BMP (${bytes.length} bytes)`);
			return undefined;
		}
		// Same treatment as the inline path, and it has to be the same: the two are
		// de-duplicated against each other by content hash, so one stripping and the
		// other not would make every cover look like two different pictures.
		const image = type === "jpeg" ? stripJpegMetadata(bytes) : bytes;
		return { type, bytes: image, frames: 0, hash: createHash("sha256").update(image).digest("hex").slice(0, 16) };
	} catch (err) {
		logger.debug(`${host}: cover request failed: ${err instanceof Error ? err.message : String(err)}`);
		return undefined;
	} finally {
		clearTimeout(timer);
	}
}
