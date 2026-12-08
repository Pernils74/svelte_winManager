import type { WindowId, WindowRect, WindowState } from "../windowManager.svelte";
import type { WindowTarget } from "../windowSync.svelte";

// --------------------------------------------------
// TYPES
// --------------------------------------------------

export type WindowMessage =
	| {
		type: "sync:state-update";
		updates: Partial<WindowState>;
	}
	| {
		type: "rpc:request";
		requestId: string;
		sourceId: string;
		targetEndpointId?: string;
		method: string;
		args: unknown[];
	}
	| {
		type: "rpc:response";
		requestId: string;
		sourceId: string;
		targetEndpointId: string;
		result?: unknown;
		error?: string;
	}
	| { type: "system:close" }
	| { type: "system:hello" }
	| { type: "system:ack" }
	| { type: "system:bye" }
	| { type: "channel:request"; topic: string }
	| { type: "channel:update"; topic: string; data: unknown };

export interface WindowEndpoint {
	wManagerId: string;
	winId: WindowId;
	parentId: WindowId | null;
}

export type WindowRecipient =
	| { type: "window"; endpoint: WindowEndpoint }
	| { type: "broadcast" };

export interface WindowTransportOptions {
	from: WindowEndpoint;
	to: WindowRecipient;
}

export interface WindowTransportPacket {
	from: WindowEndpoint;
	to: WindowRecipient;
	message: WindowMessage;
}

export type WindowViewPortType =
	| "workspace"
	| "browser-tab"
	| "browser-window"
	| "tauri-window";

export interface ExternalWindowDescriptor {
	wManagerId: string;
	winId: string;
	title: string;
	componentKey: string;
	parentId?: WindowId | null;
	renderTargetWinId?: WindowId | null;

	props: Record<string, unknown>;
	data?: unknown;
	subtree?: ExternalWindowDescriptor[];

	rect: WindowRect;
	alwaysOnTop?: boolean;
}

export type RawMessageCallback = (packet: WindowTransportPacket) => void;

export interface WindowBackend {
	readonly endpointId: string;
	readonly hasRemoteRuntimes: boolean;

	open(descriptor: ExternalWindowDescriptor, target: WindowTarget): Promise<void>;
	getInitialStateFor(winId: string): ExternalWindowDescriptor[];

	close(
		winId: string,
		wManagerId: string,
		parentId?: WindowId | null,
		sourceRuntimeId?: string,
	): Promise<void>;
	sendRaw(message: WindowMessage, options: WindowTransportOptions): Promise<void>;

	onRawMessage(winId: string, callback: RawMessageCallback): () => void;
	onBroadcast(handler: RawMessageCallback): () => void;

	destroy(): void;
}

// --------------------------------------------------
// TAURI TYPES & CONSTANTS
// --------------------------------------------------

interface TauriEventApi {
	emit(event: string, payload: unknown): Promise<void>;
	listen(event: string, handler: (event: { payload: unknown }) => void): Promise<() => void>;
}

interface TauriWebviewWindow {
	label: string;
	close(): Promise<void>;
}

interface TauriWebviewWindowApi {
	WebviewWindow: new (label: string, options: Record<string, unknown>) => {
		once(event: string, callback: (event: { payload?: unknown }) => void): void;
	};
	getAllWebviewWindows(): Promise<TauriWebviewWindow[]>;
}

const CHANNEL_NAME = "svelte_winmanager_channel";
const STORAGE_MESSAGE_PREFIX = "svelte_winmanager_message_";
const STORAGE_INIT_PREFIX = "win_payload_init_";

const TAURI_EVENT_PREFIX = "svelte-winmanager:";
const TAURI_BROADCAST_EVENT = `${TAURI_EVENT_PREFIX}broadcast`;

function createId(): string {
	return crypto.randomUUID();
}

function isBrowser(): boolean {
	return typeof window !== "undefined";
}

function isTauri(): boolean {
	return isBrowser() && "__TAURI_INTERNALS__" in window;
}

function initStorageKey(winId: string): string {
	return `${STORAGE_INIT_PREFIX}${winId}`;
}

function tauriEventName(winId: string): string {
	return `${TAURI_EVENT_PREFIX}${winId}`;
}

