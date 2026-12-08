<script lang="ts">
import { getWindowManager, type WindowComponentProps } from "#lib/svelte-winmanager/windowManager.svelte.ts";
import { onDestroy, onMount } from "svelte";
import { telemetryContract } from "./telemetry.contract.ts";
import Viewport from "./TelemetryViewport.svelte";
import GraphView, { type PointCloud, type RenderStats } from "./PointCloudPlot.svelte";

const wManager = getWindowManager();
const stream = wManager.useContract(telemetryContract);

let { win, renderTargetWinId }: WindowComponentProps = $props();

let pointsPerBatch = $state(5000);
let updateMs = $state(50);
let isRunning = $state(false);
let stats = $state<RenderStats>({ fps: 0, renderMs: 0 });

function generatePointCloud(count: number): PointCloud {
	const x = new Float32Array(count);
	const y = new Float32Array(count);
	const z = new Float32Array(count);
	const t = performance.now() * 0.001;

	for (let i = 0; i < count; i++) {
		const angle = i * 0.05 + t;
		const radius = (i / count) * 50;
		x[i] = Math.cos(angle) * radius;
		y[i] = Math.sin(angle) * radius;
		z[i] = Math.sin(radius * 0.2 + t) * 20;
	}
	return { count, x, y, z };
}

onMount(() => {
	// Tar emot anrop från WinGraph_B (körs direkt i minnet lokalt och via RPC vid detach)
	return stream.handle("setPointsPerBatch", async (newBatch) => {
		const clamped = Math.max(100, Math.min(Math.round(newBatch), 200000));
		pointsPerBatch = clamped;
		stream.data = {
			...stream.data,
			pointsPerBatch: clamped,
		};
	});
});

async function start() {
	if (isRunning) return;
	isRunning = true;

	while (isRunning) {
		const nextCloud = generatePointCloud(pointsPerBatch);

		stream.data = {
			cloud: nextCloud,
			pointsPerBatch,
			updateMs,
		};
		await new Promise((r) => setTimeout(r, updateMs));
	}
}

function stop() {
	isRunning = false;
}

onDestroy(stop);

function openGraph() {
	wManager.open(Viewport, {
		title: "📈 Plotly 3D Stream",
		width: 800,
		height: 550,
		left: 420,
		top: 40,
	});
}

$effect(() => {
	win.title = `📡 Live Point Data Stream (Parent: ${renderTargetWinId ?? "root"})`;
});
</script>

<div class="window-container">
	<div class="controls-panel">
		<!-- <h4>📡 Live Point Data Stream</h4> -->
		<!-- <p>Parent: <strong>{renderTargetWinId ?? "root"}</strong></p> -->

		<div class="inputs">
			<label>
				Points per Batch
				<input type="number" min="1" bind:value={pointsPerBatch} />
			</label>

			<label>
				Update interval (ms)
				<input type="number" min="1" bind:value={updateMs} />
			</label>
		</div>

		<div class="buttons">
			<button onclick={start} disabled={isRunning}>▶ Start</button>
			<button onclick={stop} disabled={!isRunning}>⏹ Stop</button>
			<button onclick={openGraph}>📈 Open Graph Window</button>
		</div>
	</div>

	<div class="graph-host">
		<GraphView cloud={stream.data.cloud} bind:stats />
	</div>
</div>

<style>
.window-container {
	display: flex;
	flex-direction: column;
	gap: 0.75rem;
	width: 100%;
	height: 100%;
	padding: 1rem;
	background: antiquewhite;
	overflow: hidden;
}

.controls-panel {
	flex: 0 0 auto;
	display: flex;
	flex-direction: column;
	gap: 0.5rem;
}

.inputs {
	display: flex;
	flex-wrap: wrap;
	gap: 1rem;
}

.buttons {
	display: flex;
	flex-wrap: wrap;
	gap: 0.5rem;
}

.graph-host {
	flex: 1 1 0%;
	min-height: 200px;
	width: 100%;
	border: 1px solid #d6c7b2;
	border-radius: 4px;
	overflow: hidden;
	background: white;
}
</style>
