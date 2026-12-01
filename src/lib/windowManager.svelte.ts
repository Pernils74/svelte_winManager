import {
	getAllRegisteredKeys,
	getComponentByKey,
	getComponentKey,
	registerComponents,
} from "./windowComponentRegistry.ts";
import { WindowSync } from "./windowSync.svelte.ts";

import { createWindowBackend, type ExternalWindowDescriptor, type WindowBackend } from "./windowBackend.svelte.ts";

export const WINDOW_MANAGER_ROOT_ID = "wm_root";
export const EPSILON = 3;
export const MIN_WIDTH = 160;
export const MIN_HEIGHT = 100;

const MAXIMIZE_EPSILON = 5;

// Överst i din windowManager.svelte.ts tillsammans med WINDOW_MANAGER_ROOT_ID etc.
export interface AppConfig {
	theme: "light" | "dark";
	locale: string;
	modules: string[]; // Exempel på dina moduler som kommer in
	[key: string]: unknown;
}

const DEFAULT_CONFIG: AppConfig = {
	theme: "light",
	locale: "sv-SE",
	modules: [],
	onlySingleton: false,
};

export type WindowId = string;

export type DockSide =
	| "left"
	| "right"
	| "top"
	| "bottom";

export type ResizeMode =
	| "left"
	| "right"
	| "top"
	| "bottom"
	| "top-left"
	| "top-right"
	| "bottom-left"
	| "bottom-right";

// export type RenderStrategy =
// 	| "immediate"
// 	| "latest-wins"
// 	| "throttled"
// 	| "manual";

export type WindowTiltlebarComponent = Component<WindowComponentProps<any>>;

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

// export interface WindowMetrics {
// 	renderMs: number;
// 	renderBusy: boolean;
// 	isBusy?: boolean;
// 	renderStrategy: RenderStrategy;
// 	renderCount?: number;
// 	droppedUpdates?: number;
// }

export interface WindowState extends WindowRect {
	isMinimized: boolean;
	isMaximized: boolean;
	transparency: number;
	isFocused: boolean;
}

export interface WindowComponentProps<TProps extends Record<string, unknown> = Record<string, unknown>> {
	win: WindowInstance<TProps>;
	winId: WindowId;
	parentId: WindowId;
	renderTargetWinId: WindowId | null;
}

import { type WindowViewPortType } from "./windowBackend.svelte.ts";

export interface WindowInstance<
	TProps extends Record<string, unknown> = Record<string, unknown>,
	TData = unknown,
> {
	wManagerId: string;
	winId: WindowId;
	/**
	 * WinId för fönstret som skapade denna instans.
	 * Förblir oförändrad även om fönstret detachas.
	 */
	parentId: WindowId | null;

	/**
	 * WinId för fönstret där denna instans renderas.
	 * Kan ändras vid reparenting eller detach.
	 */
	renderTargetWinId: WindowId | null;

	title: string;
	thumbnail: string | null;

	component: Component<any> | null;
	componentKey: string;

	/**
	 * All application-specific data belongs here.
	 * This object is reactive and synchronized between runtimes.
	 */
	props: TProps & Record<string, unknown>; // reactive + sync
	data: TData; // raw / one-way

	boundingEl: HTMLElement | null;
	rect: WindowRect;
	// isDetached?: boolean;
	// renderStrategy?: RenderStrategy;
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
	titlebar?: WindowTiltlebarComponent;

	// metrics: WindowMetrics;
}

export type OpenWindowOptions<
	TProps extends Record<string, unknown> = Record<string, unknown>,
	TData extends Record<string, unknown> = Record<string, unknown>,
> =
	& Partial<
		Pick<
			WindowInstance<TProps>,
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

// export interface OpenWindowOptions<
// 	TProps extends Record<string, unknown> = Record<string, unknown>,
// > {
// 	winId?: WindowId;
// 	title?: string;
// 	parentId?: WindowId | null;
// 	renderTargetWinId?: WindowId | null;

// 	boundingEl?: HTMLElement | null;
// 	tileOffset?: number;

// 	props?: TProps;

// 	left?: number;
// 	top?: number;
// 	width?: number;
// 	height?: number;

