<!-- window_A.svelte -->
<script lang="ts">
import { onMount } from "svelte";
import type { WindowComponentProps } from "#lib/svelte-winmanager/windowManager.svelte.ts";
import { getWindowManager } from "#lib/svelte-winmanager/windowManager.svelte.ts";
import WindowRegistryDebug from "#lib/svelte-winmanager/WindowRegistryDebug.svelte";
import { windowABContract } from "./windowABContract.ts";
import Window_B from "./window_B.svelte";
import WindowATitlebar from "./window_A_titlebar.svelte";

let { win, winId, renderTargetWinId }: WindowComponentProps = $props();

const wManager = getWindowManager();
const store = wManager.useContract(windowABContract);

function spawnWindowB() {
	wManager.open(Window_B, {
		title: "🔗 Window_B (Contract)",
		width: 600,
		height: 850,
		top: 50,
		left: 650,
	});
}

onMount(() => {
	win.titlebar = WindowATitlebar;

	// Registrera action som Window_B kan anropa lokalt eller över BroadcastChannel/Tauri
	const unregister = store.handle("incrementCounter", async () => {
		store.data = {
			...store.data,
			counter: store.data.counter + 1,
		};
	});

	// Öppna Window_B automatiskt endast i huvudfliken (inte om Window_A själv just detachades)
	const isDetachedStart = new URLSearchParams(window.location.search).has("winId");
	if (!isDetachedStart) {
		spawnWindowB();
	}

	return () => {
		unregister();
	};
});
</script>

<div class="window-container">
	<h3>Window A</h3>

	<p>
		WinId: <strong>{winId}</strong><br />
		ParentId: <strong>{win.parentId ?? "root"}</strong><br />
		RenderTargetWinId: <strong>{renderTargetWinId ?? "root"}</strong><br />
		wManagerId: <strong>{win.wManagerId ?? "root"}</strong><br />
		Antal wins: <strong>{wManager.winCount}</strong>
	</p>

	<WindowRegistryDebug {wManager} />
	<hr />

	<label>
		Envägs (A → B)
		<input
			type="text"
			value={store.data.oneWayMsg}
			oninput={(e) => {
				store.data = { ...store.data, oneWayMsg: e.currentTarget.value };
			}}
			placeholder="Type text..."
		/>
	</label>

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
	</label>

	<p>
		Envägs värde: <strong><code>{store.data.oneWayMsg}</code></strong><br />
		2-vägs värde: <strong><code>{store.data.sharedMsg}</code></strong><br />
		Counter: <strong><code>{store.data.counter}</code></strong>
	</p>

	<hr />

	<div class="buttons">
		<button onclick={spawnWindowB}>
			🔗 Öppna nytt Window_B
		</button>
	</div>
</div>

<style>
.window-container {
	display: flex;
	flex-direction: column;
	gap: 0.5rem;
	padding: 1rem;
	background-color: antiquewhite;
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

code {
	background: #f1f5f9;
	padding: 0.2rem 0.4rem;
	border-radius: 4px;
}

button {
	padding: 0.5rem;
}
</style>
