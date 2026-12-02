import { type Component, getContext, hasContext, setContext } from "svelte";
import {
	createWindowBackend,
	type ExternalWindowDescriptor,
	type WindowBackend,
	type WindowViewPortType,
} from "./windowBackend.svelte.ts";
import { getComponentByKey, getComponentKey, registerComponents } from "./windowComponentRegistry.ts";
import { type ActionMap, bindContract, type WindowContract } from "./windowContract.svelte.ts";
import { createRpcTransport, WindowRpc } from "./windowRpc.ts";
import { WindowSync } from "./windowSync.svelte.ts";

export const WINDOW_MANAGER_ROOT_ID = "wm_root";
export const EPSILON = 3;
export const MIN_WIDTH = 160;
export const MIN_HEIGHT = 100;

const MAXIMIZE_EPSILON = 5;

export interface AppConfig {
	theme: "light" | "dark";
	locale: string;
	modules: string[];
	onlySingleton: boolean;
	[key: string]: unknown;
}

const DEFAULT_CONFIG: AppConfig = {
	theme: "light",
	locale: "sv-SE",
	modules: [],
	onlySingleton: false,
};

export type WindowId = string;

export type DockSide = "left" | "right" | "top" | "bottom";

export type ResizeMode =
	| "left"
	| "right"
	| "top"
	| "bottom"
	| "top-left"
	| "top-right"
	| "bottom-left"
	| "bottom-right";

// export type WindowTiltlebarComponent = Component<WindowComponentProps<any>>;
export type WindowTitlebarComponent<TProps extends object = any> = Component<{
	win: WindowInstance<TProps>;
	winId: WindowId;
	renderTargetWinId: WindowId | null;
}>;

export interface WindowDocking {
	left?: WindowId;
	right?: WindowId;
	top?: WindowId;
	bottom?: WindowId;
}

export interface WindowRect {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface WindowState extends WindowRect {
	isMinimized: boolean;
	isMaximized: boolean;
	transparency: number;
	isFocused: boolean;
}

// export interface WindowComponentProps<
// 	TProps extends Record<string, unknown> = Record<string, unknown>,
// > {
// 	win: WindowInstance<TProps>;
// 	winId: WindowId;
// 	parentId: WindowId;
// 	renderTargetWinId: WindowId | null;
// }

// I windowManager.svelte.ts:
export interface WindowComponentProps<
	// TProps extends object = Record<string, unknown>,
	TProps extends object = any,
> {
	win: WindowInstance<TProps>;
	winId: WindowId;
	parentId: WindowId;
	renderTargetWinId: WindowId | null;
}

export interface WindowInstance<
	// TProps extends Record<string, unknown> = Record<string, unknown>,
	TProps extends object = any,
	TData = unknown,
> {
	wManagerId: string;
	winId: WindowId;
	parentId: WindowId | null;
	renderTargetWinId: WindowId | null;

	title: string;
	thumbnail: string | null;

	component: Component<any> | null;
	componentKey: string;

	/**
	 * Lokalt UI-state per fönsterinstans (klonas vid duplicering, följer med vid detach).
	 */
	props: TProps & Record<string, unknown>;

	data: TData;

	boundingEl: HTMLElement | null;
	rect: WindowRect;
	runtime?: { type?: string; id?: string };
	context?: unknown;

	isMaximized: boolean;
	transparency: number;
	isFocused: boolean;
	isMinimized: boolean;

	storedState: WindowRect | null;

	zIndex: number;
	tileOffset: number;

	showButtons: boolean;
	docking: WindowDocking;
	titlebar?: WindowTitlebarComponent;
}

export type OpenWindowOptions<
	// TProps extends Record<string, unknown> = Record<string, unknown>,
	TProps extends object = any,
	TData = unknown,
> =
	& Partial<
		Pick<
			WindowInstance<TProps, TData>,
			| "winId"
			| "title"
			| "parentId"
			| "renderTargetWinId"
			| "boundingEl"
			| "tileOffset"
			| "transparency"
			| "showButtons"
			| "docking"
			| "titlebar"
			| "componentKey"
		>
	>
	& {
		props?: TProps;
		data?: TData;
		left?: number;
		top?: number;
		width?: number;
		height?: number;
	};

function rectOf(win: WindowInstance): WindowRect {
	const { left, top, width, height } = win.rect;
	return { left, top, width, height };
}

function overlaps(
	startA: number,
	endA: number,
	startB: number,
	endB: number,
): boolean {
	return startA < endB - EPSILON && endA > startB + EPSILON;
}

export class WindowManager {
	windows = $state<WindowInstance[]>([]);
	readonly wManagerId = crypto.randomUUID();
	public readonly config: AppConfig;
	public currentParentId: WindowId | null = null;