// 	transparency?: number;
// 	showButtons?: boolean;
// 	docking?: WindowDocking;
// 	titlebar?: WindowTiltlebarComponent;
// 	componentKey?: string;
// }

function rectOf(win: WindowInstance): WindowRect {
	const { left, top, width, height } = win.rect;

	return {
		left,
		top,
		width,
		height,
	};
}

function overlaps(
	startA: number,
	endA: number,
	startB: number,
	endB: number,
): boolean {
	return startA < endB - EPSILON &&
		endA > startB + EPSILON;
}

function isWindowInstance(
	value: WindowInstance | Component<any>,
): value is WindowInstance {
	return typeof value === "object" &&
		value !== null &&
		"winId" in value &&
		"wManagerId" in value;
}

function isPlainObject(
	value: unknown,
): value is Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		return false;
	}

	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
}

function reconcileObject(
	target: Record<string, unknown>,
	source: Record<string, unknown>,
): void {
	for (const key of Object.keys(target)) {
		if (!Object.prototype.hasOwnProperty.call(source, key)) {
			delete target[key];
		}
	}

	for (const [key, value] of Object.entries(source)) {
		const current = target[key];
		if (isPlainObject(current) && isPlainObject(value)) {
			reconcileObject(current, value);
		} else {
			target[key] = value;
		}
	}
}

export class WindowManager {
	windows = $state<WindowInstance[]>([]);
	readonly wManagerId = crypto.randomUUID();
	public readonly config: AppConfig;
	public currentParentId: WindowId | null = null;

	private zCounter = 1;
	public readonly backend: WindowBackend;
	public readonly sync: WindowSync;
	// private registry: WindowRegistry;

