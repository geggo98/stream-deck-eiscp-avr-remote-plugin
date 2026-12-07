/**
 * Connection Manager (shared singleton)
 *
 * Provides a shared pool of EiscpClient connections and a generic
 * command interface for the universal Stream Deck actions.
 */

import { scopedLogger, truncateForLog } from "../logging.ts";
import { EiscpClient, createClient, type DecodedMessage } from "./client.ts";
import { PerHostRateLimiter } from "./rate-limit.ts";

const logger = scopedLogger("ConnectionManager");

/**
 * Distinct commands cached per host.
 *
 * The generated registry has 23 commands and a receiver emits a bounded set of
 * status updates, so this is far above real usage; it exists because the cache
 * key is unvalidated wire data.
 */
const MAX_CACHED_COMMANDS_PER_HOST = 256;

type CommandCallback = (rawValue: string) => void;

interface Subscription {
	host: string;
	command: string;
	callback: CommandCallback;
}

type MessageObserver = (host: string, command: string, parameter: string) => void;

/**
 * What happened to a host's connection. `connect-failed` is deliberately
 * distinct from `disconnected`: the first means we never reached the receiver
 * (unplugged, wrong IP, blocked by the local-network firewall), the second that
 * an established session went away.
 */
export type ConnectionEvent = "connected" | "disconnected" | "connect-failed";

type ConnectionObserver = (host: string, event: ConnectionEvent) => void;

export class ConnectionManager {
	private static instance: ConnectionManager;
	private clients: Map<string, EiscpClient> = new Map();
	/**
	 * How fast the plugin may query one receiver.
	 *
	 * The burst is sized for the real one it must not slow down: every action on a
	 * profile binds at once, and a full profile is a couple of dozen. Past that the
	 * sustained rate takes over, which turns a runaway loop into a slow trickle rather
	 * than a flood at a device that answers one connection.
	 */
	private readonly queryLimit = new PerHostRateLimiter({ perSecond: 10, burst: 24 });
	private stateCache: Map<string, Map<string, string>> = new Map();
	private subscriptions: Subscription[] = [];
	private messageObservers: MessageObserver[] = [];
	private connectionObservers: ConnectionObserver[] = [];
	private connecting: Map<string, Promise<EiscpClient>> = new Map();
	private evictionTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();

	/** How long a disconnected client (and its now-stale cache) stays pooled. */
	private static readonly EVICT_AFTER_MS = 10 * 60 * 1000;
	/** Injectable for tests; production uses the default. */
	private readonly evictAfterMs: number;

	constructor(evictAfterMs: number = ConnectionManager.EVICT_AFTER_MS) {
		this.evictAfterMs = evictAfterMs;
	}

	static getInstance(): ConnectionManager {
		if (!ConnectionManager.instance) {
			ConnectionManager.instance = new ConnectionManager();
		}
		return ConnectionManager.instance;
	}

	async ensureConnected(host: string, port = 60128): Promise<EiscpClient> {
		const client = this.clients.get(host);
		if (client && client.isConnected()) {
			logger.debug(`Reusing existing connection to ${host}:${port}`);
			return client;
		}

		// Actions appearing together on a profile page all fire ensureConnected
		// for the same host at once; they must share one connect attempt.
		const inFlight = this.connecting.get(host);
		if (inFlight) {
			logger.debug(`Joining in-flight connect to ${host}:${port}`);
			return inFlight;
		}

		const attempt = this.connectClient(host, port);
		this.connecting.set(host, attempt);
		try {
			return await attempt;
		} catch (err) {
			// A client whose connect failed never emits "disconnected" (the
			// close handler is only attached after a successful connect), so
			// without this it would sit in the pool forever.
			this.scheduleEviction(host);
			// Same reason the eviction is needed: nothing else reports this, and
			// "we could not reach the receiver at all" is exactly what the power
			// state display has to distinguish from standby.
			this.notifyConnection(host, "connect-failed");
			throw err;
		} finally {
			this.connecting.delete(host);
		}
	}

	/**
	 * Drop every live connection and connect again, so the next socket is made with
	 * whatever the network binding says *now*. Called when that setting changes.
	 *
	 * Only hosts that are connected are touched; a host that is down will pick the
	 * new binding up on its own next connect. The reconnect is started in the
	 * background, after the old sockets' `close` events have been delivered:
	 * those report `disconnected`, and a `disconnected` arriving after the new
	 * `connected` would leave a reachable receiver titled "Offline". A reconnect
	 * that fails reports `connect-failed` and the status tracker's backoff probes
	 * take it from there, exactly as for any receiver that vanishes.
	 *
	 * @returns the hosts that were dropped.
	 */
	reconnectAll(): string[] {
		const dropped: Array<{ host: string; port: number }> = [];
		for (const [host, client] of this.clients) {
			if (!client.isConnected()) continue;
			dropped.push({ host, port: client.getConnectionInfo().port });
			client.disconnect();
		}
		if (dropped.length === 0) return [];
		logger.info(`Network binding changed; reconnecting ${dropped.length} receiver(s)`);
		// `destroy()` delivers `close` on the next tick; setImmediate runs after it.
		setImmediate(() => {
			for (const { host, port } of dropped) {
				this.ensureConnected(host, port).catch((err) => {
					logger.warn(`Reconnect to ${host} after a binding change failed: ${err}`);
				});
			}
		});
		return dropped.map((d) => d.host);
	}