	private zCounter = 1;
	public readonly backend: WindowBackend;
	public readonly sync: WindowSync;

	private readonly localActions = new Map<string, (...args: any[]) => any>();
	private readonly globalRpc: WindowRpc;

	private readonly channels = new Map<
		string,
		{
			hasValue: boolean;
			getRaw: () => unknown;
			setRemote: (val: unknown) => void;
		}
	>();

	constructor(options: WindowManagerOptions = {}) {
		this.config = {
			...DEFAULT_CONFIG,
			...options.config,
		};

		this.backend = options.backend ?? createWindowBackend();
		this.sync = new WindowSync(this.backend, this.wManagerId);

		this.globalRpc = new WindowRpc(
			createRpcTransport(this.backend),
			"system:actions",
			{
				wManagerId: () => this.wManagerId,
				localRuntimeId: this.wManagerId,
				parentId: null,
			},
		);

		this.backend.onBroadcast((packet) => {
			const msg = packet.message;

			if (msg.type === "channel:request") {
				const ch = this.channels.get(msg.topic);
				if (ch?.hasValue) {
					void this.backend.sendRaw(
						{ type: "channel:update", topic: msg.topic, data: ch.getRaw() },
						{
							from: { wManagerId: this.wManagerId, winId: "system", parentId: null },
							to: { type: "broadcast" },
						},
					);
				}
				return;
			}

			if (msg.type === "channel:update") {
				const ch = this.channels.get(msg.topic);
				if (ch) {
					ch.setRemote(msg.data);
				} else {
					this.channel(msg.topic, msg.data);
				}
			}
		});

		this.windows.push({
			wManagerId: this.wManagerId,
			winId: WINDOW_MANAGER_ROOT_ID,
			parentId: null,
			title: "Root Workspace",
			thumbnail: null,
			component: null,
			componentKey: "",
			props: {},
			data: {},
			renderTargetWinId: null,
			boundingEl: null,
			rect: {
				left: 0,
				top: 0,
				width: 1920,
				height: 1080,
			},
			isMinimized: false,
			isMaximized: false,
			transparency: 1,
			isFocused: false,
			storedState: null,
			zIndex: 0,
			tileOffset: 0,
			showButtons: false,
			docking: {},
		});
	}

	// --------------------------------------------------
	// CENTRAL STORE (CONTRACTS, CHANNELS & ACTIONS)
	// --------------------------------------------------

	useContract<TData, TActions extends ActionMap>(
		contract: WindowContract<TData, TActions>,
		instanceId?: string,
	) {
		return bindContract(this, contract, instanceId);
	}

	onAction<TArgs extends any[], TResult>(
		actionKey: string,
		handler: (...args: TArgs) => TResult | Promise<TResult>,
	): () => void {
		this.localActions.set(actionKey, handler);

		const unregisterRpc = this.globalRpc.register(
			`action:${actionKey}`,
			async (...args: unknown[]) => handler(...(args as TArgs)),
		);

		return () => {
			this.localActions.delete(actionKey);
			unregisterRpc();
		};
	}

	async callAction<TResult = unknown>(
		actionKey: string,
		...args: unknown[]
	): Promise<TResult> {
		const localHandler = this.localActions.get(actionKey);
		if (localHandler) {
			return await localHandler(...args);
		}

		if (!this.backend.hasRemoteRuntimes) {
			throw new Error(`Ingen hanterare hittades för action "${actionKey}".`);
		}

		return await this.globalRpc.call<TResult>(`action:${actionKey}`, ...args);
	}

