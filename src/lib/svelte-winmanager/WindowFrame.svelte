<script lang="ts">
import html2canvas from "html2canvas";
import { onDestroy, onMount, type Snippet } from "svelte";
import {
	getWindowManager,
	MIN_HEIGHT,
	MIN_WIDTH,
	type ResizeMode,
	WINDOW_MANAGER_ROOT_ID,
	type WindowInstance,
	type WindowRect,
} from "./windowManager.svelte";
import { receive, send } from "./windowTransitions";

type InteractionMode = "move" | ResizeMode;

interface Props {
	win: WindowInstance;
	bounds: HTMLElement;
	children: Snippet;
}

let { win = $bindable(), bounds, children }: Props = $props();

const wManager = getWindowManager({ parentId: win.winId });

let frameEl: HTMLDivElement;

// Härledda tillstånd
let left = $derived(win.rect.left);
let top = $derived(win.rect.top);
let width = $derived(win.rect.width);
let height = $derived(win.rect.height);
let transparency = $derived(win.transparency);
let titleId = $derived(`win-title-${win.winId}`);

let localMinimized = $derived(
	wManager.windows.filter(
		(w) => w.renderTargetWinId === win.winId && w.isMinimized,
	),
);

const isTauriApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

let titlebarVisible = $state(true);
let hideTitlebarTimeout: ReturnType<typeof setTimeout> | undefined;

let dragMode = $state<InteractionMode | null>(null);
let dragWinId: string | null = null;
let dragStartX = 0;
let dragStartY = 0;
let startLeft = 0;
let startTop = 0;
let startWidth = 0;
let startHeight = 0;
let startTransparency = 1;
let reparentDrag = false;

let snappedLeft: number | null = null;
let snappedTop: number | null = null;

const SNAP_DISTANCE = 12;
const RELEASE_DISTANCE = 24;
const HIDE_DELAY = 700;

const resizeHandles: ResizeMode[] = [
	"top-left",
	"top-right",
	"bottom-left",
	"bottom-right",
	"top",
	"right",
	"bottom",
	"left",
];

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), Math.max(min, max));
}

function clearTitlebarTimeout() {
	if (hideTitlebarTimeout !== undefined) {
		clearTimeout(hideTitlebarTimeout);
		hideTitlebarTimeout = undefined;
	}
}

function showTitlebar() {
	clearTitlebarTimeout();
	titlebarVisible = true;
}

function scheduleHideTitlebar() {
	if (!win.isMaximized) return;

	clearTitlebarTimeout();
	hideTitlebarTimeout = setTimeout(() => {
		titlebarVisible = false;
		hideTitlebarTimeout = undefined;
	}, HIDE_DELAY);
}

$effect(() => {
	if (win.isMaximized) {
		scheduleHideTitlebar();
	} else {
		clearTitlebarTimeout();
		titlebarVisible = true;
	}
});

onMount(() => {
	const rect = frameEl.getBoundingClientRect();

	if (win.rect.width <= 0 || win.rect.height <= 0) {
		wManager.updateState(win.winId, {
			width: win.rect.width || rect.width,
			height: win.rect.height || rect.height,
		});
	}
});

onDestroy(() => {
	clearTitlebarTimeout();
	endInteraction();
});

function snapPosition(
	raw: number,
	targets: number[],
	previous: number | null,
): number {
	if (
		previous !== null &&
		Math.abs(raw - previous) <= SNAP_DISTANCE + RELEASE_DISTANCE
	) {
		return previous;
	}

	const nearest = targets
		.map((target) => ({
			target,
			distance: Math.abs(raw - target),
		}))
		.filter((item) => item.distance <= SNAP_DISTANCE)
		.sort((a, b) => a.distance - b.distance)[0];

	return nearest?.target ?? raw;
}

