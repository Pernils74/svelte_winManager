<!-- window_B.svelte -->
<script lang="ts">
import { onMount } from "svelte";
import type { WindowComponentProps } from "#lib/svelte-winmanager/windowManager.svelte.ts";
import { getWindowManager } from "#lib/svelte-winmanager/windowManager.svelte.ts";
import { windowABContract } from "./windowABContract.ts";

interface WindowBLocalProps {
	localNote?: string;
}

let {
	win,
	winId,
	renderTargetWinId,
}: WindowComponentProps<WindowBLocalProps> = $props();

const wManager = getWindowManager();
const store = wManager.useContract(windowABContract);

onMount(() => {
	// Initiera lokalt UI-state per MDI-fönster (klonas vid duplicering, isolerat per fönster)
	win.props.localNote ??= "Egen anteckning för detta fönster";
});

async function handleIncrement() {
	await store.actions.incrementCounter();
}
</script>

<div class="window-container">
	<h3>{win.title}</h3>

	<p>
		WinId: <strong>{winId}</strong><br />
		ParentId: <strong>{win.parentId ?? "root"}</strong><br />
		RenderTargetWinId: <strong>{renderTargetWinId ?? "root"}</strong><br />
		wManagerId: <strong>{win.wManagerId ?? "root"}</strong><br />
		Antal wins: <strong>{wManager.winCount}</strong>
	</p>

	<hr />

	<p>
		Envägs från A:
		<code>{store.data.oneWayMsg}</code>
	</p>

	<label>
		2-vägs (A ↔ B)
		<input
			type="text"
			value={store.data.sharedMsg}
			oninput={(e) => {
				store.data = { ...store.data, sharedMsg: e.currentTarget.value };
			}}
			placeholder="Type text..."
		/>
		<!-- <input
			type="text"
			bind:value={
				() => store.data.sharedMsg,
				(v) => (store.data = { ...store.data, sharedMsg: v })
			}
			placeholder="Type text..."
		/> -->


	</label>

	<label>
		Lokalt UI-state (klonas vid duplicering, synkas ej mellan kopior)
		<input
			type="text"
			bind:value={win.props.localNote}
			placeholder="Skriv lokal anteckning..."
		/>
	</label>

	<hr />

	<h4>RPC Action Demo</h4>

	<p>
		Counter (styrd via RPC i Window A):
		<strong>{store.data.counter}</strong>
	</p>

	<button onclick={handleIncrement}>
		➕ Increment Counter (RPC)
	</button>

	<hr />

	<pre>{JSON.stringify(
		{
			contractData: store.data,
			localWindowProps: $state.snapshot(win.props),
		},
		null,
		2,
	)}</pre>
</div>

<style>
.window-container {
	display: flex;
	flex-direction: column;
	gap: 0.5rem;
	padding: 1rem;
	background-color: rgb(243, 245, 247);
	width: 100%;
	height: 100%;
	overflow: auto;
}

label {
	display: flex;
	flex-direction: column;
	gap: 0.25rem;
	font-weight: 600;
}

code,
pre {
	background: #f1f5f9;
	padding: 0.4rem;
	border-radius: 4px;
}

button {
	padding: 0.5rem;
}
</style>
