import type { WindowManager } from "./windowManager.svelte";

export type ActionMap = Record<string, (...args: any[]) => any>;

export interface WindowContract<TData, TActions extends ActionMap> {
	readonly namespace: string;
	readonly initialData: TData;
	readonly actions: TActions;
}

/**
 * Definierar ett typat kontrakt med eget namespace för data och RPC-actions.
 */

export function defineWindowContract<TData, TActions extends ActionMap = {}>(
	namespace: string,
	definition: {
		data: TData;
	},
): WindowContract<TData, TActions> {
	return {
		namespace,
		initialData: definition.data,
		actions: {} as TActions,
	};
}

// export function defineWindowContract<TData, TActions extends ActionMap>(
// 	namespace: string,
// 	definition: {
// 		data: TData;
// 		actions?: TActions;
// 	},
// ): WindowContract<TData, TActions> {
// 	return {
// 		namespace,
// 		initialData: definition.data,
// 		actions: (definition.actions ?? {}) as TActions,
// 	};
// }

/**
 * Skapar en typad brygga ovanpå WindowManager för ett specifikt kontrakt.
 */
export function bindContract<TData, TActions extends ActionMap>(
	manager: WindowManager,
	contract: WindowContract<TData, TActions>,
	instanceId?: string,
) {
	const topic = instanceId ? `${contract.namespace}:${instanceId}` : contract.namespace;
	const ch = manager.channel<TData>(topic, contract.initialData);

	// Skapa en Proxy som gör att `contract.actions.minMetod(...)` ropar på `manager.callAction(...)`
	const actions = new Proxy({} as TActions, {
		get(_, actionName: string) {
			return (...args: unknown[]) => manager.callAction(`${topic}:${actionName}`, ...args);
		},
	});

	return {
		get data(): TData {
			return ch.data;
		},
		set data(value: TData) {
			ch.data = value;
		},
		actions,
		handle<K extends keyof TActions & string>(
			actionName: K,
			handler: TActions[K],
		): () => void {
			return manager.onAction(`${topic}:${actionName}`, handler);
		},
	};
}