	private async connectClient(host: string, port: number): Promise<EiscpClient> {
		let client = this.clients.get(host);
		// A port change is a reconfiguration: replace the pooled client
		// instead of silently ignoring the requested port.
		if (client && client.getConnectionInfo().port !== port) {
			logger.info(`Port for ${host} changed to ${port}; replacing pooled client`);
			client.disconnect();
			this.clients.delete(host);
			client = undefined;
		}
		if (!client) {
			logger.info(`Creating new client for ${host}:${port}`);
			client = createClient({
				host,
				port,
				autoQuery: false,
				debugLog: false,
				logger,
			});
			this.clients.set(host, client);
			this.stateCache.set(host, new Map());

			// Listen for all messages to update cache and notify subscribers
			client.on("message", (msg: DecodedMessage) => {
				logger.debug(`Received message from ${host}: ${msg.command} ${msg.parameter}`);
				this.handleMessage(host, msg);
			});

			client.on("error", (err: Error) => {
				logger.error(`Client error for ${host}: ${err.message}`);
			});

			client.on("disconnected", () => {
				logger.warn(`Client disconnected from ${host}`);
				this.scheduleEviction(host);
				this.notifyConnection(host, "disconnected");
			});

			client.on("connected", () => {
				this.cancelEviction(host);
				this.notifyConnection(host, "connected");
			});
		} else {
			logger.info(`Reconnecting existing client to ${host}:${port}`);
		}

		if (!client.isConnected()) {
			logger.info(`Connecting to ${host}:${port}...`);
			await client.connect();
			logger.info(`Connected to ${host}:${port}`);
		}

		return client;
	}

	// These ran at INFO, which the SDK writes in every configuration — so a LAN IP
	// plus every command and value the user sent landed on disk during normal use.
	// DEBUG keeps them for troubleshooting without making the log a usage record,
	// and device-supplied results are truncated and escaped.
	async sendCommand(host: string, command: string, parameter: string): Promise<void> {
		logger.debug(`sendCommand: ${command} ${parameter} -> ${host}`);
		const client = await this.ensureConnected(host);
		await client.send(command, parameter);
		logger.debug(`sendCommand: ${command} ${parameter} sent successfully`);
	}

	/**
	 * Ask the receiver for a value.
	 *
	 * Rate-limited per host, and deliberately only here rather than on `sendCommand`:
	 * queries are what the plugin generates *by itself* — every action's bind, the
	 * power heartbeat, the now-playing pre-fill — and they all fire together at
	 * startup or on a profile switch. Sets come from a key press and are limited by
	 * the finger on the key, so throttling them would only add latency to the one
	 * thing the user is waiting for.
	 *
	 * These receivers accept a single connection and cope badly with bursts, so the
	 * ceiling lives at this boundary rather than in each caller: per-call-site
	 * discipline holds only until the next call site.
	 */
	async queryCommand(host: string, command: string): Promise<string> {
		logger.debug(`queryCommand: ${command} -> ${host}`);
		await this.queryLimit.acquire(host);
		const client = await this.ensureConnected(host);
		const result = await client.query(command);
		logger.debug(`queryCommand: ${command} -> ${truncateForLog(result)}`);
		return result;
	}

	getCachedValue(host: string, command: string): string | undefined {
		return this.stateCache.get(host)?.get(command);
	}

	/**
	 * Evict a client that stayed disconnected: the pool would otherwise keep
	 * dead clients and their stale state cache forever. Subscriptions are
	 * untouched — they belong to actions and re-apply on the next connect.
	 */
	private scheduleEviction(host: string): void {
		this.cancelEviction(host);
		const timer = setTimeout(() => {
			this.evictionTimers.delete(host);
			// A reconnect may be in flight right now (isConnected() is false
			// while CONNECTING): evicting would orphan a client that then
			// completes its connect outside the pool — duplicate dispatch and
			// a leaked TCP session. Re-arm instead; a failed attempt
			// re-schedules eviction itself, a successful one cancels it.
			if (this.connecting.has(host)) {
				this.scheduleEviction(host);
				return;
			}
			const client = this.clients.get(host);
			if (client && !client.isConnected()) {
				logger.info(`Evicting disconnected client for ${host} (stale for ${this.evictAfterMs} ms)`);
				this.clients.delete(host);
				this.stateCache.delete(host);
			}
		}, this.evictAfterMs);
		timer.unref?.();
		this.evictionTimers.set(host, timer);
	}