	constructor(options: WindowManagerOptions = {}) {
		// startar backend och lyssning på broadcastchannel
		this.config = {
			...DEFAULT_CONFIG,
			...options.config,
		};

		this.backend = options.backend ?? createWindowBackend();
		this.sync = new WindowSync(this.backend, this.wManagerId);
		// this.register=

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
			// metrics: {
			// 	renderMs: 0,
			// 	renderStrategy: "immediate",
			// 	renderBusy: false,
			// },
		});
	}

	// --------------------------------------------------
	// GETTERS
	// --------------------------------------------------

	get winCount(): number {
		return this.windows.filter(
			(win) => win.winId !== WINDOW_MANAGER_ROOT_ID,
		).length;
	}

	debugBroadcast(winId: string, props: Record<string, unknown>): void {
		const win = this.find(winId);
		if (!win) {
			throw new Error(`Fönstret ${winId} hittades inte.`);
		}

		void this.sync.send(
			winId,
			props,
			win.wManagerId,
			win.parentId,
			win.renderTargetWinId ?? WINDOW_MANAGER_ROOT_ID,
			win.componentKey,
			this.wManagerId,
		);
	}

	findAll(winId: WindowId): WindowInstance[] {
		return this.windows.filter((win) => win.winId === winId);
	}

	find(id: WindowId | null | undefined): WindowInstance | undefined {
		if (!id) return undefined;

		return this.windows.find(
			(win) => win.winId === id,
		);
	}

	findByTitle(title: string): WindowInstance | undefined {
		return this.windows.find(
			(win) => win.title === title,
		);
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
			if (win.winId === WINDOW_MANAGER_ROOT_ID || win.isMinimized || win.wManagerId !== this.wManagerId) {
				return false;
			}

			if (!win.renderTargetWinId || win.renderTargetWinId === WINDOW_MANAGER_ROOT_ID) {
				return false;
			}

			const parent = this.find(win.renderTargetWinId);

			return (
				!parent ||
				parent.wManagerId !== this.wManagerId
			);
		});
	}

	// --------------------------------------------------
	// OPEN
	// --------------------------------------------------

	open<TProps extends Record<string, unknown> = Record<string, unknown>>(
		component: Component<any>,
		options: OpenWindowOptions<TProps> = {},
	): WindowInstance<TProps> {
		if (options.winId) {
			const existing = this.find(options.winId);

			if (existing) {
				return existing as WindowInstance<TProps>;
			}
		}
		// const parent = this.find(options.renderTargetWinId ?? WINDOW_MANAGER_ROOT_ID) ??
		// 	this.find(WINDOW_MANAGER_ROOT_ID)!;

		const renderTargetWinId = this.find(
			options.renderTargetWinId ?? WINDOW_MANAGER_ROOT_ID,
		)?.winId ?? WINDOW_MANAGER_ROOT_ID;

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
		// const rect = this.fitToParent(parent, {
		// 	left: options.left ?? currentOffset,
		// 	top: options.top ?? currentOffset,
		// 	width: options.width ?? 400,
		// 	height: options.height ?? 300,
		// });
		const rect = {
			left: options.left ?? currentOffset,
			top: options.top ?? currentOffset,
			width: options.width ?? 400,
			height: options.height ?? 300,
		};

		const initProps = (options.props ?? ({} as TProps)) as TProps & Record<string, unknown>;
		const initData = $state.raw(options.data ?? ({} as TData));

		// console.log("open props", initProps);
		// console.log("onSetBatch", typeof initProps.onSetBatch);

		const win = $state<WindowInstance<TProps>>({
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
			rect: rect,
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
			// metrics: {
			// 	renderMs: 0,
			// 	renderStrategy: "immediate",
			// 	renderBusy: false,
			// },
		});
		this.windows.push(win as any);
		this.sync.startToMonitor(win, this);
		return win;
	}

	// --------------------------------------------------
	// DETACH
	// --------------------------------------------------

	async detachWindow(
		win: WindowInstance,
		target: Exclude<WindowViewPortType, "workspace">,
	): Promise<void> {
		const detachedManagerId = crypto.randomUUID();

		// 1. De fönster som fysiskt renderas inuti detta fönster (följer med till nya fliken)
		const visualSubtree = [
			win,
			...this.getDescendants(win.winId),
		];
		const visualIds = new Set(visualSubtree.map((n) => n.winId));

		// 2. Logiska barn (parentId) som renderas utanför (t.ex. på skrivbordet) -> ska bli ghosts i nya fliken!
		const logicalGhosts = this.windows.filter(
			(n) =>
				n.winId !== WINDOW_MANAGER_ROOT_ID &&
				!visualIds.has(n.winId) &&
				n.parentId !== null &&
				visualIds.has(n.parentId),
		);

		const allNodes = [...visualSubtree, ...logicalGhosts];

		const descriptors = allNodes.map(
			(node): ExternalWindowDescriptor => {
				const movesWithSubtree = visualIds.has(node.winId) && node.wManagerId === this.wManagerId;

				return {
					// Bara de som faktiskt flyttar med får det nya detachedManagerId!
					// Ghosts behåller huvudflikens (eller sin egen) wManagerId.
					wManagerId: movesWithSubtree ? detachedManagerId : node.wManagerId,

					winId: node.winId,
					title: node.title,
					componentKey: node.componentKey,
					parentId: node.parentId,
					renderTargetWinId: node.winId === win.winId ? WINDOW_MANAGER_ROOT_ID : node.renderTargetWinId,
					props: this.sync.getTransportProps(node),
					data: node.data,
					rect: { ...node.rect },
				};
			},
		);

		await this.sync.open(
			{
				...descriptors[0],
				subtree: descriptors,
			},
			target,
		);

		// Markera ENBART det visuella subträdet som ghosts i nuvarande runtime
		for (const node of visualSubtree) {
			if (node.wManagerId === this.wManagerId) {
				node.wManagerId = detachedManagerId;
			}
		}
	}

	async detachWindow_old(
		win: WindowInstance,
		target: Exclude<WindowViewPortType, "workspace">,
	): Promise<void> {
		const detachedManagerId = crypto.randomUUID();
		const subtree = [
			win,
			...this.getDescendants(win.winId),
		];

		// const subtree = [
		// 	win,
		// 	...this.getDescendants(win.winId).filter(
		// 		(node) => node.wManagerId === this.wManagerId,
		// 	),
		// ];

		const descriptors = subtree.map(
			(node): ExternalWindowDescriptor => ({
				// Behåll ghostens gamla wManagerId om den redan var detachad!
				wManagerId: node.wManagerId === this.wManagerId ? detachedManagerId : node.wManagerId,

				winId: node.winId,
				title: node.title,
				componentKey: node.componentKey,

				// gör detached-noden till ny root
				// parentId: node.winId === win.winId ? null : node.parentId,
				parentId: node.parentId,

				renderTargetWinId: node.winId === win.winId ? WINDOW_MANAGER_ROOT_ID : node.renderTargetWinId,

				// renderTargetWinId: node.renderTargetWinId,

				// props: $state.snapshot(node.props),
				props: this.sync.getTransportProps(node),
				data: node.data,
				rect: { ...node.rect },
				// left: node.rect.left,
				// top: node.rect.top,
				// width: node.rect.width,
				// height: node.rect.height,
			}),
		);

		await this.sync.open(
			{
				...descriptors[0],
				subtree: descriptors,
			},
			target,
		);

		// Ändrar till win blir "ghost" så de inte renderas i nuvarande runtime
		// disblar det för tillfället
		// for (const node of subtree) {
		// 	node.wManagerId = detachedManagerId;
		// }

		for (const node of subtree) {
			if (node.wManagerId === this.wManagerId) {
				node.wManagerId = detachedManagerId;
			}
		}
	}

	async restoreSubtree(
		descriptors: ExternalWindowDescriptor[],
	): Promise<WindowInstance | undefined> {
		if (descriptors.length === 0) return undefined;

		const rootId = descriptors[0].winId;
		const rootSourceManagerId = descriptors[0].wManagerId; // <-- Spara rotens managerId
		let rootWin: WindowInstance | undefined;

		for (const descriptor of descriptors) {
			const isRoot = descriptor.winId === rootId;
			const isLocalToSubtree = descriptor.wManagerId === rootSourceManagerId;

			const component = await getComponentByKey(descriptor.componentKey);

			this.open(component, {
				winId: descriptor.winId,
				title: descriptor.title,
				// parentId: isRoot ? null : descriptor.parentId,
				parentId: descriptor.parentId,
				renderTargetWinId: isRoot ? WINDOW_MANAGER_ROOT_ID : descriptor.renderTargetWinId,
				left: isRoot ? 0 : descriptor.rect.left,
				top: isRoot ? 0 : descriptor.rect.top,
				width: descriptor.rect.width,
				height: descriptor.rect.height,
				props: descriptor.props,
				data: descriptor.data as Record<string, unknown> | undefined,
			});

			const win = this.find(descriptor.winId);
			if (!win) continue;

			// Sätt bara this.wManagerId på de fönster som faktiskt hör hemma i denna flik!
			// Ghosts behåller sitt eget wManagerId så de varken renderas eller stoppar broadcast.
			win.wManagerId = isLocalToSubtree ? this.wManagerId : descriptor.wManagerId;

			if (isRoot) {
				rootWin = win;
			}
		}

		if (rootWin) {
			this.focus(rootWin);

			// Om du har rotens bounds-element tillgängligt i managern:
			// const rootBounds = this.getBoundingEl(WINDOW_MANAGER_ROOT_ID);
			// if (rootBounds) {
			// 	this.toggleMaximize(rootWin, rootBounds);
			// } else {
			// 	rootWin.isMaximized = true;
			// }
			rootWin.isMaximized = true;
		}

		return rootWin;
	}

	// I WindowManager (windowManager.svelte.ts)
	// Överst i windowManager.svelte.ts
	// import { getComponentByKey, getComponentKey, registerComponents } from "./windowComponentRegistry.ts";

	// --------------------------------------------------
	// DUPLICATE
	// --------------------------------------------------

	duplicateWindow(source: WindowInstance, offset = 24, renderTargetWinId?: WindowId): WindowInstance | undefined {
		if (source.winId === WINDOW_MANAGER_ROOT_ID || !source.component) return undefined;

		const copy = this.open(source.component, {
			title: `${source.title} (copy)`,
			renderTargetWinId: renderTargetWinId ?? source.renderTargetWinId,
			parentId: source.parentId,
			componentKey: source.componentKey,
			// props: structuredClone($state.snapshot(source.props)),
			props: {
				...structuredClone(this.sync.getTransportProps(source)),
				// Behåll eventuella lokala funktioner vid duplicering i samma runtime:
				...Object.fromEntries(
					Object.entries(source.props).filter(([, v]) => typeof v === "function"),
				),
			},

			// rect: source.rect,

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
	// GEOMETRY
	// --------------------------------------------------

	private fitToParent(
		parent: WindowInstance,
		rect: Partial<WindowRect>,
	): WindowRect {
		const bounds = parent.boundingEl;
		const parentWidth = bounds?.clientWidth ?? parent.rect.width;
		const parentHeight = bounds?.clientHeight ?? parent.rect.height;
		const width = Math.min(
			rect.width ?? 400,
			parentWidth,
		);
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

		const parent = this.find(newRenderTargetWinId) ??
			this.find(WINDOW_MANAGER_ROOT_ID);

		if (!win || !parent) return false;
		if (id === WINDOW_MANAGER_ROOT_ID) return false;

		if (
			id === newRenderTargetWinId ||
			this.getDescendants(id).some(
				(child) => child.winId === newRenderTargetWinId,
			)
		) {
			return false;
		}

		const bounds = parent.boundingEl;
		if (!bounds) return false;
		const parentRect = bounds.getBoundingClientRect();
		const localRect = {
			left: screenRect.left -
				parentRect.left +
				bounds.scrollLeft,

			top: screenRect.top -
				parentRect.top +
				bounds.scrollTop,

			width: screenRect.width,
			height: screenRect.height,
		};

		const rect = this.fitToParent(parent, localRect);
		win.renderTargetWinId = parent.winId;
		win.boundingEl = null;

		Object.assign(win.rect, rect, {
			isMaximized: false,
		});

		win.docking = {};
		win.storedState = null;

		this.focus(win);
		// console.log(
		// 	"[after]",
		// 	win.title,
		// 	"parent=",
		// 	win.renderTargetWinId,
		// );
		// console.log(
		// 	this.getChildren(parent.winId).map((w) => w.title),
		// );
		return true;
	}

	private isSameSyncTarget(a: WindowInstance, b: WindowInstance): boolean {
		if (a.winId === b.winId) return false;

		// 1. Samma syskongrupp (t.ex. två instanser av samma komponent under samma parent)
		const sameSiblingGroup = a.parentId !== null &&
			a.parentId === b.parentId &&
			a.componentKey === b.componentKey;

		// 2. Direkt förälder/barn-koppling (t.ex. DataCreator -> WinGraph_B)
		const isParentChild = a.parentId === b.winId ||
			b.parentId === a.winId;

		return sameSiblingGroup || isParentChild;
	}

	shouldBroadcast(win: WindowInstance): boolean {
		if (!this.backend.hasRemoteRuntimes) return false;

		// Om fönstret självt är ett ghost eller har ett ghost som partner -> sänd alltid!
		const isOrHasGhost = win.wManagerId !== this.wManagerId || this.windows.some(
			(w) =>
				w.winId !== WINDOW_MANAGER_ROOT_ID &&
				w.wManagerId !== this.wManagerId &&
				this.isSameSyncTarget(win, w),
		);
		if (isOrHasGhost) return true;

		const hasLocalPartner = this.windows.some(
			(w) =>
				w.winId !== WINDOW_MANAGER_ROOT_ID &&
				w.wManagerId === this.wManagerId &&
				this.isSameSyncTarget(win, w),
		);

		return !hasLocalPartner;
	}

	shouldBroadcast_old(win: WindowInstance): boolean {
		// 1. Finns det ett ghost i min windowManager? -> Broadcast!
		const hasGhost = this.windows.some(
			(w) =>
				w.winId !== WINDOW_MANAGER_ROOT_ID &&
				w.wManagerId !== this.wManagerId &&
				this.isSameSyncTarget(win, w),
		);
		if (hasGhost) return true;

		// 2. Finns det någon lokal partner i samma wManagerId?
		const hasLocalPartner = this.windows.some(
			(w) =>
				w.winId !== WINDOW_MANAGER_ROOT_ID &&
				w.wManagerId === this.wManagerId &&
				this.isSameSyncTarget(win, w),
		);

		// Om en lokal partner finns -> stanna lokalt (ingen broadcast)
		if (hasLocalPartner) return false;

		// 3. Ingen lokal partner finns: sänd bara om detta fönster faktiskt är
		// en detachad/extern instans (så att ensamma fönster i huvudappen inte sänder i onödan)
		const parentIsMissingLocally = win.parentId !== null &&
			win.parentId !== WINDOW_MANAGER_ROOT_ID &&
			!this.find(win.parentId);

		return parentIsMissingLocally;
		// return Boolean(win.isDetached || parentIsMissingLocally);
	}

	async updateData<TData>(
		win: WindowInstance<any, TData>,
		data: TData,
	): Promise<void> {
		win.data = data;
		// Uppdatera eventuella lokala mottagare i samma wManagerId direkt i minnet
		for (const target of this.windows) {
			if (
				target.wManagerId === this.wManagerId &&
				this.isSameSyncTarget(win, target)
			) {
				target.data = data;
			}
		}

		// Skicka bara ut på BroadcastChannel om det behövs
		if (!this.shouldBroadcast(win)) return;

		await this.sync.sendData(
			win.winId,
			data,
			win.wManagerId,
			win.parentId,
			win.renderTargetWinId ?? WINDOW_MANAGER_ROOT_ID,
			win.componentKey,
			this.wManagerId,
		);
	}

	//                   WindowInstance
	//                        │
	//           ┌────────────┴────────────┐
	//           │                         │
	//        props                       data
	//           │                         │
	//       $state()                  $state.raw()
	//           │                         │
	//        reactive                  explicit
	//           │                         │
	//       $effect()                 sendData()
	//           │                         │
	//    prepareForTransport             │
	//    snapshot                        │
	//    deepEqual                       │
	//    RPC                             │
	//           │                         │
	//      sync:props                 sync:data
	//           │                         │
	//           └────────────┬────────────┘
	//                        │
	//                     backend

	// --------------------------------------------------
	// PROPS
	// --------------------------------------------------

	/**
	 * Updates props on a specific window.
	 *
	 * If no window is supplied, updates windows
	 * that already contain at least one matching key.
	 *
	 * Props are the only application data channel.
	 */
	updateProps<TProps extends Record<string, unknown>>(
		props: Partial<TProps>,
		win?: WindowInstance<TProps>,
		options: {
			publish?: boolean;
			preserveReferences?: boolean;
			onlyWindow?: boolean;
		} = {},
	): void {
		// console.log("updateprops");
		const targets = win
			? options.onlyWindow ? [win] : this.windows.filter((current) =>
				current.parentId === win.parentId &&
				current.componentKey === win.componentKey
			)
			: this.windows.filter((current) =>
				Object.keys(props).some(
					(key) => key in current.props,
				)
			);

		for (const current of targets) {
			this.sync.suppressBroadcast(current.winId);
			if (options.preserveReferences) {
				reconcileObject(
					current.props,
					props as Record<string, unknown>,
				);
			} else {
				Object.assign(current.props, props);
			}
		}

		if (options.publish === false) return;

		// for (const current of targets) {
		// 	// this.sync.markPropsPublished(current);
		// 	this.sync.suppressBroadcast(current.winId);
		// }

		const publishedGroups = new Set<string>();
		for (const current of targets) {
			const groupKey = JSON.stringify([
				current.parentId,
				current.componentKey,
			]);
			if (publishedGroups.has(groupKey)) continue;
			publishedGroups.add(groupKey);
			this.publishProps(current);
		}
	}

	private publishProps(win: WindowInstance): void {
		console.log("publish props ", this.shouldBroadcast(win));

		if (!this.shouldBroadcast(win)) return;
		// ... resten av din befintliga kod
		// this.sync.getTransportProps(win);

		void this.sync.send(
			win.winId,
			win.props,
			win.wManagerId,
			win.parentId,
			win.renderTargetWinId ?? WINDOW_MANAGER_ROOT_ID,
			win.componentKey,
			this.wManagerId,
		).catch((error) => {
			console.error(
				`[WindowManager] Props-synk misslyckades för ${win.winId}:`,
				error,
			);
		});
	}

	// --------------------------------------------------
	// STATE
	// --------------------------------------------------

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

	// updateMetrics(
	// 	win: WindowInstance,
	// 	updates: Partial<WindowMetrics>,
	// ): void {
	// 	if (win.winId === WINDOW_MANAGER_ROOT_ID) return;
	// 	Object.assign(win.metrics, updates);
	// }

	updateAll(updates: Partial<WindowState>): void {
		for (const win of this.windows) {
			if (win.winId === WINDOW_MANAGER_ROOT_ID) continue;

			const {
				left,
				top,
				width,
				height,
				...windowState
			} = updates;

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

	// --------------------------------------------------
	// FOCUS
	// --------------------------------------------------

	focus(win: WindowInstance): void {
		if (win.winId === WINDOW_MANAGER_ROOT_ID) return;
		win.zIndex = ++this.zCounter;
		win.isFocused = true;
	}

	// --------------------------------------------------
	// MINIMIZE / RESTORE
	// --------------------------------------------------

	minimize(win: WindowInstance): void {
		if (!win || win.winId === WINDOW_MANAGER_ROOT_ID || win.isMinimized) return;

		win.storedState = rectOf(win);
		win.isMinimized = true;

		this.publishDetachedStateUpdate(win, {
			isMinimized: true,
		});
	}

	restore(win: WindowInstance): void {
		if (!win || win.winId === WINDOW_MANAGER_ROOT_ID) return;

		if (win.storedState) {
			Object.assign(win.rect, win.storedState);
		}

		win.isMinimized = false;
		win.isFocused = true;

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
		if (win.wManagerId != this.wManagerId) return;

		void this.sendWindowStateUpdate(
			win.winId,
			updates,
		).catch((error) => {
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

	// --------------------------------------------------
	// RESIZE DOCKED
	// --------------------------------------------------

	resizeDockedWindow(
		win: WindowInstance,
		mode: ResizeMode,
		proposed: Partial<WindowRect>,
		options: { publish?: boolean } = {},
	): WindowRect | undefined {
		if (win.winId === WINDOW_MANAGER_ROOT_ID) return undefined;
		const old = rectOf(win);
		const next: WindowRect = {
			...old,
			...proposed,
		};
		const siblings = this.getChildren(
			win.renderTargetWinId ?? WINDOW_MANAGER_ROOT_ID,
		);
		const neighbors = siblings.filter((other) => {
			if (
				other.winId === win.winId ||
				other.isMinimized
			) {
				return false;
			}

			const b = other.rect;

			return (
				(mode.includes("left") &&
					Math.abs(b.left + b.width - old.left) <= EPSILON &&
					overlaps(
						old.top,
						old.top + old.height,
						b.top,
						b.top + b.height,
					)) ||
				(mode.includes("right") &&
					Math.abs(b.left - (old.left + old.width)) <= EPSILON &&
					overlaps(
						old.top,
						old.top + old.height,
						b.top,
						b.top + b.height,
					)) ||
				(mode.includes("top") &&
					Math.abs(b.top + b.height - old.top) <= EPSILON &&
					overlaps(
						old.left,
						old.left + old.width,
						b.left,
						b.left + b.width,
					)) ||
				(mode.includes("bottom") &&
					Math.abs(b.top - (old.top + old.height)) <= EPSILON &&
					overlaps(
						old.left,
						old.left + old.width,
						b.left,
						b.left + b.width,
					))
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
					const allowed = Math.max(
						delta,
						MIN_HEIGHT - b.height,
					);
					next.top = old.top + allowed;
					next.height = old.height - allowed;

					other.rect.height = b.height + allowed;
				} else if (mode.includes("bottom") && Math.abs(b.top - (old.top + old.height)) <= EPSILON) {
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

	// --------------------------------------------------
	// MAXIMIZE
	// --------------------------------------------------
	toggleMaximize(
		win: WindowInstance,
		bounds: HTMLElement,
	): void {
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
			if (
				other.winId === win.winId ||
				other.isMinimized
			) {
				continue;
			}

			const b = other.rect;

			const overlapsY = a.top < b.top + b.height - MAXIMIZE_EPSILON &&
				a.top + a.height > b.top + MAXIMIZE_EPSILON;

			const overlapsX = a.left < b.left + b.width - MAXIMIZE_EPSILON &&
				a.left + a.width > b.left + MAXIMIZE_EPSILON;

			if (
				overlapsY &&
				Math.abs(
						a.left - (b.left + b.width),
					) <= MAXIMIZE_EPSILON
			) {
				maxLeft = Math.max(
					maxLeft,
					b.left + b.width,
				);
			}

			if (
				overlapsY &&
				Math.abs(
						a.left + a.width - b.left,
					) <= MAXIMIZE_EPSILON
			) {
				maxRight = Math.min(
					maxRight,
					b.left,
				);
			}

			if (
				overlapsX &&
				Math.abs(
						a.top - (b.top + b.height),
					) <= MAXIMIZE_EPSILON
			) {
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
	} // --------------------------------------------------
	// DETACHED SYNC
	// --------------------------------------------------

	// --------------------------------------------------
	// CLOSE
	// --------------------------------------------------

	async closeDetached(id: WindowId): Promise<void> {
		const win = this.find(id);

		// if (!win || win.viewPort.type === "workspace") {
		if (!win || win.wManagerId === this.wManagerId) {
			return;
		}

		this.closeWin(win);
	}

	closeWin(win: WindowInstance): void {
		if (!win || win.winId === WINDOW_MANAGER_ROOT_ID) return;

		const ids = new Set([
			win.winId,
			...this.getDescendants(win.winId).map(
				(child) => child.winId,
			),
		]);

		for (const id of ids) {
			const child = this.find(id);

			this.sync.stop(id);

			// if (child && child.viewPort.type !== "workspace") {
			if (child) {
				void this.backend.close(
					id,
					child.wManagerId,
					child.parentId,
					this.wManagerId,
				).catch((error) => {
					console.error(
						`[WindowManager] Kunde inte stänga fönster ${id}:`,
						error,
					);
				});
			}
		}

		this.windows = this.windows.filter(
			(item) => !ids.has(item.winId),
		);
	}

	// --------------------------------------------------
	// DOM / THUMBNAIL
	// --------------------------------------------------

	setBoundingEl(
		id: WindowId,
		el: HTMLElement | null,
	): void {
		const win = this.find(id);

		if (win && win.boundingEl !== el) {
			win.boundingEl = el;
		}
	}

	setThumbnail(
		win: WindowInstance,
		thumbnail: string | null,
	): void {
		win.thumbnail = thumbnail;
	}
}

// --------------------------------------------------
// CONTEXT
// --------------------------------------------------

import { type Component, getContext, hasContext, setContext } from "svelte";

const WINDOW_MANAGER_KEY = Symbol.for("svelte_winManager_context");
const PARENT_ID_KEY = Symbol.for("svelte_winManager_parent_id");

export interface WindowManagerOptions {
	config?: Partial<AppConfig>;
	modules?: Record<string, () => Promise<any>>;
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

	// 1. Om WindowFrame skickade med parentId, spara det i Svelte context för alla barnkomponenter
	if (parentId) {
		setContext(PARENT_ID_KEY, parentId);
	}

	// 2. Läs av parentId (antingen det som just skickades in, eller det som ärvts från WindowFrame)
	let resolvedParentId: WindowId = WINDOW_MANAGER_ROOT_ID;
	if (parentId) {
		resolvedParentId = parentId;
	} else if (hasContext(PARENT_ID_KEY)) {
		resolvedParentId = getContext<WindowId>(PARENT_ID_KEY);
	}

	// Return a scoped view without losing the manager instance's private state.
	const currentParentId = resolvedParentId === WINDOW_MANAGER_ROOT_ID ? null : resolvedParentId;

	return new Proxy(manager, {
		get(target, property) {
			if (property === "currentParentId") {
				return currentParentId;
			}

			if (property === "open") {
				return (
					component: Component<any>,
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

// if (import.meta.hot) {
//     import.meta.hot.accept(() => {
//         import.meta.hot?.invalidate();
//     });
// }
