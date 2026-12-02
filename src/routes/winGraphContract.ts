import { defineWindowContract } from "#lib/svelte-winmanager/windowContract.svelte.ts";
import type { PointCloud } from "./WinGraphView.svelte";

export interface WinGraphStreamData {
	cloud: PointCloud | null;
	pointsPerBatch: number;
	updateMs: number;
}

export const winGraphContract = defineWindowContract<
	WinGraphStreamData,
	{ setPointsPerBatch: (newBatch: number) => Promise<void> }
>("demo:wingraph-3d", {
	data: {
		cloud: null,
		pointsPerBatch: 5000,
		updateMs: 50,
	},
});