	private cancelEviction(host: string): void {
		const timer = this.evictionTimers.get(host);
		if (timer) {
			clearTimeout(timer);
			this.evictionTimers.delete(host);
		}
	}

	onCommandUpdate(host: string, command: string, cb: CommandCallback): () => void {
		const sub: Subscription = { host, command, callback: cb };
		this.subscriptions.push(sub);

		return () => {
			const idx = this.subscriptions.indexOf(sub);
			if (idx >= 0) this.subscriptions.splice(idx, 1);
		};
	}

	/**
	 * Observe every decoded message from every host (after the cache is updated).
	 * Used by passive name discovery, which must see all traffic regardless of
	 * which actions are subscribed. Returns an unsubscribe function.
	 */
	addMessageObserver(cb: MessageObserver): () => void {
		this.messageObservers.push(cb);
		return () => {
			const idx = this.messageObservers.indexOf(cb);
			if (idx >= 0) this.messageObservers.splice(idx, 1);
		};
	}

	/**
	 * Observe connect/disconnect/connect-failure for every host.
	 *
	 * These already happened inside the pool (they drive eviction and the log);
	 * they are published because no action can otherwise tell "the receiver is in
	 * standby" from "the receiver is not there at all" — both look like a rejected
	 * promise. Returns an unsubscribe function.
	 */
	addConnectionObserver(cb: ConnectionObserver): () => void {
		this.connectionObservers.push(cb);
		return () => {
			const idx = this.connectionObservers.indexOf(cb);
			if (idx >= 0) this.connectionObservers.splice(idx, 1);
		};
	}

	/** A throwing observer must not stop delivery to the remaining ones. */
	private notifyConnection(host: string, event: ConnectionEvent): void {
		for (const observer of this.connectionObservers) {
			try {
				observer(host, event);
			} catch (err) {
				logger.error(`connection observer failed for ${host}/${event}: ${err}`);
			}
		}
	}

	/**
	 * Cache a value. The command name is 3 arbitrary characters straight off the
	 * wire (parseIscpMessage validates neither the unit nor the command), so a
	 * device emitting varying names would otherwise add a key per name and hold
	 * them until the host is evicted. Refuse new keys past the cap but keep
	 * updating ones already tracked, so the actions in use stay current.
	 */
	private writeCache(host: string, command: string, parameter: string): void {
		const hostCache = this.stateCache.get(host);
		if (!hostCache) return;
		if (hostCache.has(command) || hostCache.size < MAX_CACHED_COMMANDS_PER_HOST) {
			hostCache.set(command, parameter);
		} else {
			logger.debug(
				`state cache for ${host} is full (${MAX_CACHED_COMMANDS_PER_HOST} commands); ` +
					`ignoring ${truncateForLog(command, 8)}`,
			);
		}
	}

	/** A throwing callback (e.g. a render error in an action) must not stop delivery. */
	private notifySubscribers(host: string, command: string, parameter: string): void {
		for (const sub of this.subscriptions) {
			if (sub.host === host && sub.command === command) {
				try {
					sub.callback(parameter);
				} catch (err) {
					logger.error(`subscriber for ${host}/${command} threw: ${err}`);
				}
			}
		}
	}

	/**
	 * Publish a value the plugin *worked out* rather than received.
	 *
	 * Exists for one measured reason: some settings are not reported. A VSX-S520D
	 * never broadcasts `RES`, and `RES QSTN` returns only what the protocol last
	 * wrote — switch 4K upscaling off at the receiver and the query still answers
	 * the old value indefinitely. The change is announced *only* as front-panel
	 * text, so the text is the sole evidence, and it has to reach both the render
	 * path and the cache: the cache is what `onKeyDown` reads to decide which way
	 * to flip, so correcting the picture alone would leave the next press sending
	 * the wrong value.
	 *
	 * Deliberately does **not** run the message observers. Those exist for real
	 * wire traffic — passive name discovery infers what the display is doing from
	 * which commands arrive, and handing it a frame the device never sent would be
	 * a lie it then reasons from.
	 *
	 * The caller owns the inference. This method takes no view on whether the value
	 * is plausible; it is the same write the wire would have performed.
	 */
	publishDerivedValue(host: string, command: string, parameter: string): void {
		logger.debug(`derived value for ${host}: ${command} ${parameter}`);
		this.writeCache(host, command, parameter);
		this.notifySubscribers(host, command, parameter);
	}

	private handleMessage(host: string, msg: DecodedMessage): void {
		const command = msg.command;
		const parameter = msg.parameter;

		this.writeCache(host, command, parameter);
		this.notifySubscribers(host, command, parameter);

		// Notify generic observers (cache is already up to date).
		for (const observer of this.messageObservers) {
			try {
				observer(host, command, parameter);
			} catch (err) {
				logger.error(`message observer failed for ${command}: ${err}`);
			}
		}
	}
}
