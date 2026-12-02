import { defineWindowContract } from "#lib/windowContract.svelte.ts";

export interface WindowABData {
	oneWayMsg: string;
	sharedMsg: string;
	counter: number;
}

export const windowABContract = defineWindowContract("demo:window-ab", {
	data: {
		oneWayMsg: "Hello from A",
		sharedMsg: "Hello from A shared.msg2",
		counter: 0,
	} as WindowABData,
	actions: {
		incrementCounter: () => Promise<void>,
	},
});