	channel<T>(topic: string, initialValue?: T): { data: T } {
		let entry = this.channels.get(topic);

		if (!entry) {
			const self = this;
			let rawValue = $state.raw<T | undefined>(initialValue);
			let hasValue = initialValue !== undefined;
			let scheduled = false;

			entry = {
				get hasValue() {
					return hasValue;
				},
				getRaw() {
					return rawValue;
				},
				setRemote(newValue: unknown) {
					rawValue = newValue as T;
					hasValue = true;
				},
				get data() {
					return rawValue as T;
				},
				set data(newValue: T) {
					rawValue = newValue;
					hasValue = true;
					if (self.backend.hasRemoteRuntimes) {
						void self.backend.sendRaw(
							{ type: "channel:update", topic, data: newValue },
							{
								from: { wManagerId: self.wManagerId, winId: "system", parentId: null },
								to: { type: "broadcast" },
							},
						);
					}
				},
			} as any;
			// 	set data(newValue: T) {
			// 		rawValue = newValue;
			// 		hasValue = true;

			// 		if (self.backend.hasRemoteRuntimes && !scheduled) {
			// 			scheduled = true;
			// 			// Samla ihop alla ändringar inom samma bildruta och skicka bara det SENASTE värdet!
			// 			requestAnimationFrame(() => {
			// 				scheduled = false;
			// 				if (!self.backend.hasRemoteRuntimes) return;

			// 				void self.backend.sendRaw(
			// 					{ type: "channel:update", topic, data: rawValue },
			// 					{
			// 						from: { wManagerId: self.wManagerId, winId: "system", parentId: null },
			// 						to: { type: "broadcast" },
			// 					},
			// 				);
			// 			});
			// 		}
			// 	},
			// } as any;

			this.channels.set(topic, entry!);

			if (!hasValue) {
				void self.backend.sendRaw(
					{ type: "channel:request", topic },
					{
						from: { wManagerId: self.wManagerId, winId: "system", parentId: null },
						to: { type: "broadcast" },
					},
				);
			}
		}

		return entry as unknown as { data: T };
	}

	// --------------------------------------------------
	// GETTERS
	// --------------------------------------------------

	get winCount(): number {
		return this.windows.filter(
			(win) => win.winId !== WINDOW_MANAGER_ROOT_ID,
		).length;
	}

	findAll(winId: WindowId): WindowInstance[] {
		return this.windows.filter((win) => win.winId === winId);
	}

	find(id: WindowId | null | undefined): WindowInstance | undefined {
		if (!id) return undefined;
		return this.windows.find((win) => win.winId === id);
	}

	findByTitle(title: string): WindowInstance | undefined {
		return this.windows.find((win) => win.title === title);
	}

	getChildren(renderTargetWinId: WindowId): WindowInstance[] {
		return this.windows.filter(
			(win) => win.renderTargetWinId === renderTargetWinId,
		);
	}

	getDescendants(renderTargetWinId: WindowId): WindowInstance[] {
		const result: WindowInstance[] = [];
		const visited = new Set<WindowId>();

		const visit = (id: WindowId) => {
			if (visited.has(id)) return;
			visited.add(id);

			for (const child of this.getChildren(id)) {
				result.push(child);
				visit(child.winId);
			}
		};

		visit(renderTargetWinId);
		return result;
	}

	getOrphanWorkspaceWindows(): WindowInstance[] {
		return this.windows.filter((win) => {
			if (
				win.winId === WINDOW_MANAGER_ROOT_ID ||
				win.isMinimized ||
				win.wManagerId !== this.wManagerId
			) {
				return false;
			}

			if (!win.renderTargetWinId || win.renderTargetWinId === WINDOW_MANAGER_ROOT_ID) {
				return false;
			}

			const parent = this.find(win.renderTargetWinId);
			return !parent || parent.wManagerId !== this.wManagerId;
		});
	}

