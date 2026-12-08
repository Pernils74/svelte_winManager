# Svelte 5 MDI Window Manager

A lightweight, reactive **Multiple Document Interface (MDI)** window management framework built for **Svelte 5** and **Tauri**. It provides nested windows, snapping, docking, reparenting, cloning, and seamless cross-window state & RPC synchronization across browser tabs, popup windows, and native Tauri webviews.

👉 **[Try the Live Demo](https://pernils74.github.io/svelte_winManager/)**


---

## Key Features

* **Nested MDI Windows:** Render windows inside the root workspace or nested inside other windows (`renderTargetWinId`).
* **Window Interactions:** Drag with edge-snapping, 8-directional resizing, maximize/restore, minimize with live thumbnail previews (`html2canvas`), transparency scrolling (`Shift + Wheel`), and live cloning (`Ctrl + Drag`).
* **Reparenting:** Hold `Shift + Drag` to move a window out of its current parent container and drop it into any other window or the root workspace.
* **Multi-Window & Tauri Detachment:** Pop any window (and its subtree) out into a separate browser tab, popup window, or native Tauri desktop window (`⛓️‍💥`).
* **Typed Data Channels & RPC Contracts:** Share high-frequency raw datasets (`$state.raw`) and invoke typed remote functions across windows and runtimes without proxy overhead or ping-pong loops.

---

## Architecture Overview

| Module | Responsibility |
| :--- | :--- |
| **`windowManager.svelte.ts`** | Core reactive state (`windows`), hierarchy management, geometry, central data channels, and RPC action routing. |
| **`windowContract.svelte.ts`** | Type-safe contract builder (`defineWindowContract`) for namespaced data channels and remote actions. |
| **`windowBackend.svelte.ts`** | Transport abstraction supporting `BroadcastChannel`, `localStorage` fallback, and Tauri events (`emit` / `listen`). |
| **`windowSync.svelte.ts`** | Manages detached window lifecycles and window state synchronization (size, position, minimized/maximized). |
| **`windowRpc.ts`** | Request/response RPC engine with timeouts for cross-window function calls. |
| **`WindowHost.svelte`** | Root workspace renderer and standalone detached window loader. |
| **`WindowFrame.svelte`** | Window chrome, drag/resize handles, local minimized taskbar, and titlebar controls. |

---

## Quick Start

### 1. Initialize the Window Manager

In your root layout or `+page.svelte`, initialize the manager and register your window components:

```svelte
<script lang="ts">
import { onMount } from "svelte";
import { page } from "\$app/state";
import { initializeWindowManager } from "\$lib/windowManager.svelte";
import WindowHost from "\$lib/WindowHost.svelte";
import MyChartWindow from "./MyChartWindow.svelte";

const wManager = initializeWindowManager({
	modules: import.meta.glob("./**/*Window.svelte"),
});

onMount(() => {
	// Skip default workspace setup when opened as a detached standalone window
	if (page.url.searchParams.has("winId")) return;

	wManager.open(MyChartWindow, {
		title: "Live Telemetry",
		width: 600,
		height: 400,
		left: 40,
		top: 40,
	});
});
</script>

<WindowHost />
```

---

### 2. Define a Typed Contract (Cross-Window Data & RPC)

Create a contract file to share high-frequency data and expose typed actions between windows—regardless of whether they are in the same workspace or detached into separate Tauri/browser windows:

```ts
// src/contracts/telemetry.contract.ts
import { defineWindowContract } from "\$lib/windowContract.svelte";

export interface TelemetryData {
	series: Record<string, number[]>;
	sampleRate: number;
}

export const telemetryContract = defineWindowContract<
	TelemetryData,
	{ resetSensor: (sensorId: string) => Promise<boolean> }
>("telemetry", {
	data: {
		series: {},
		sampleRate: 60,
	},
});
```

---

### 3. Build a Window Component

Each window instance maintains its own isolated local UI state in `win.props` (which is cloned when duplicating a window and serialized when detaching), while shared data flows through `useContract()`:

```svelte
<script lang="ts">
import { onMount } from "svelte";
import { getWindowManager, type WindowComponentProps } from "\$lib/windowManager.svelte";
import { telemetryContract } from "./contracts/telemetry.contract";

interface ChartLocalProps {
	selectedChannel?: string;
}

let { win, winId }: WindowComponentProps<ChartLocalProps> = \$props();

const wManager = getWindowManager();
const telemetry = wManager.useContract(telemetryContract);

onMount(() => {
	// Isolated per window instance (cloned on Ctrl+Drag)
	win.props.selectedChannel ??= "temp_1";
});

let points = \$derived(
	telemetry.data.series[win.props.selectedChannel ?? "temp_1"] ?? [],
);
</script>

<div class="chart-window">
	<select bind:value={win.props.selectedChannel}>
		<option value="temp_1">Temperature 1</option>
		<option value="pressure_1">Pressure 1</option>
	</select>

	<button onclick={() => telemetry.actions.resetSensor(win.props.selectedChannel!)}>
		Reset Sensor
	</button>

	<pre>{JSON.stringify(points)}</pre>
</div>
```

To handle the `resetSensor` action in a producer/controller window:

```ts
const telemetry = wManager.useContract(telemetryContract);

onMount(() => {
	const unregister = telemetry.handle("resetSensor", async (sensorId) => {
		await hardwareReset(sensorId);
		return true;
	});

	return unregister;
});
```

---

## Window Controls & Shortcuts

* **Move Window:** Drag the titlebar (automatically snaps to workspace edges and sibling windows).
* **Resize Window:** Drag any of the 8 edge/corner handles.
* **Duplicate Window:** `Ctrl + Drag` the titlebar to clone the window and its local `win.props`.
* **Reparent Window:** `Shift + Drag` the titlebar and drop onto another window or the desktop root.
* **Adjust Opacity:** `Shift + Mouse Wheel` over a window frame.
* **Detach Window:** Click `⛓️‍💥` in the titlebar to open the window in a standalone browser window or native Tauri `WebviewWindow`.

---

## Tauri Integration

The framework automatically detects `window.__TAURI_INTERNALS__`:
1. **Detaching:** Uses `@tauri-apps/api/webviewWindow` (`WebviewWindow`) to spawn native desktop windows.
2. **Transport:** Uses `@tauri-apps/api/event` (`emit` / `listen`) instead of `BroadcastChannel` for cross-window contracts, RPC calls, and window state synchronization.
