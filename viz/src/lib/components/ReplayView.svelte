<script lang="ts">
	import { resolve } from '$app/paths';
	import { decodeFlight, emptyDataset, finalize, type Dataset } from '#lib/data/finalize.ts';
	import { classify, parseGateways, parseTrack, parseUplinks, type AltUnit, type FileKind } from '#lib/data/parsers.ts';
	import type { FlightFile, FlightMeta } from '#lib/data/types.ts';
	import { Player, setPlayer } from '#lib/player.svelte.ts';
	import type { Basemap } from '#lib/scene/basemap.ts';
	import HelpDialog from './HelpDialog.svelte';
	import Panel from './Panel.svelte';
	import SceneView from './SceneView.svelte';
	import Timeline from './Timeline.svelte';

	let { meta, flight, basemap }: { meta: FlightMeta; flight: FlightFile; basemap: Basemap } = $props();

	const player = setPlayer(new Player());
	let dataset = $state.raw<Dataset>(emptyDataset());
	/** True while showing the bundled flight, false after the user loads their own files. */
	let isFlight = $state(true);
	let altUnit = $state<AltUnit>('auto');
	let toastMsg = $state('');
	let toastTimer: ReturnType<typeof setTimeout> | undefined;
	let dragDepth = $state(0);
	let help: HelpDialog;
	let scene: SceneView;

	function toast(msg: string, ms = 4200) {
		toastMsg = msg;
		clearTimeout(toastTimer);
		toastTimer = setTimeout(() => (toastMsg = ''), ms);
	}

	function show(ds: Dataset, flightData: boolean) {
		const replay = finalize(ds);
		dataset = ds;
		isFlight = flightData;
		player.load(replay, flightData && !player.reduceMotion);
	}

	function loadBundled() {
		show(decodeFlight(flight), true);
	}
	loadBundled();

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

	async function loadFiles(files: File[], forced?: FileKind) {
		// the first own file replaces the bundled flight; later files add to it
		const ds: Dataset = isFlight ? emptyDataset() : { ...dataset, ups: [...dataset.ups], gws: new Map(dataset.gws) };
		const msgs: string[] = [];
		for (const f of files) {
			try {
				const text = await f.text();
				const kind = forced ?? classify(text);
				if (kind === 'track') {
					ds.track = parseTrack(text, f.name, { altUnit, baseTime: ds.ups[0]?.t, warn: (m) => msgs.push(m) });
					ds.trackFromFile = true;
					msgs.push(`${f.name}: ${ds.track.length} track points`);
				} else if (kind === 'ups') {
					const { ups, gwsFound } = parseUplinks(text, f.name);
					ds.ups.push(...ups);
					for (const g of gwsFound) if (!ds.gws.has(g.id)) ds.gws.set(g.id, g);
					msgs.push(`${f.name}: ${ups.length} uplinks`);
				} else {
					for (const g of parseGateways(text, f.name)) ds.gws.set(g.id, g);
					msgs.push(`${f.name}: gateways loaded`);
				}
			} catch (err) {
				msgs.push(`${f.name}: ${(err as Error).message}`);
			}
		}
		if (!ds.track.length && !ds.ups.length) {
			toast(msgs.join('  ') + '  Load a flight track or uplinks to start.');
			return;
		}
		try {
			show(ds, false);
		} catch (err) {
			toast('Could not combine the files: ' + (err as Error).message);
			return;
		}
		if (!ds.ups.length) msgs.push('No uplinks yet. Load your uplink export next.');
		toast(msgs.join('  '), 6000);
	}

	function fromInput(kind: FileKind) {
		return (e: Event) => {
			const input = e.currentTarget as HTMLInputElement;
			loadFiles([...(input.files ?? [])], kind);
			input.value = '';
		};
	}

	function onKey(e: KeyboardEvent) {
		if ((e.target as HTMLElement).closest('input,select,textarea,dialog')) return;
		if (e.code === 'Space') { e.preventDefault(); player.setPlaying(!player.playing); }
		else if (e.key === 'ArrowRight') { e.preventDefault(); player.step(1); }
		else if (e.key === 'ArrowLeft') { e.preventDefault(); player.step(-1); }
	}

	const r = $derived(player.replay);
	const source = $derived.by(() => {
		if (!r) return '';
		if (isFlight) return `${meta.date}. Node ${meta.node}, ${r.ups.length} uplinks heard, ${r.lost.length} lost, ${r.gatewayCount} gateways.`;
		const reached = [...r.gws.values()].filter((g) => g.total).length;
		return `${r.posSource === 'payload' ? 'Positions from device GPS (load a flight track to replace). ' : ''}${r.track.length} track points, ${r.ups.length} uplinks, ${reached} gateways on the map.`;
	});
