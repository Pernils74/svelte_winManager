<!-- WindowRegistryDebug.svelte -->
<script lang="ts">
import type { WindowManager } from "./windowManager.svelte";

interface Props {
	wManager: WindowManager;
	title?: string;
}

let {
	wManager,
	title = "Window Registry",
}: Props = $props();
</script>

<div class="registry-debug">
	<h4>{title}</h4>

	<p>
		Antal fönster:
		<strong>{wManager.winCount}</strong>
	</p>

	<table>
		<thead>
			<tr>
				<th>WinId</th>
				<th>Win title</th>

				<th>ParentId</th>
				<th>wManagerId</th>
				<th>Detached</th>
				<th>RenderTargetId</th>
			</tr>
		</thead>

		<tbody>
			{#each wManager.windows as win (win.winId)}
				<tr>
					<td>{win.winId}</td>
					<td>{win.title}</td>

					<td>{win.parentId ?? "ROOT"}</td>
					<td>{win.wManagerId}</td>
					<td>{wManager.find(win.renderTargetWinId)?.wManagerId != wManager.wManagerId ? "✅" : ""}</td>
					<td>{win.renderTargetWinId ?? "ROOT"}	</td>
				</tr>
			{/each}
		</tbody>
	</table>
</div>

<style>
.registry-debug {
	box-sizing: border-box;
	font-size: 11px;
	background: white;
	border: 1px solid #ccc;
	padding: 8px;
	overflow: auto;
}

table {
	width: 100%;
	border-collapse: collapse;
}

th,
td {
	border: 1px solid #ddd;
	padding: 2px 4px;
	text-align: left;
}

th {
	background: #f0f0f0;
}
</style>