function beginInteraction(event: MouseEvent, mode: InteractionMode) {
	if (event.button !== 0 || win.winId === WINDOW_MANAGER_ROOT_ID) return;

	const target = event.target;
	if (target instanceof Element && target.closest("button, input, select, textarea, a")) {
		return;
	}

	event.preventDefault();
	event.stopPropagation();

	let activeWin = win;

	if (event.ctrlKey && mode === "move") {
		const copy = wManager.duplicateWindow(win);
		if (!copy) return;
		activeWin = copy;
	}

	reparentDrag = event.shiftKey && mode === "move";
	wManager.focus(activeWin);

	dragWinId = activeWin.winId;
	dragMode = mode;

	dragStartX = event.clientX;
	dragStartY = event.clientY;

	startLeft = activeWin.rect.left;
	startTop = activeWin.rect.top;
	startWidth = activeWin.rect.width;
	startHeight = activeWin.rect.height;
	startTransparency = activeWin.transparency;

	document.body.style.userSelect = "none";
}

function findDropParent(
	clientX: number,
	clientY: number,
	draggedId: string,
): string {
	const elements = document.elementsFromPoint(clientX, clientY);
	const descendants = new Set(
		wManager.getDescendants(draggedId).map((child) => child.winId),
	);

	for (const element of elements) {
		const frame = element.closest<HTMLElement>("[data-window-id]");
		const targetId = frame?.dataset.windowId;

		if (!targetId || targetId === draggedId || targetId === WINDOW_MANAGER_ROOT_ID) {
			continue;
		}
		if (descendants.has(targetId)) continue;

		return targetId;
	}

	return WINDOW_MANAGER_ROOT_ID;
}

function handleMouseUp(event: MouseEvent) {
	const id = dragWinId;

	try {
		if (reparentDrag && id) {
			const targetId = findDropParent(event.clientX, event.clientY, id);
			const rect = frameEl?.getBoundingClientRect();

			if (rect) {
				wManager.reparent(id, targetId, {
					left: rect.left,
					top: rect.top,
					width: rect.width,
					height: rect.height,
				});
			}
		}
	} finally {
		reparentDrag = false;
		endInteraction();
	}
}

function onMouseMove(event: MouseEvent) {
	if (!dragMode || !dragWinId) return;

	const activeWin = wManager.find(dragWinId);
	if (!activeWin) return;

	const dx = event.clientX - dragStartX;
	const dy = event.clientY - dragStartY;
	const boundsWidth = bounds.clientWidth;
	const boundsHeight = bounds.clientHeight;

	let nextLeft = startLeft;
	let nextTop = startTop;
	let nextWidth = startWidth;
	let nextHeight = startHeight;

	if (dragMode === "move") {
		const rawLeft = startLeft + dx;
		const rawTop = startTop + dy;

		if (reparentDrag) {
			nextLeft = rawLeft;
			nextTop = rawTop;
			snappedLeft = null;
			snappedTop = null;
		} else {
			const children = wManager
				.getChildren(activeWin.renderTargetWinId ?? WINDOW_MANAGER_ROOT_ID)
				.filter((other) => other.winId !== activeWin.winId && !other.isMinimized);

			const xTargets = [
				0,
				boundsWidth - startWidth,
				...children.flatMap((other) => [
					other.rect.left,
					other.rect.left + other.rect.width,
					other.rect.left - startWidth,
					other.rect.left + other.rect.width - startWidth,
				]),
			];

			const yTargets = [
				0,
				boundsHeight - startHeight,
				...children.flatMap((other) => [
					other.rect.top,
					other.rect.top + other.rect.height,
					other.rect.top - startHeight,
					other.rect.top + other.rect.height - startHeight,
				]),
			];

			nextLeft = snapPosition(rawLeft, xTargets, snappedLeft);
			nextTop = snapPosition(rawTop, yTargets, snappedTop);

			snappedLeft = nextLeft !== rawLeft ? nextLeft : null;
			snappedTop = nextTop !== rawTop ? nextTop : null;
		}
	} else {
		if (dragMode.includes("right")) nextWidth = startWidth + dx;
		if (dragMode.includes("left")) {
			nextWidth = startWidth - dx;
			nextLeft = startLeft + dx;
		}
		if (dragMode.includes("bottom")) nextHeight = startHeight + dy;
		if (dragMode.includes("top")) {
			nextHeight = startHeight - dy;
			nextTop = startTop + dy;
		}

		nextWidth = clamp(nextWidth, MIN_WIDTH, boundsWidth);
		nextHeight = clamp(nextHeight, MIN_HEIGHT, boundsHeight);

		if (dragMode.includes("left")) nextLeft = startLeft + startWidth - nextWidth;
		if (dragMode.includes("top")) nextTop = startTop + startHeight - nextHeight;
	}

	if (dragMode !== "move" || !reparentDrag) {
		nextWidth = Math.min(nextWidth, boundsWidth);
		nextHeight = Math.min(nextHeight, boundsHeight);
		nextLeft = clamp(nextLeft, 0, boundsWidth - nextWidth);
		nextTop = clamp(nextTop, 0, boundsHeight - nextHeight);
	}

	const nextRect: WindowRect = {
		left: nextLeft,
		top: nextTop,
		width: nextWidth,
		height: nextHeight,
	};

	if (dragMode === "move") {
		wManager.updateState(activeWin.winId, { ...nextRect, transparency: 0.65 });
	} else {
		const resizedRect = wManager.resizeDockedWindow(
			activeWin,
			dragMode,
			nextRect,
			{ publish: false },
		);
		if (resizedRect) {
			wManager.updateState(activeWin.winId, {
				...resizedRect,
				transparency: 0.75,
			});
		}
	}
}