</script>

<svelte:window
	onkeydown={onKey}
	ondragenter={(e) => { e.preventDefault(); dragDepth++; }}
	ondragleave={() => (dragDepth = Math.max(0, dragDepth - 1))}
	ondragover={(e) => e.preventDefault()}
	ondrop={(e) => {
		e.preventDefault();
		dragDepth = 0;
		if (e.dataTransfer?.files.length) loadFiles([...e.dataTransfer.files]);
	}}
/>

<div class="app">
	<header class="top">
		<div class="brand">
			<h1><a href={resolve('/')}>Balloon uplink replay</a> <span class="sep">/</span> {isFlight ? meta.title : 'Your files'}</h1>
			<p>{source}</p>
		</div>
		<div class="loaders">
			<label class="btn file">Flight track <span class="count">{isFlight ? '' : dataset.track.length ? dataset.track.length + ' pts' : ''}</span>
				<input type="file" accept=".kml,.csv,.json,.txt,.tsv" onchange={fromInput('track')} /></label>
			<select class="mini" bind:value={altUnit} aria-label="Track altitude unit" title="Track altitude unit">
				<option value="auto">Altitude: auto</option><option value="m">metres</option><option value="ft">feet</option><option value="hft">100 ft (AeroAPI)</option>
			</select>
			<label class="btn file">Uplinks <span class="count">{isFlight ? '' : r?.ups.length || ''}</span>
				<input type="file" accept=".json,.ndjson,.jsonl,.csv,.txt,.tsv" multiple onchange={fromInput('ups')} /></label>
			<label class="btn file">Gateways <span class="count">{isFlight ? '' : dataset.gws.size || ''}</span>
				<input type="file" accept=".json,.csv,.txt,.tsv" onchange={fromInput('gws')} /></label>
			<button class="btn" type="button" onclick={() => help.open()}>File formats</button>
			{#if !isFlight}<button class="btn" type="button" onclick={loadBundled}>Back to flight data</button>{/if}
		</div>
	</header>

	<main class="layout">
		<SceneView bind:this={scene} {basemap} note={isFlight ? meta.note : undefined} />
		<Timeline />
		<Panel onFocusGateway={(id) => { player.follow = false; scene.focusGateway(id); }} />
	</main>
</div>

<HelpDialog bind:this={help} />
{#if toastMsg}<div class="toast" role="status">{toastMsg}</div>{/if}
{#if dragDepth > 0}<div class="drop">Drop flight, uplink or gateway files</div>{/if}

<style>
	.app { height: 100%; display: flex; flex-direction: column; }
	.top { display: flex; flex-wrap: wrap; gap: 12px 24px; align-items: center; justify-content: space-between; padding: 12px 18px; border-bottom: 1px solid var(--line); }
	.brand h1 { margin: 0; font: 700 22px/1.1 var(--font-c); letter-spacing: 0.01em; }
	.brand h1 a { color: inherit; text-decoration: none; }
	.brand h1 a:hover { color: var(--accent); }
	.brand .sep { color: var(--muted); font-weight: 500; }
	.brand p { margin: 2px 0 0; color: var(--muted); font-size: 13.5px; }
	.loaders { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
	.btn.file { position: relative; }
	.btn.file input { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
	.btn.file:focus-within { outline: 2px solid var(--accent); outline-offset: 2px; }
	.btn .count { font-family: var(--font-c); color: var(--muted); font-weight: 600; }
	.layout { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 1fr) 340px; grid-template-rows: minmax(0, 1fr) auto; }
	.toast { position: fixed; left: 50%; bottom: calc(20px + env(safe-area-inset-bottom, 0px)); transform: translateX(-50%); background: var(--ink); color: var(--bg); padding: 9px 16px; border-radius: 10px; font-size: 14px; max-width: 90vw; z-index: 10; }
	.drop { position: fixed; inset: 0; display: grid; place-items: center; background: color-mix(in srgb, var(--bg) 80%, transparent); z-index: 9; font: 700 24px var(--font-c); border: 3px dashed var(--accent); pointer-events: none; }
	@media (max-width: 900px) {
		.layout { display: flex; flex-direction: column; overflow: auto; }
	}
</style>