// --------------------------------------------------
// PACKET VALIDATION
// --------------------------------------------------

function isTransportPacket(value: unknown): value is WindowTransportPacket {
	if (!value || typeof value !== "object") {
		return false;
	}

	const packet = value as Record<string, unknown>;
	const from = packet.from as Record<string, unknown> | undefined;

	if (
		!from ||
		typeof from.wManagerId !== "string" ||
		typeof from.winId !== "string" ||
		!(from.parentId === null || typeof from.parentId === "string") ||
		!packet.to ||
		typeof packet.to !== "object" ||
		!packet.message ||
		typeof packet.message !== "object" ||
		!("type" in packet.message) ||
		typeof packet.message.type !== "string"
	) {
		return false;
	}

	const recipient = packet.to as Record<string, unknown>;
	let recipientEndpoint: Record<string, unknown> | undefined;

	if (recipient.type === "window") {
		const endpoint = recipient.endpoint as Record<string, unknown> | undefined;
		if (
			!endpoint ||
			typeof endpoint.wManagerId !== "string" ||
			typeof endpoint.winId !== "string" ||
			!(endpoint.parentId === null || typeof endpoint.parentId === "string")
		) {
			return false;
		}
		recipientEndpoint = endpoint;
	} else if (recipient.type !== "broadcast") {
		return false;
	}

	const message = packet.message as Record<string, unknown>;

	switch (message.type) {
		case "sync:state-update":
			return (
				recipient.type === "window" &&
				recipientEndpoint?.winId === from.winId &&
				!!message.updates &&
				typeof message.updates === "object" &&
				!Array.isArray(message.updates)
			);

		case "rpc:request":
			return (
				recipient.type === "window" &&
				typeof message.requestId === "string" &&
				typeof message.sourceId === "string" &&
				typeof message.method === "string" &&
				Array.isArray(message.args) &&
				(message.targetEndpointId === undefined ||
					typeof message.targetEndpointId === "string")
			);

		case "rpc:response":
			return (
				recipient.type === "window" &&
				typeof message.requestId === "string" &&
				typeof message.sourceId === "string" &&
				typeof message.targetEndpointId === "string" &&
				(message.error === undefined || typeof message.error === "string")
			);

		case "system:hello":
		case "system:ack":
		case "system:bye":
			return recipient.type === "broadcast";

		case "system:close":
			return recipient.type === "window";

		case "channel:request":
		case "channel:update":
			return recipient.type === "broadcast" && typeof message.topic === "string";

		default:
			return false;
	}
}

// --------------------------------------------------
// BACKEND MANAGER
// --------------------------------------------------

export class WindowBackendManager implements WindowBackend {
	readonly endpointId = createId();
	private channel: BroadcastChannel | null = null;
	private listeners = new Map<string, Set<RawMessageCallback>>();
	private broadcastHandlers = new Set<RawMessageCallback>();

	private openedWindows = new Map<string, Window | null>();
	private tauriListeners = new Map<string, Promise<() => void>>();

	private storageListener: ((event: StorageEvent) => void) | null = null;
	private destroyed = false;

	private remoteEndpoints = $state(new Set<string>());

	get hasRemoteRuntimes(): boolean {
		return this.remoteEndpoints.size > 0;
	}

	constructor() {
		if (isTauri()) {
			void this.initializeTauriTransport().then(() => {
				this.announcePresence();
			});
		} else {
			this.initializeBrowserTransport();
			this.announcePresence();
		}
	}

	private announcePresence(): void {
		const from = {
			wManagerId: this.endpointId,
			winId: "system",
			parentId: null,
		};

		void this.sendRaw(
			{ type: "system:hello" },
			{ from, to: { type: "broadcast" } },
		);

		if (isBrowser()) {
			globalThis.addEventListener("pagehide", () => {
				void this.sendRaw(
					{ type: "system:bye" },
					{ from, to: { type: "broadcast" } },
				);
			});
		}
	}

	// --------------------------------------------------
	// Transport initialization
	// --------------------------------------------------