	// --------------------------------------------------
	// OPEN
	// --------------------------------------------------
	// open<TProps extends Record<string, unknown> = Record<string, unknown>, TData = unknown>(
	open<TProps extends object = Record<string, unknown>, TData = unknown>(
		component: Component<any>,
		options: OpenWindowOptions<TProps, TData> = {},
	): WindowInstance<TProps, TData> {
		if (options.winId) {
			const existing = this.find(options.winId);
			if (existing) {
				return existing as WindowInstance<TProps, TData>;
			}
		}
		const renderTargetWinId = this.find(options.renderTargetWinId ?? WINDOW_MANAGER_ROOT_ID)?.winId ??
			WINDOW_MANAGER_ROOT_ID;
		const parentId = options.parentId !== undefined ? options.parentId : this.currentParentId;
		const tileOffset = options.tileOffset ?? 20;
		const siblingCount = this.getChildren(renderTargetWinId).length;
		const currentOffset = siblingCount * tileOffset;
		const compKey = options.componentKey ?? getComponentKey(component);
		if (!compKey) {
			throw new Error(
				`Komponenten "${
					component.name ?? "unknown"
				}" är inte registrerad. Ange componentKey eller registrera komponenten först.`,
			);
		}
		const rect = {
			left: options.left ?? currentOffset,
			top: options.top ?? currentOffset,
			width: options.width ?? 400,
			height: options.height ?? 300,
		};
		const initProps = (options.props ?? ({} as TProps)) as TProps & Record<string, unknown>;
		const initData = $state.raw(options.data ?? ({} as TData));
		const win = $state<WindowInstance<TProps, TData>>({
			wManagerId: this.wManagerId,
			winId: options.winId ?? crypto.randomUUID(),
			parentId,
			title: options.title ?? component.name ?? "Window",
			thumbnail: null,
			component,
			componentKey: compKey,
			props: initProps,
			data: initData,
			renderTargetWinId,
			boundingEl: options.boundingEl ?? null,
			rect,
			isMinimized: false,
			isMaximized: false,
			transparency: options.transparency ?? 1,
			isFocused: false,
			storedState: null,
			zIndex: ++this.zCounter,
			tileOffset,
			showButtons: options.showButtons ?? true,
			docking: options.docking ?? {},
			titlebar: options.titlebar,
		});
		this.windows.push(win as any);
		this.sync.startToMonitor(win, this);
		return win;
	}
	// --------------------------------------------------
	// DETACH & RESTORE
	// --------------------------------------------------
	async detachWindow(
		win: WindowInstance,
		target: Exclude<WindowViewPortType, "workspace">,
	): Promise<void> {
		const detachedManagerId = crypto.randomUUID();
		const subtree = [win, ...this.getDescendants(win.winId)].filter(
			(node) => node.wManagerId === this.wManagerId,
		);
		const descriptors = subtree.map(
			(node): ExternalWindowDescriptor => ({
				wManagerId: detachedManagerId,
				winId: node.winId,
				title: node.title,
				componentKey: node.componentKey,
				parentId: node.parentId,
				renderTargetWinId: node.winId === win.winId ? WINDOW_MANAGER_ROOT_ID : node.renderTargetWinId,
				props: $state.snapshot(node.props),
				data: node.data,
				rect: { ...node.rect },
			}),
		);
		await this.sync.open(
			{
				...descriptors[0],
				subtree: descriptors,
			},
			target,
		);
		for (const node of subtree) {
			node.wManagerId = detachedManagerId;
		}
	}
	async restoreSubtree(
		descriptors: ExternalWindowDescriptor[],
	): Promise<WindowInstance | undefined> {
		if (descriptors.length === 0) return undefined;
		const rootId = descriptors[0].winId;
		let rootWin: WindowInstance | undefined;
		for (const descriptor of descriptors) {
			const isRoot = descriptor.winId === rootId;
			const component = await getComponentByKey(descriptor.componentKey);
			this.open(component, {
				winId: descriptor.winId,
				title: descriptor.title,
				parentId: descriptor.parentId,
				renderTargetWinId: isRoot ? WINDOW_MANAGER_ROOT_ID : descriptor.renderTargetWinId,
				left: isRoot ? 0 : descriptor.rect.left,
				top: isRoot ? 0 : descriptor.rect.top,
				width: descriptor.rect.width,
				height: descriptor.rect.height,
				props: descriptor.props,
				data: descriptor.data,
			});
			const win = this.find(descriptor.winId);
			if (!win) continue;
			win.wManagerId = this.wManagerId;
			if (isRoot) {
				rootWin = win;
			}
		}
		if (rootWin) {
			this.focus(rootWin);
			rootWin.isMaximized = true;
		}
		return rootWin;
	}

