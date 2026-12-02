import type {
	ExternalWindowDescriptor,
	WindowBackend,
	WindowMessage,
	WindowTransportPacket,
} from "./svelte_winmanager/windowBackend.svelte";
import type { WindowId, WindowInstance, WindowManager, WindowState } from "./windowManager.svelte";

// --------------------------------------------------
// TYPES
// --------------------------------------------------

export type WindowTarget =
	| "browser-tab"
	| "browser-window"
	| "tauri-window";

interface SyncSession {
	unsubscribe: () => void;
}

// --------------------------------------------------
// HELPERS
// --------------------------------------------------

function snapshot<T>(value: T): T {
	return $state.snapshot(value) as T;
}

function isWindowStateUpdateMessage(
	value: WindowMessage,
): value is Extract<WindowMessage, { type: "sync:state-update" }> {
	if (value.type !== "sync:state-update") {
		return false;
	}

	const numericKeys = new Set([
		"left",
		"top",
		"width",
		"height",
		"transparency",
	]);

	const booleanKeys = new Set([
		"isMinimized",
		"isMaximized",
		"isFocused",
	]);

	if (!value.updates || typeof value.updates !== "object") {
		return false;
	}

	return Object.entries(value.updates as Record<string, unknown>).every(
		([key, item]) => {
			if (numericKeys.has(key)) {
				return typeof item === "number" && Number.isFinite(item);
			}
			return booleanKeys.has(key) && typeof item === "boolean";
		},
	);
}

// --------------------------------------------------
// WINDOW SYNC
// --------------------------------------------------

export class WindowSync {
	private readonly sessions = new Map<string, SyncSession>();
	private destroyed = false;

	constructor(
		private readonly backend: WindowBackend,
		private readonly localRuntimeId: string,
	) {}

	// ----------------------------------------------
	// OPEN
	// ----------------------------------------------

	/**
	 * Öppnar ett externt fönster med en ren snapshot av dess lokala UI-props.
	 */
	async open(
		rootDescriptor: ExternalWindowDescriptor,
		target: WindowTarget,
	): Promise<void> {
		this.assertAlive();

		const cleanDescriptors = snapshot({
			...rootDescriptor,
			props: rootDescriptor.props ?? {},
		});

		await this.backend.open(cleanDescriptors, target);
	}

	// ----------------------------------------------
	// MONITOR WINDOW STATE (minimized, size, pos)
	// ----------------------------------------------

	startToMonitor(
		win: WindowInstance,
		wManager: WindowManager,
	): () => void {
		this.assertAlive();
		this.stop(win.winId);

		let stopped = false;

		const unsubscribe = this.backend.onRawMessage(
			win.winId,
			(packet: WindowTransportPacket) => {
				if (stopped || this.destroyed) return;

				if (
					packet.to.type !== "window" ||
					packet.to.endpoint.winId !== win.winId ||
					packet.to.endpoint.wManagerId !== win.wManagerId
				) {
					return;
				}

				if (isWindowStateUpdateMessage(packet.message)) {
					try {
						wManager.updateState(win.winId, packet.message.updates, {
							publish: false,
						});
					} catch (error) {
						console.error(
							`[WindowSync] Kunde inte applicera fönstertillstånd för ${win.title}:`,
							error,
						);
					}
				}
			},
		);

		this.sessions.set(win.winId, {
			unsubscribe: () => {
				stopped = true;
				unsubscribe();
			},
		});

		return () => this.stop(win.winId);
	}

	// ----------------------------------------------
	// SEND STATE UPDATE
	// ----------------------------------------------

	async sendStateUpdate(
		winId: WindowId,
		updates: Partial<WindowState>,
		wManagerId: string,
		parentId: WindowId | null,
		sourceRuntimeId: string,
	): Promise<void> {
		this.assertAlive();

		const message: Extract<WindowMessage, { type: "sync:state-update" }> = {
			type: "sync:state-update",
			updates: snapshot(updates),
		};

		await this.backend.sendRaw(message, {
			from: {
				wManagerId: sourceRuntimeId,
				winId,
				parentId,
			},
			to: {
				type: "window",
				endpoint: { wManagerId, winId, parentId },
			},
		});
	}

	// ----------------------------------------------
	// CLOSE & LIFECYCLE
	// ----------------------------------------------

	async close(
		winId: string,
		wManagerId: string,
		parentId: WindowId | null = null,
	): Promise<void> {
		this.stop(winId);

		await this.backend.close(
			winId,
			wManagerId,
			parentId,
			this.localRuntimeId,
		);
	}

	stop(winId: string): void {
		const session = this.sessions.get(winId);
		if (!session) return;

		session.unsubscribe();
		this.sessions.delete(winId);
	}

	destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;

		for (const winId of [...this.sessions.keys()]) {
			this.stop(winId);
		}
	}

	private assertAlive(): void {
		if (this.destroyed) {
			throw new Error("WindowSync har förstörts.");
		}
	}
}