	private initializeBrowserTransport(): void {
		if (typeof BroadcastChannel !== "undefined") {
			this.channel = new BroadcastChannel(CHANNEL_NAME);
			this.channel.onmessage = (event: MessageEvent<unknown>) => {
				this.receivePacket(event.data);
			};
		}

		this.storageListener = (event: StorageEvent) => {
			if (!event.key?.startsWith(STORAGE_MESSAGE_PREFIX) || !event.newValue) return;

			try {
				this.receivePacket(JSON.parse(event.newValue));
			} catch (error) {
				console.error("[WindowBackend] Invalid storage packet:", error);
			}
		};

		globalThis.addEventListener("storage", this.storageListener);
	}

	private async initializeTauriTransport(): Promise<void> {
		const modulePath = "@tauri-apps/api/event";
		const api = (await import(/* @vite-ignore */ modulePath)) as TauriEventApi;

		const unlistenBroadcast = await api.listen(TAURI_BROADCAST_EVENT, (event) => {
			if (this.destroyed) return;
			this.receivePacket(event.payload);
		});
		this.tauriListeners.set(TAURI_BROADCAST_EVENT, Promise.resolve(unlistenBroadcast));

		const params = new URLSearchParams(globalThis.location.search);
		const winId = params.get("winId");
		if (winId) {
			await this.ensureTauriListener(winId);
		}
	}

	// --------------------------------------------------
	// Window lifecycle
	// --------------------------------------------------

	async open(
		descriptor: ExternalWindowDescriptor,
		target: WindowTarget,
	): Promise<void> {
		this.assertAlive();

		if (!descriptor.winId) throw new Error("winId saknas.");
		if (!descriptor.componentKey) throw new Error("componentKey saknas.");

		switch (target) {
			case "browser-tab":
				this.openBrowserTab(descriptor);
				return;

			case "browser-window":
				this.openBrowserWindow(descriptor);
				return;

			case "tauri-window":
				await this.openTauriWindow(descriptor);
				return;

			default: {
				const _exhaustive: never = target;
				throw new Error(`Okänt fönster-target: ${String(_exhaustive)}`);
			}
		}
	}

	private buildDetachedUrl(descriptor: ExternalWindowDescriptor): URL {
		const url = new URL(globalThis.location.href);
		url.searchParams.set("winId", descriptor.winId);
		url.searchParams.set("componentKey", descriptor.componentKey);
		url.searchParams.set("title", descriptor.title);
		url.searchParams.set("wManagerId", descriptor.wManagerId);
		if (descriptor.parentId) {
			url.searchParams.set("parentId", descriptor.parentId);
		}
		if (descriptor.renderTargetWinId) {
			url.searchParams.set("renderTargetWinId", descriptor.renderTargetWinId);
		}
		return url;
	}

	getInitialStateFor(winId: string): ExternalWindowDescriptor[] {
		const raw = localStorage.getItem(initStorageKey(winId));
		if (!raw) return [];
		localStorage.removeItem(initStorageKey(winId));
		try {
			const parsed = JSON.parse(raw);
			return Array.isArray(parsed) ? parsed as ExternalWindowDescriptor[] : [];
		} catch {
			return [];
		}
	}

	private saveInitialState(descriptor: ExternalWindowDescriptor): void {
		localStorage.setItem(
			initStorageKey(descriptor.winId),
			JSON.stringify(descriptor.subtree ?? [descriptor]),
		);
	}

	private openBrowserTab(descriptor: ExternalWindowDescriptor): void {
		const url = this.buildDetachedUrl(descriptor);
		this.saveInitialState(descriptor);
		const tab = globalThis.open(url.toString(), `_blank_${descriptor.winId}`);
		if (!tab) {
			localStorage.removeItem(initStorageKey(descriptor.winId));
			throw new Error("Webbläsaren blockerade den nya fliken.");
		}
		this.openedWindows.set(descriptor.winId, tab);
	}