	// --------------------------------------------------
	// DUPLICATE
	// --------------------------------------------------
	duplicateWindow(
		source: WindowInstance,
		offset = 24,
		renderTargetWinId?: WindowId,
	): WindowInstance | undefined {
		if (source.winId === WINDOW_MANAGER_ROOT_ID || !source.component) return undefined;
		const copy = this.open(source.component, {
			title: `${source.title} (copy)`,
			renderTargetWinId: renderTargetWinId ?? source.renderTargetWinId,
			parentId: source.parentId,
			componentKey: source.componentKey,
			props: structuredClone($state.snapshot(source.props)),
			data: source.data,
			left: source.rect.left + offset,
			top: source.rect.top + offset,
			width: source.rect.width,
			height: source.rect.height,
			transparency: source.transparency,
			showButtons: source.showButtons,
			titlebar: source.titlebar,
		});
		for (const child of this.getChildren(source.winId)) {
			this.duplicateWindow(child, 0, copy.winId);
		}
		return copy;
	}

	// --------------------------------------------------
	// PROPS (LOKALT UI-STATE)
	// --------------------------------------------------
	// updateProps<TProps extends Record<string, unknown>>(
	updateProps<TProps extends object>(
		props: Partial<TProps>,
		win?: WindowInstance,
	): void {
		const targets = win
			? [win]
			: this.windows.filter((current) => Object.keys(props).some((key) => key in current.props));
		for (const current of targets) {
			Object.assign(current.props, props);
		}
	}
	// --------------------------------------------------
	// GEOMETRY & WINDOW STATE
	// --------------------------------------------------
	private fitToParent(
		parent: WindowInstance,
		rect: Partial<WindowRect>,
	): WindowRect {
		const bounds = parent.boundingEl;
		const parentWidth = bounds?.clientWidth ?? parent.rect.width;
		const parentHeight = bounds?.clientHeight ?? parent.rect.height;
		const width = Math.min(rect.width ?? 400, parentWidth);
		const height = Math.min(rect.height ?? 300, parentHeight);
		const left = Math.max(0, Math.min(rect.left ?? 0, parentWidth - width));
		const top = Math.max(0, Math.min(rect.top ?? 0, parentHeight - height));
		return { left, top, width, height };
	}
	reparent(
		id: WindowId,
		newRenderTargetWinId: WindowId,
		screenRect: WindowRect,
	): boolean {
		const win = this.find(id);
		const parent = this.find(newRenderTargetWinId) ?? this.find(WINDOW_MANAGER_ROOT_ID);
		if (!win || !parent) return false;
		if (id === WINDOW_MANAGER_ROOT_ID) return false;
		if (
			id === newRenderTargetWinId ||
			this.getDescendants(id).some((child) => child.winId === newRenderTargetWinId)
		) {
			return false;
		}
		const bounds = parent.boundingEl;
		if (!bounds) return false;
		const parentRect = bounds.getBoundingClientRect();
		const localRect = {
			left: screenRect.left - parentRect.left + bounds.scrollLeft,
			top: screenRect.top - parentRect.top + bounds.scrollTop,
			width: screenRect.width,
			height: screenRect.height,
		};
		const rect = this.fitToParent(parent, localRect);
		win.renderTargetWinId = parent.winId;
		win.boundingEl = null;
		Object.assign(win.rect, rect, { isMaximized: false });
		win.docking = {};
		win.storedState = null;
		this.focus(win);
		return true;
	}
	updateState(
		id: WindowId,
		updates: Partial<WindowState>,
		options: { publish?: boolean } = {},
	): void {
		const win = this.find(id);
		if (!win) return;
		const { left, top, width, height, ...windowState } = updates;
		Object.assign(win.rect, {
			...(left !== undefined && { left }),
			...(top !== undefined && { top }),
			...(width !== undefined && { width }),
			...(height !== undefined && { height }),
		});
		Object.assign(win, windowState);
		if (win.winId !== WINDOW_MANAGER_ROOT_ID && options.publish !== false) {
			this.publishDetachedStateUpdate(win, updates);
		}
	}
	updateAll(updates: Partial<WindowState>): void {
		for (const win of this.windows) {
			if (win.winId === WINDOW_MANAGER_ROOT_ID) continue;
			const { left, top, width, height, ...windowState } = updates;
			Object.assign(win.rect, {
				...(left !== undefined && { left }),
				...(top !== undefined && { top }),
				...(width !== undefined && { width }),
				...(height !== undefined && { height }),
			});
			Object.assign(win, windowState);
			this.publishDetachedStateUpdate(win, updates);
		}
	}
	setRootBounds(width: number, height: number): void {
		const root = this.find(WINDOW_MANAGER_ROOT_ID);
		if (!root) return;
		Object.assign(root.rect, {
			left: 0,
			top: 0,
			width: Math.max(0, width),
			height: Math.max(0, height),
		});
	}
	focus(win: WindowInstance): void {
		if (win.winId === WINDOW_MANAGER_ROOT_ID) return;
		win.zIndex = ++this.zCounter;
		win.isFocused = true;
	}
	minimize(win: WindowInstance): void {
		if (!win || win.winId === WINDOW_MANAGER_ROOT_ID || win.isMinimized) return;
		win.storedState = rectOf(win);
		win.isMinimized = true;
		this.publishDetachedStateUpdate(win, { isMinimized: true });
	}
	restore(win: WindowInstance): void {
		if (!win || win.winId === WINDOW_MANAGER_ROOT_ID) return;
		if (win.storedState) {
			Object.assign(win.rect, win.storedState);
		}
		win.isMinimized = false;
		this.focus(win);
		this.publishDetachedStateUpdate(win, {
			...(win.storedState ?? {}),
			isMinimized: false,
			isFocused: true,
		});
	}
	private publishDetachedStateUpdate(
		win: WindowInstance,
		updates: Partial<WindowState>,
	): void {
		if (win.wManagerId !== this.wManagerId) return;
		void this.sendWindowStateUpdate(win.winId, updates).catch((error) => {
			console.error(
				`[WindowManager] State-synk misslyckades för ${win.winId}:`,
				error,
			);
		});
	}
	async sendWindowStateUpdate(
		winId: WindowId,
		updates: Partial<WindowState>,
	): Promise<void> {
		const win = this.find(winId);
		if (!win) {
			throw new Error(`Fönstret ${winId} hittades inte.`);
		}
		await this.sync.sendStateUpdate(
			winId,
			updates,
			win.wManagerId,
			win.parentId,
			this.wManagerId,
		);
	}
	resizeDockedWindow(
		win: WindowInstance,
		mode: ResizeMode,
		proposed: Partial<WindowRect>,
		options: { publish?: boolean } = {},
	): WindowRect | undefined {
		if (win.winId === WINDOW_MANAGER_ROOT_ID) return undefined;
		const old = rectOf(win);
		const next: WindowRect = { ...old, ...proposed };
		const siblings = this.getChildren(
			win.renderTargetWinId ?? WINDOW_MANAGER_ROOT_ID,
		);
		const neighbors = siblings.filter((other) => {
			if (other.winId === win.winId || other.isMinimized) return false;
			const b = other.rect;
			return (
				(mode.includes("left") &&
					Math.abs(b.left + b.width - old.left) <= EPSILON &&
					overlaps(old.top, old.top + old.height, b.top, b.top + b.height)) ||
				(mode.includes("right") &&
					Math.abs(b.left - (old.left + old.width)) <= EPSILON &&
					overlaps(old.top, old.top + old.height, b.top, b.top + b.height)) ||
				(mode.includes("top") &&
					Math.abs(b.top + b.height - old.top) <= EPSILON &&
					overlaps(old.left, old.left + old.width, b.left, b.left + b.width)) ||
				(mode.includes("bottom") &&
					Math.abs(b.top - (old.top + old.height)) <= EPSILON &&
					overlaps(old.left, old.left + old.width, b.left, b.left + b.width))
			);
		});
		if (mode.includes("left") || mode.includes("right")) {
			for (const other of neighbors) {
				const b = other.rect;
				if (
					mode.includes("left") &&
					Math.abs(b.left + b.width - old.left) <= EPSILON
				) {
					const delta = next.left - old.left;
					const allowed = Math.max(delta, MIN_WIDTH - b.width);
					next.left = old.left + allowed;
					next.width = old.width - allowed;
					other.rect.width = b.width + allowed;
				} else if (
					mode.includes("right") &&
					Math.abs(b.left - (old.left + old.width)) <= EPSILON
				) {
					const delta = next.left + next.width - (old.left + old.width);
					const allowed = Math.min(delta, b.width - MIN_WIDTH);
					next.width = old.width + allowed;
					other.rect.left = b.left + allowed;
					other.rect.width = b.width - allowed;
				}
			}
		}
		if (mode.includes("top") || mode.includes("bottom")) {
			for (const other of neighbors) {
				const b = other.rect;
				if (
					mode.includes("top") &&
					Math.abs(b.top + b.height - old.top) <= EPSILON
				) {
					const delta = next.top - old.top;
					const allowed = Math.max(delta, MIN_HEIGHT - b.height);
					next.top = old.top + allowed;
					next.height = old.height - allowed;
					other.rect.height = b.height + allowed;
				} else if (
					mode.includes("bottom") &&
					Math.abs(b.top - (old.top + old.height)) <= EPSILON
				) {
					const delta = next.top + next.height - (old.top + old.height);
					const allowed = Math.min(delta, b.height - MIN_HEIGHT);
					next.height = old.height + allowed;
					other.rect.top = b.top + allowed;
					other.rect.height = b.height - allowed;
				}
			}
		}
		Object.assign(win.rect, next);
		if (options.publish !== false) {
			this.publishDetachedStateUpdate(win, next);
		}
		return next;
	}
	toggleMaximize(win: WindowInstance, bounds: HTMLElement): void {
		if (!win || win.winId === WINDOW_MANAGER_ROOT_ID) return;
		if (win.isMaximized) {
			if (win.storedState) {
				Object.assign(win.rect, win.storedState);
			}
			win.isMaximized = false;
			this.focus(win);
			this.publishDetachedStateUpdate(win, {
				...rectOf(win),
				isMaximized: false,
			});
			return;
		}
		win.storedState = rectOf(win);
		let maxLeft = 0;
		let maxTop = 0;
		let maxRight = bounds.clientWidth;
		let maxBottom = bounds.clientHeight;
		const a = win.rect;
		const siblings = this.getChildren(
			win.renderTargetWinId ?? WINDOW_MANAGER_ROOT_ID,
		);
		for (const other of siblings) {
			if (other.winId === win.winId || other.isMinimized) continue;
			const b = other.rect;
			const overlapsY = a.top < b.top + b.height - MAXIMIZE_EPSILON &&
				a.top + a.height > b.top + MAXIMIZE_EPSILON;
			const overlapsX = a.left < b.left + b.width - MAXIMIZE_EPSILON &&
				a.left + a.width > b.left + MAXIMIZE_EPSILON;
			if (overlapsY && Math.abs(a.left - (b.left + b.width)) <= MAXIMIZE_EPSILON) {
				maxLeft = Math.max(maxLeft, b.left + b.width);
			}
			if (overlapsY && Math.abs(a.left + a.width - b.left) <= MAXIMIZE_EPSILON) {
				maxRight = Math.min(maxRight, b.left);
			}
			if (overlapsX && Math.abs(a.top - (b.top + b.height)) <= MAXIMIZE_EPSILON) {
				maxTop = Math.max(maxTop, b.top + b.height);
			}
			if (overlapsX && Math.abs(a.top + a.height - b.top) <= MAXIMIZE_EPSILON) {
				maxBottom = Math.min(maxBottom, b.top);
			}
		}
		Object.assign(win.rect, {
			left: maxLeft,
			top: maxTop,
			width: Math.max(0, maxRight - maxLeft),
			height: Math.max(0, maxBottom - maxTop),
		});
		win.isMaximized = true;
		this.focus(win);
		this.publishDetachedStateUpdate(win, {
			...rectOf(win),
			isMaximized: true,
		});
	}
	// --------------------------------------------------
	// CLOSE
	// --------------------------------------------------
	async closeDetached(id: WindowId): Promise<void> {
		const win = this.find(id);
		if (!win || win.wManagerId === this.wManagerId) return;
		this.closeWin(win);
	}
	closeWin(win: WindowInstance): void {
		if (!win || win.winId === WINDOW_MANAGER_ROOT_ID) return;
		const ids = new Set([
			win.winId,
			...this.getDescendants(win.winId).map((child) => child.winId),
		]);
		for (const id of ids) {
			const child = this.find(id);
			this.sync.stop(id);
			if (child) {
				void this.backend
					.close(id, child.wManagerId, child.parentId, this.wManagerId)
					.catch((error) => {
						console.error(`[WindowManager] Kunde inte stänga fönster ${id}:`, error);
					});
			}
		}
		this.windows = this.windows.filter((item) => !ids.has(item.winId));
	}
	// --------------------------------------------------
	// DOM / THUMBNAIL
	// --------------------------------------------------
	setBoundingEl(id: WindowId, el: HTMLElement | null): void {
		const win = this.find(id);
		if (win && win.boundingEl !== el) {
			win.boundingEl = el;
		}
	}
	setThumbnail(win: WindowInstance, thumbnail: string | null): void {
		win.thumbnail = thumbnail;
	}
}
// --------------------------------------------------
// CONTEXT
// --------------------------------------------------
const WINDOW_MANAGER_KEY = Symbol.for("svelte_winManager_context");
const PARENT_ID_KEY = Symbol.for("svelte_winManager_parent_id");
export interface WindowManagerOptions {
	config?: Partial<AppConfig>;
	modules?: Record<string, unknown>;
	backend?: WindowBackend;
}
export function initializeWindowManager(
	options?: WindowManagerOptions,
): WindowManager {
	if (hasContext(WINDOW_MANAGER_KEY)) {
		return getContext<WindowManager>(WINDOW_MANAGER_KEY);
	}
	const wManager = new WindowManager({
		backend: options?.backend,
		config: options?.config,
	});
	if (options?.modules) {
		registerComponents(options.modules);
	}
	setContext(WINDOW_MANAGER_KEY, wManager);
	return wManager;
}
export function getWindowManager(
	{ parentId }: { parentId?: WindowId } = {},
): WindowManager {
	if (!hasContext(WINDOW_MANAGER_KEY)) {
		throw new Error(
			"WindowManager context saknas. Se till att initializeWindowManager() körs i en föräldrakomponent.",
		);
	}
	const manager = getContext<WindowManager>(WINDOW_MANAGER_KEY);
	if (parentId) {
		setContext(PARENT_ID_KEY, parentId);
	}
	let resolvedParentId: WindowId = WINDOW_MANAGER_ROOT_ID;
	if (parentId) {
		resolvedParentId = parentId;
	} else if (hasContext(PARENT_ID_KEY)) {
		resolvedParentId = getContext<WindowId>(PARENT_ID_KEY);
	}
	const currentParentId = resolvedParentId === WINDOW_MANAGER_ROOT_ID ? null : resolvedParentId;
	return new Proxy(manager, {
		get(target, property) {
			if (property === "currentParentId") {
				return currentParentId;
			}
			if (property === "open") {
				return (
					component: Component,
					options: OpenWindowOptions = {},
				) =>
					target.open(component, {
						...options,
						parentId: options.parentId !== undefined ? options.parentId : currentParentId,
					});
			}
			const value = Reflect.get(target, property, target);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}
