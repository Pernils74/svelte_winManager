<script lang="ts">
import { getWindowManager, type WindowComponentProps } from "#lib/svelte-winmanager/windowManager.svelte.ts";
import { onMount } from "svelte";
import { telemetryContract } from "./telemetry.contract.ts";
import GraphView, { type RenderStats } from "./PointCloudPlot.svelte";

interface WinGraphBLocalProps {
	autoRegulate?: boolean;
}

let { win }: WindowComponentProps<WinGraphBLocalProps> = $props();

const wManager = getWindowManager();
const stream = wManager.useContract(telemetryContract);

let stats = $state<RenderStats>({ fps: 0, renderMs: 0 });
let batchAdjustment = $state(0);

onMount(() => {
	win.props.autoRegulate ??= true;
});

function regulateBatch(actualMs: number) {
	if (!win.props.autoRegulate || actualMs <= 0) return;

	const targetMs = stream.data.updateMs;
	const currentBatch = stream.data.pointsPerBatch;
	const ratio = targetMs / actualMs;

	// Dödzon ±15% så regulatorn ligger still när målet är nått
	if (Math.abs(1 - ratio) < 0.15) {
		batchAdjustment = 0;
		return;
	}

	// Mjuk rampning: max ±25% ändring per steg så att den snabbt hittar jämvikten
	const clampedRatio = Math.max(0.75, Math.min(ratio, 1.25));
	const nextBatch = Math.max(
		100,
		Math.min(Math.round(currentBatch * clampedRatio), 200000),
	);

	batchAdjustment = nextBatch - currentBatch;
	if (nextBatch !== currentBatch) {
		// Körs lokalt i minnet om WinGraph_A är i samma flik, annars över BroadcastChannel/Tauri
		void stream.actions.setPointsPerBatch(nextBatch);
	}
}

function onRenderMs(ms: number) {
	regulateBatch(ms);
}
</script>

<div class="container">
	<div class="controller">
		<div>
			Target:
			<strong>{stream.data.updateMs} ms</strong>
		</div>
		<div>
			Render:
			<strong>{stats.renderMs.toFixed(1)} ms</strong>
		</div>
		<div>
			Points/batch:
			<strong>{stream.data.pointsPerBatch}</strong>
		</div>
		<div>
			Batch adjustment:
			<strong>
				{batchAdjustment > 0 ? "+" : ""}{batchAdjustment}
			</strong>
		</div>
		<label class="regulate-toggle">
			<input type="checkbox" bind:checked={win.props.autoRegulate} />
			Auto-regulate
		</label>
	</div>

	<GraphView
		cloud={stream.data.cloud}
		bind:stats
		onRenderMs={onRenderMs}
	/>
</div>

<style>
.container {
	width: 100%;
	height: 100%;
	display: flex;
	flex-direction: column;
	min-width: 0;
	min-height: 0;
}

.controller {
	display: flex;
	flex-wrap: wrap;
	align-items: center;
	gap: 12px;
	padding: 8px;
	font-size: 12px;
	background: #202020;
	color: white;
}

.controller strong {
	color: #65d6a0;
}

.regulate-toggle {
	display: inline-flex;
	align-items: center;
	gap: 4px;
	margin-left: auto;
	cursor: pointer;
}
</style>