	private openBrowserWindow(descriptor: ExternalWindowDescriptor): void {
		const url = this.buildDetachedUrl(descriptor);
		this.saveInitialState(descriptor);
		const { winId, rect } = descriptor;
		const popup = globalThis.open(
			url.toString(),
			`detached_${winId}`,
			[
				"popup=yes",
				`width=${Math.round(rect.width)}`,
				`height=${Math.round(rect.height)}`,
				`left=${Math.round(rect.left)}`,
				`top=${Math.round(rect.top)}`,
				"location=yes",
				"toolbar=yes",
				"menubar=yes",
				"status=yes",
				"resizable=yes",
				"scrollbars=yes",
			].join(","),
		);
		if (!popup) {
			localStorage.removeItem(initStorageKey(winId));
			throw new Error("Webbläsaren blockerade popup-fönstret.");
		}
		this.openedWindows.set(winId, popup);
	}

	private async openTauriWindow(descriptor: ExternalWindowDescriptor): Promise<void> {
		const modulePath = "@tauri-apps/api/webviewWindow";
		const api = (await import(/* @vite-ignore */ modulePath)) as TauriWebviewWindowApi;
		this.saveInitialState(descriptor);
		const { wManagerId, winId, title, componentKey, rect } = descriptor;
		const params = new URLSearchParams({
			winId,
			componentKey,
			title,
			wManagerId,
		});
		if (descriptor.renderTargetWinId) {
			params.set("renderTargetWinId", descriptor.renderTargetWinId);
		}
		if (descriptor.parentId) {
			params.set("parentId", descriptor.parentId);
		}
		const webview = new api.WebviewWindow(`detached-${winId}`, {
			url: `index.html?${params.toString()}`,
			title,
			width: rect.width ?? 800,
			height: rect.height ?? 600,
			...(rect.left !== undefined ? { x: rect.left } : {}),
			...(rect.top !== undefined ? { y: rect.top } : {}),
			decorations: true,
		});
		await new Promise<void>((resolve, reject) => {
			let settled = false;
			webview.once("tauri://created", () => {
				if (settled) return;
				settled = true;
				resolve();
			});
			webview.once("tauri://error", (event) => {
				if (settled) return;
				settled = true;
				reject(new Error(String(event.payload ?? "Tauri window creation failed.")));
			});
		});
	}
	async close(
		winId: string,
		wManagerId: string,
		parentId: string | null = null,
		sourceRuntimeId = wManagerId,
	): Promise<void> {
		this.assertAlive();
		if (isTauri()) {
			await this.closeTauriWindow(winId);
			return;
		}
		const opened = this.openedWindows.get(winId);
		if (opened && !opened.closed) {
			opened.close();
			this.openedWindows.delete(winId);
			return;
		}
		const endpoint = { winId, wManagerId, parentId };
		await this.sendRaw(
			{ type: "system:close" },
			{
				from: { ...endpoint, wManagerId: sourceRuntimeId },
				to: { type: "window", endpoint },
			},
		);
	}
	private async closeTauriWindow(winId: string): Promise<void> {
		const modulePath = "@tauri-apps/api/webviewWindow";
		const api = (await import(/* @vite-ignore */ modulePath)) as TauriWebviewWindowApi;
		const windows = await api.getAllWebviewWindows();
		const target = windows.find((item) => item.label === `detached-${winId}`);
		if (target) {
			await target.close();
		}
	}
	// --------------------------------------------------
	// Raw transport
	// --------------------------------------------------
	async sendRaw(
		message: WindowMessage,
		options: WindowTransportOptions,
	): Promise<void> {
		this.assertAlive();
		const packet: WindowTransportPacket = {
			from: options.from,
			to: options.to,
			message,
		};
		if (isTauri()) {
			const modulePath = "@tauri-apps/api/event";
			const api = (await import(/* @vite-ignore */ modulePath)) as TauriEventApi;
			const eventName = options.to.type === "window"
				? tauriEventName(options.to.endpoint.winId)
				: TAURI_BROADCAST_EVENT;
			await api.emit(eventName, packet);
			return;
		}
		if (this.channel) {
			this.channel.postMessage(packet);
			return;
		}
		this.sendStoragePacket(packet);
	}
	private sendStoragePacket(packet: WindowTransportPacket): void {
		const key = `${STORAGE_MESSAGE_PREFIX}${createId()}`;
		try {
			localStorage.setItem(key, JSON.stringify(packet));
			localStorage.removeItem(key);
		} catch (error) {
			throw new Error(`Transport misslyckades: ${String(error)}`);
		}
	}
	onRawMessage(winId: string, callback: RawMessageCallback): () => void {
		this.assertAlive();
		let callbacks = this.listeners.get(winId);
		if (!callbacks) {
			callbacks = new Set();
			this.listeners.set(winId, callbacks);
		}
		callbacks.add(callback);
		if (isTauri()) {
			void this.ensureTauriListener(winId);
		}
		return () => {
			const current = this.listeners.get(winId);
			if (!current) return;
			current.delete(callback);
			if (current.size === 0) {
				this.listeners.delete(winId);
			}
		};
	}
	onBroadcast(handler: RawMessageCallback): () => void {
		this.assertAlive();
		this.broadcastHandlers.add(handler);
		return () => {
			this.broadcastHandlers.delete(handler);
		};
	}
	private async ensureTauriListener(winId: string): Promise<void> {
		if (this.tauriListeners.has(winId)) {
			await this.tauriListeners.get(winId);
			return;
		}
		const modulePath = "@tauri-apps/api/event";
		const promise = (async () => {
			const api = (await import(/* @vite-ignore */ modulePath)) as TauriEventApi;
			return api.listen(tauriEventName(winId), (event) => {
				this.receivePacket(event.payload);
			});
		})();
		this.tauriListeners.set(winId, promise);
		try {
			await promise;
		} catch (error) {
			this.tauriListeners.delete(winId);
			console.error("[WindowBackend] Tauri listener error:", error);
		}
	}
	private receivePacket(value: unknown): void {
		if (this.destroyed || !isTransportPacket(value)) {
			return;
		}
		// Ignorera paket från oss själva
		if (value.from.wManagerId === this.endpointId) {
			return;
		}
		// Handskakning mellan runtimes
		if (value.message.type === "system:hello") {
			this.remoteEndpoints = new Set([...this.remoteEndpoints, value.from.wManagerId]);
			void this.sendRaw(
				{ type: "system:ack" },
				{
					from: { wManagerId: this.endpointId, winId: "system", parentId: null },
					to: { type: "broadcast" },
				},
			);
			return;
		}
		if (value.message.type === "system:ack") {
			this.remoteEndpoints = new Set([...this.remoteEndpoints, value.from.wManagerId]);
			return;
		}
		if (value.message.type === "system:bye") {
			const next = new Set(this.remoteEndpoints);
			next.delete(value.from.wManagerId);
			this.remoteEndpoints = next;
			return;
		}
		if (
			value.message.type === "system:close" &&
			value.to.type === "window" &&
			new URLSearchParams(globalThis.location.search).get("winId") ===
				value.to.endpoint.winId
		) {
			globalThis.close();
			return;
		}
		if (value.to.type === "broadcast") {
			for (const handler of this.broadcastHandlers) {
				handler(value);
			}
			return;
		}
		this.notifyListeners(value);
	}
	private notifyListeners(packet: WindowTransportPacket): void {
		if (packet.to.type !== "window") return;
		const callbacks = this.listeners.get(packet.to.endpoint.winId);
		if (!callbacks) return;
		for (const callback of [...callbacks]) {
			try {
				callback(packet);
			} catch (error) {
				console.error("[WindowBackend] Listener error:", error);
			}
		}
	}
	// --------------------------------------------------
	// Lifecycle
	// --------------------------------------------------
	private assertAlive(): void {
		if (this.destroyed) {
			throw new Error("WindowBackendManager har förstörts.");
		}
	}
	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.channel?.close();
		this.channel = null;
		if (this.storageListener) {
			globalThis.removeEventListener("storage", this.storageListener);
			this.storageListener = null;
		}
		for (const promise of this.tauriListeners.values()) {
			void promise.then((unlisten) => unlisten());
		}
		this.tauriListeners.clear();
		this.listeners.clear();
		this.broadcastHandlers.clear();
		for (const opened of this.openedWindows.values()) {
			if (opened && !opened.closed) opened.close();
		}
		this.openedWindows.clear();
	}
}
export function createWindowBackend(): WindowBackendManager {
	return new WindowBackendManager();
}
