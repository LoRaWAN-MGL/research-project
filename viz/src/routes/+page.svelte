<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head><title>Balloon uplink replay</title></svelte:head>

<main>
	<h1>Balloon uplink replay</h1>
	<p class="lead">3D replays of LoRaWAN balloon flights: the flight path, which gateways heard each uplink, and RSSI, SNR and spreading factor over time.</p>
	<ul>
		{#each data.flights as f (f.id)}
			<li>
				<a href={resolve('/flights/[id]', { id: f.id })}>
					<span class="date">{f.date}</span>
					<span class="title">{f.title}</span>
					<span class="node">{f.node}</span>
				</a>
				{#if f.description}<p class="note">{f.description}</p>{/if}
			</li>
		{/each}
	</ul>
</main>

<style>
	main { max-width: 760px; margin: 0 auto; padding: 32px 16px; }
	h1 { font: 700 30px/1.1 var(--font-c); margin: 0 0 8px; }
	.lead { color: var(--muted); margin: 0 0 24px; }
	ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
	li { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; }
	a { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: baseline; color: inherit; text-decoration: none; }
	a:hover .title { color: var(--accent); }
	.date { font: 600 14px var(--font-c); color: var(--muted); font-variant-numeric: tabular-nums; }
	.title { font: 700 19px/1.2 var(--font-c); }
	.node { font-size: 13px; color: var(--muted); }
</style>