function endInteraction() {
	if (dragWinId) {
		wManager.updateState(dragWinId, { transparency: startTransparency });
	}
	dragMode = null;
	dragWinId = null;
	snappedLeft = null;
	snappedTop = null;
	document.body.style.userSelect = "";
}

function toggleMaximize() {
	endInteraction();
	wManager.toggleMaximize(win, bounds);
}

function changeTransparency(event: WheelEvent) {
	if (!event.shiftKey) return;

	event.preventDefault();
	event.stopPropagation();

	const delta = event.deltaY < 0 ? 0.05 : -0.05;

	wManager.updateState(win.winId, {
		transparency: clamp(Number((win.transparency + delta).toFixed(2)), 0.2, 1),
	});
}

async function minimize() {
	if (win.winId === WINDOW_MANAGER_ROOT_ID) return;

	endInteraction();

	try {
		const canvas = await html2canvas(frameEl, {
			backgroundColor: "#ffffff",
			scale: 0.5,
			logging: false,
			useCORS: true,
			ignoreElements: (element: Element) => element.classList.contains("resize-handle"),
		});

		wManager.setThumbnail(win, canvas.toDataURL("image/jpeg", 0.72));
	} catch (error) {
		console.warn("Kunde inte skapa fönstrets miniatyrbild:", error);
		wManager.setThumbnail(win, null);
	}

	wManager.minimize(win);
}

function close() {
	endInteraction();
	wManager.closeWin(win);
}
</script>

<svelte:window
	onmousemove={dragMode ? onMouseMove : undefined}
	onmouseup={dragMode ? handleMouseUp : undefined}
/>
<div
	bind:this={frameEl}
	class="window-frame"
	data-window-id={win.winId}
	class:is-maximized={win.isMaximized}
	style:left="{left}px"
	style:top="{top}px"
	style:width="{width}px"
	style:height="{height}px"
	style:z-index={win.zIndex}
	style:opacity={transparency}
	in:receive={{ key: win.winId }}
	out:send={{ key: win.winId }}
	onmousedown={() => wManager.focus(win)}
	onwheel={changeTransparency}
	role="dialog"
	tabindex="0"
	aria-labelledby={titleId}
	aria-modal="false"
