import { defineWindowContract } from "#lib/svelte-winmanager/windowContract.svelte.ts";

export interface WindowABData {
	oneWayMsg: string;
	sharedMsg: string;
	counter: number;
}

export const windowABContract = defineWindowContract<
	WindowABData,
	{ incrementCounter: () => Promise<void> }
>("demo:window-ab", {
	data: {
		oneWayMsg: "Hello from A",
		sharedMsg: "Hello from A shared.msg2",
		counter: 0,
	},
});

// export const windowABContract = defineWindowContract("demo:window-ab", {
// 	data: {
// 		oneWayMsg: "Hello from A",
// 		sharedMsg: "Hello from A shared.msg2",
// 		counter: 0,
// 	} as WindowABData,
// 	actions: {
// 		incrementCounter: () => Promise<void>,
// 	},
// });

// I ett större projekt brukar man lägga en kontraktsfil per funktionsområde (feature) eller fönsterfamilj:
// • src/contracts/sensors.contract.ts (för sensordata och kalibrering)
// • src/contracts/chart.contract.ts (för grafinställningar och export)
// • src/contracts/user.contract.ts (för inloggad användare och behörigheter)
// Då blir kontraktsfilerna din dokumentation över hur hela MDI-systemet kommunicerar.
