import { defineWindowContract } from "#lib/svelte-winmanager/windowContract.svelte.ts";
import type { PointCloud } from "./PointCloudPlot.svelte";

export interface PointCloudStreamData {
	cloud: PointCloud | null;
	pointsPerBatch: number;
	updateMs: number;
}

export const telemetryContract = defineWindowContract<
	PointCloudStreamData,
	{ setPointsPerBatch: (newBatch: number) => Promise<void> }
>("demo:wingraph-3d", {
	data: {
		cloud: null,
		pointsPerBatch: 5000,
		updateMs: 50,
	},
});