>
	{#if win.isMaximized && !titlebarVisible}
		<div
			class="titlebar-hover-trigger"
			onmouseenter={showTitlebar}
			role="presentation"
		></div>
	{/if}

	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="titlebar"
		class:is-hidden={win.isMaximized && !titlebarVisible}
		onmousedown={(e) => beginInteraction(e, "move")}
		onmouseenter={showTitlebar}
		onmouseleave={scheduleHideTitlebar}
		ondblclick={toggleMaximize}
	>
		<strong id={titleId}>{win.title}</strong>

		{#if win.showButtons}
			{#if win.titlebar}
				{@const Titlebar = win.titlebar}
				<Titlebar {win} winId={win.winId}  renderTargetWinId={win.renderTargetWinId} />
			{/if}

			<div class="controls">
				{#if isTauriApp}
					<button
						type="button"
						title="Detach to desktop window"
						aria-label="Detach to desktop window"
						onclick={() => wManager.detachWindow(win, "tauri-window")}
					>⛓️‍💥</button>
				{:else}
					<button
						type="button"
						title="Detach to browser window"
						aria-label="Detach to browser window"
						onclick={() => wManager.detachWindow(win, "browser-window")}
					>⛓️‍💥</button>
				{/if}
			
				<button
					type="button"
					title="Maximize / Restore"
					aria-label="Maximize or restore window"
					onclick={toggleMaximize}
				>🗖</button>

				<button
					type="button"
					title="Minimize"
					aria-label="Minimize window"
					onclick={minimize}
				>🗕</button>

				<button
					type="button"
					title="Close"
					aria-label="Close window"
					onclick={close}
				>❌</button>
			</div>

		{/if}
	</div>

	<div class="content" {@attach (el) => wManager.setBoundingEl(win.winId, el)}>
		{@render children()}
	</div>

	{#if localMinimized.length > 0}
		<footer class="local-taskbar">
			{#each localMinimized as subWin (subWin.winId)}
				<div class="task-item">
					<button
						type="button"
						class="task-btn"
						onclick={() => wManager.restore(subWin)}
					>
						<span class="task-icon">◫</span>
						<span class="task-title">{subWin.title}</span>
					</button>

					<div class="thumbnail-popup">
						<div class="thumbnail-heading">{subWin.title}</div>
						{#if subWin.thumbnail}
							<img class="thumbnail-image" src={subWin.thumbnail} alt="" />
						{:else}
							<div class="thumbnail-placeholder">Förhandsvisning saknas</div>
						{/if}
					</div>
				</div>
			{/each}
		</footer>
	{/if}

	{#each resizeHandles as handle (handle)}
		<div
			class="resize-handle {handle}"
			onmousedown={(e) => beginInteraction(e, handle)}
			role="presentation"
			aria-hidden="true"
		></div>
	{/each}
</div>

<style>
.content :global(*),
.content :global(*::before),
.content :global(*::after) {
	box-sizing: border-box;
}

.window-frame {
	position: absolute;
	box-sizing: border-box;
	display: flex;
	flex-direction: column;
	min-width: 0;
	min-height: 0;
	border-radius: 6px;
	box-shadow: 2px 4px 14px rgb(0 0 0 / 15%);
	overflow: visible;
}

.content {
	position: relative;
	flex: 1 1 0%;
	min-width: 0;
	min-height: 0;
	overflow: hidden;
	isolation: isolate;
}

.titlebar-hover-trigger {
	position: absolute;
	top: 0;
	left: 0;
	right: 0;
	height: 5px;
	z-index: 9999;
	background: transparent;
	pointer-events: auto;
}

.titlebar {
	flex: 0 0 auto;
	display: flex;
	align-items: center;
	gap: 0.5rem;
	padding: 0.25rem 0.5rem;
	font-size: 0.8rem;
	background: linear-gradient(180deg, #e8f0ff, #b3d9ff);
	border-bottom: 1px solid #140202;
	cursor: grab;
	user-select: none;
}

.titlebar:active {
	cursor: grabbing;
}

.titlebar strong {
	min-width: 0;
	overflow: hidden;
	white-space: nowrap;
	text-overflow: ellipsis;
}

.local-taskbar {
	flex: 0 0 auto;
	display: flex;
	align-items: center;
	gap: 0.4rem;
	padding: 0.25rem 0.5rem;
	background: #e2e8f0;
	border-top: 1px solid #cbd5e1;
	z-index: 10;
}

.local-taskbar .task-item {
	position: relative;
	display: inline-flex;
	align-items: center;
}

.local-taskbar .thumbnail-popup {
	position: absolute;
	left: 50%;
	bottom: calc(100% + 8px);
	transform: translateX(-50%) translateY(8px);
	width: 260px;
	max-width: min(260px, 80vw);
	padding: 10px;
	background: #ffffff;
	color: #222222;
	border: 1px solid #b8c4d4;
	border-radius: 8px;
	box-shadow: 0 8px 24px rgb(0 0 0 / 25%);
	z-index: 10000;
	opacity: 0;
	visibility: hidden;
	pointer-events: none;
	transition:
		opacity 160ms ease,
		transform 160ms ease,
		visibility 160ms ease;
}

.local-taskbar .task-item:hover .thumbnail-popup,
.local-taskbar .task-item:focus-within .thumbnail-popup {
	opacity: 1;
	visibility: visible;
	transform: translateX(-50%) translateY(0);
}

.local-taskbar .thumbnail-heading {
	margin-bottom: 8px;
	font-size: 13px;
	font-weight: 600;
	overflow-wrap: anywhere;
}

.local-taskbar .thumbnail-image {
	display: block;
	width: 100%;
	height: 150px;
	object-fit: contain;
	background: #f3f4f6;
	border-radius: 4px;
}

.local-taskbar .thumbnail-placeholder {
	min-height: 100px;
	display: flex;
	align-items: center;
	justify-content: center;
	color: #666666;
	font-size: 12px;
}

.controls {
	display: flex;
	flex: 0 0 auto;
	gap: 0.25rem;
	margin-left: auto;
}

.controls button {
	padding: 4px 8px;
	color: white;
	background: #007acc;
	border: 0;
	border-radius: 4px;
	cursor: pointer;
}

.controls button:hover {
	background: #005fa3;
}

.window-frame.is-maximized .titlebar {
	position: absolute;
	z-index: 5;
	top: 0;
	left: 0;
	right: 0;
	box-sizing: border-box;
	transition: transform 180ms ease, opacity 180ms ease;
}

.window-frame.is-maximized .titlebar.is-hidden {
	transform: translateY(-100%);
	opacity: 0;
	pointer-events: none;
}

.resize-handle {
	position: absolute;
	z-index: 2;
	width: 10px;
	height: 10px;
	background: transparent;
}

.resize-handle:hover {
	background: #8f9dfb68;
}

.top-left {
	top: 0;
	left: 0;
	cursor: nwse-resize;
}

.top-right {
	top: 0;
	right: 0;
	cursor: nesw-resize;
}

.bottom-left {
	bottom: 0;
	left: 0;
	cursor: nesw-resize;
}

.bottom-right {
	bottom: 0;
	right: 0;
	cursor: nwse-resize;
}

.top {
	top: 0;
	left: 10%;
	width: 80%;
	height: 4px;
	cursor: ns-resize;
}

.bottom {
	bottom: 0;
	left: 10%;
	width: 80%;
	height: 4px;
	cursor: ns-resize;
}

.left {
	left: 0;
	top: 10%;
	height: 80%;
	width: 4px;
	cursor: ew-resize;
}

.right {
	right: 0;
	top: 10%;
	height: 80%;
	width: 4px;
	cursor: ew-resize;
}
</style>
