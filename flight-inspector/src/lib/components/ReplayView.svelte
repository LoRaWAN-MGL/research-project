<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { decodeFlight, finalize } from '#lib/data/finalize.ts';
	import type { FlightFile, FlightMeta } from '#lib/data/types.ts';
	import { Player, saveSettings, setPlayer } from '#lib/player.svelte.ts';
	import type { Basemap } from '#lib/scene/basemap.ts';
	import Panel from './Panel.svelte';
	import SceneView from './SceneView.svelte';
	import Timeline from './Timeline.svelte';

	let { meta, flight, basemap }: { meta: FlightMeta; flight: FlightFile; basemap: Basemap } = $props();

	const player = setPlayer(new Player());
	let scene: SceneView;
	// The page is keyed by flight id, so this runs once per flight.
	const loadFlight = () => player.load(finalize(decodeFlight(flight)));
	loadFlight();

	$effect(() => {
		player.start();
		const mq = matchMedia('(prefers-color-scheme: dark)');
		const onTheme = () => player.themeVersion++;
		mq.addEventListener('change', onTheme);
		return () => {
			player.stop();
			mq.removeEventListener('change', onTheme);
		};
	});

	// Theme and settings: apply the chosen theme, rebuild canvases with its colours, remember the settings.
	$effect(() => {
		const th = player.settings.theme, root = document.documentElement;
		if (th === 'system') delete root.dataset.theme;
		else root.dataset.theme = th;
		untrack(() => player.themeVersion++);
	});
	$effect(() => saveSettings(player.settings));

	function onKey(e: KeyboardEvent) {
		if ((e.target as HTMLElement).closest('input,select,textarea,dialog')) return;
		if (e.code === 'Space') { e.preventDefault(); player.setPlaying(!player.playing); }
		else if (e.key === 'ArrowRight') { e.preventDefault(); player.step(1); }
		else if (e.key === 'ArrowLeft') { e.preventDefault(); player.step(-1); }
		else if (e.key === 'f' || e.key === 'F') scene.toggleFullscreen();
		else if (e.key === 'h' || e.key === 'H') player.overlays = !player.overlays;
		else if (e.key === 'c' || e.key === 'C') scene.recenter();
	}

	const r = $derived(player.replay);
	const source = $derived(r ? `${meta.date}. Node ${meta.node}, ${r.ups.length} uplinks heard, ${r.lost.length} lost, ${r.gatewayCount} gateways.` : '');
</script>

<svelte:window onkeydown={onKey} />

<div class="app">
	<header class="top">
		<div class="brand">
			<h1><a href={resolve('/')}>Flight inspector</a> <span class="sep">/</span> {meta.title}</h1>
			<p>{source}</p>
		</div>
	</header>

	<main class="layout">
		<SceneView bind:this={scene} {basemap} note={meta.note} />
		<Timeline />
		<Panel onFocusGateway={(id) => { player.follow = false; scene.focusGateway(id); }} />
	</main>
</div>

<style>
	.app { height: 100%; display: flex; flex-direction: column; }
	.top { display: flex; flex-wrap: wrap; gap: 12px 24px; align-items: center; justify-content: space-between; padding: 12px 18px; border-bottom: 1px solid var(--line); }
	.brand h1 { margin: 0; font: 700 22px/1.1 var(--font-c); letter-spacing: 0.01em; }
	.brand h1 a { color: inherit; text-decoration: none; }
	.brand h1 a:hover { color: var(--accent); }
	.brand .sep { color: var(--muted); font-weight: 500; }
	.brand p { margin: 2px 0 0; color: var(--muted); font-size: 13.5px; }
	.layout { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 340px; grid-template-rows: minmax(0, 1fr) auto; }
	@media (max-width: 900px) {
		.layout { display: flex; flex-direction: column; overflow: auto; }
	}
</style>
