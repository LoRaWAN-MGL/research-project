<script lang="ts">
	import { onMount } from 'svelte';
	import { getPlayer } from '#lib/player.svelte.ts';
	import type { Basemap } from '#lib/scene/basemap.ts';
	import { ReplayScene, screenPos, type Annotation } from '#lib/scene/ReplayScene.ts';
	import Hud from './Hud.svelte';
	import SettingsPane from './SettingsPane.svelte';

	let { basemap, note }: { basemap: Basemap; note?: string } = $props();
	const player = getPlayer();

	let canvas: HTMLCanvasElement;
	let stage: HTMLElement;
	let scene = $state.raw<ReplayScene | null>(null);
	let glError = $state('');
	let fullscreen = $state(false);
	let lost = $state(false);
	let settingsOpen = $state(false);
	let step: () => void = () => {};

	// --- circle labels: positioned each frame; dragging slides a label along its circle
	type Placed = { a: Annotation; x: number; y: number; clamped: boolean };
	let placed = $state.raw<Placed[]>([]);
	let dragging: Annotation['id'] | null = null;
	function placeAnnotations(s: ReplayScene) {
		const w = stage.clientWidth, h = stage.clientHeight;
		const next = s.annotations.map((a) => ({ a, ...screenPos(a.pos, s.camera, w, h, 90, 16) }));
		if (next.length || placed.length) placed = next;
	}
	function dragMove(e: PointerEvent, a: Annotation) {
		if (dragging !== a.id || !scene || a.id === 'link') return;
		const r = canvas.getBoundingClientRect();
		const ll = scene.groundLatLon(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
		if (ll) player.settings.annoBearing[a.id] = Math.round(ReplayScene.bearingDeg(a, ll[0], ll[1]));
	}

	/** Jump to the farthest reception of the flight and show only that link (for figures). */
	function showFarthest(): string {
		const f = scene?.farthestReception();
		if (!f) return 'No reception with a known gateway location.';
		player.setPlaying(false);
		player.seek(f.t + 1);
		player.solo = f.gw;
		player.trail = 'latest';
		// put the ring's label just beside the gateway, where the reception ends, so it is in the figure
		player.settings.annoBearing.reach = Math.round((f.bearingDeg + 6) % 360);
		return `Farthest reception: ${f.gw}, ${f.km.toFixed(1)} km (ground), SF${f.sf ?? '?'}, ${new Date(f.t).toISOString().slice(11, 19)} UTC`;
	}

	/** Save the current view as a print-ready PNG (IEEE column width at the given dpi). */
	function exportFigure(widthIn: number, heightIn: number | null, dpi: number) {
		const r = player.replay;
		if (!scene || !r) return;
		// "as on screen": the view's own aspect, capped at a 9 in tall figure
		heightIn ??= Math.min(9, (widthIn * stage.clientHeight) / stage.clientWidth);
		const S = player.settings;
		// Figure-friendly overrides for this one image; the screen keeps its own settings and theme.
		const ov = { ...S };
		if (S.exportNoFill) ov.horizonOpacity = 0;
		if (S.exportNoGrid) ov.showGrid = false;
		if (S.exportLargeText) ov.labelScale = S.labelScale * 1.25;
		if (S.exportSmallMarkers) ov.iconScale = S.iconScale * 0.6;
		const exportStep = () => scene!.update(player.t, {
			colorBy: player.colorBy, trail: player.trail, labels: player.labels, follow: false,
			cities: player.cities, horizon: player.horizon,
			playing: false, speed: player.speed, reduceMotion: true, s: ov, solo: player.solo
		});
		const root = document.documentElement, theme = root.dataset.theme, exag = player.flat ? 0.001 : player.exag;
		const paper = S.exportPaper && theme !== 'paper';
		let url: string;
		try {
			if (paper) { root.dataset.theme = 'paper'; scene.build(r, exag, true); }
			url = scene.exportPng(Math.round(widthIn * dpi), Math.round(heightIn * dpi), dpi / 96, exportStep, { legend: S.exportLegend });
		} finally {
			if (paper) {
				if (theme) root.dataset.theme = theme; else delete root.dataset.theme;
				scene.build(r, exag, true);
			}
		}
		const a = document.createElement('a');
		const tt = Math.round((player.t - r.t0) / 60_000);
		a.href = url;
		a.download = `flight-T+${tt}min-${widthIn}in-${dpi}dpi.png`;
		a.click();
	}

	export function focusGateway(id: string) {
		scene?.focusGateway(id);
	}
	export function recenter() {
		scene?.recenter();
	}
	export function toggleFullscreen() {
		if (document.fullscreenElement) document.exitFullscreen();
		else stage.requestFullscreen?.().catch((err) => console.warn('Full screen refused:', err));
	}

	onMount(() => {
		let s: ReplayScene;
		try {
			s = new ReplayScene(canvas, basemap, (lost) => {
				glError = lost ? 'The graphics context was lost. It will come back automatically, or reload the page.' : '';
			});
		} catch (err) {
			console.error(err);
			glError = 'Your browser couldn’t start WebGL, so the 3D view is unavailable. The timeline and tables still work.';
			return;
		}
		scene = s;
		// handle for poking at the scene from the dev tools console
		if (import.meta.env.DEV) (window as unknown as { __scene: ReplayScene }).__scene = s;
		const onFs = () => (fullscreen = document.fullscreenElement === stage);
		document.addEventListener('fullscreenchange', onFs);
		const ro = new ResizeObserver(() => s.resize(stage.clientWidth, stage.clientHeight));
		ro.observe(stage);
		let failed = false;
		step = () => s.update(player.t, {
			colorBy: player.colorBy, trail: player.trail, labels: player.labels, follow: player.follow,
			cities: player.cities, horizon: player.horizon,
			playing: player.playing, speed: player.speed, reduceMotion: player.reduceMotion, s: player.settings,
			solo: player.solo
		});
		const off = player.onFrame(() => {
			if (failed) return;
			try {
				step();
				s.render();
				placeAnnotations(s);
				const out = s.outOfView;
				if (out !== lost) lost = out;
			} catch (err) {
				failed = true;
				console.error(err);
				glError = `The 3D view hit an error: ${(err as Error).message}. Reload the page to try again.`;
			}
		});
		return () => {
			off();
			ro.disconnect();
			document.removeEventListener('fullscreenchange', onFs);
			s.dispose();
			scene = null;
		};
	});

	// Rebuild static geometry when the data, height exaggeration or theme changes. Keep the
	// camera unless it is a different replay.
	let builtFor: unknown = null;
	$effect(() => {
		// 2D map: heights flattened onto the map plane (not exactly 0, which would make lines degenerate)
		const r = player.replay, exag = player.flat ? 0.001 : player.exag;
		void player.themeVersion;
		if (!scene || !r) return;
		try {
			scene.build(r, exag, builtFor === r);
			builtFor = r;
		} catch (err) {
			console.error(err);
			glError = `The 3D view could not be built: ${(err as Error).message}`;
		}
	});
	$effect(() => scene?.setFlat(player.flat));
</script>

<section class="stage" bind:this={stage} aria-label="3D flight view">
	<canvas bind:this={canvas}></canvas>
	{#if player.settings.annotate}
		{#each placed as p (p.a.id)}
			<button type="button" class="anno" class:clamped={p.clamped} class:fixed={p.a.id === 'link'} style:left="{p.x}px" style:top="{p.y}px"
				title={p.a.id === 'link' ? 'Ground distance of this reception' : 'Drag along the circle to move this label'}
				onpointerdown={(e) => { dragging = p.a.id; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); }}
				onpointermove={(e) => dragMove(e, p.a)}
				onpointerup={() => (dragging = null)}
				onpointercancel={() => (dragging = null)}>{p.a.text}</button>
		{/each}
	{/if}
	{#if player.overlays}
	{#if player.hud}<Hud />{/if}
	<div class="viewctl">
		<div class="row btns">
			<button class="btn" type="button" onclick={toggleFullscreen} title="Full screen (F)">{fullscreen ? 'Exit full screen' : 'Full screen'}</button>
			<button class="btn" type="button" onclick={() => (player.overlays = false)} title="Hide overlays for a screenshot (H)">Hide UI</button>
			<button class="btn" type="button" onclick={() => (settingsOpen = true)}>Settings</button>
		</div>
		<div class="row seg" role="group" aria-label="Map view">
			<button type="button" aria-pressed={!player.flat} onclick={() => (player.flat = false)}>3D</button>
			<button type="button" aria-pressed={player.flat} onclick={() => (player.flat = true)}>2D map</button>
		</div>
		<div class="row"><label><input type="checkbox" bind:checked={player.hud} /> Flight data</label></div>
		{#if !player.flat}
		<div class="row">
			<label for="exag">Height ×{player.exag}</label>
			<input type="range" id="exag" min="1" max="10" step="0.5" bind:value={player.exag} />
		</div>
		{/if}
		<div class="row">
			<label for="trail">Links</label>
			<select class="mini" id="trail" bind:value={player.trail}>
				<option value="latest">Latest uplink</option><option value="recent">Last {player.settings.recentMin} min</option><option value="all">Whole flight so far</option>
			</select>
		</div>
		<div class="row"><label><input type="checkbox" bind:checked={player.follow} /> Follow balloon</label></div>
		<div class="row"><label><input type="checkbox" bind:checked={player.labels} /> Gateway names</label></div>
		<div class="row"><label><input type="checkbox" bind:checked={player.cities} /> City names</label></div>
		<div class="row"><label><input type="checkbox" bind:checked={player.horizon} /> Radio horizon</label></div>
		<div class="row legend" aria-label="Line styles">
			<span><i style="background: var(--scene-path)"></i>Flight line</span>
			<span>Ground track <i class="dash" style="--c: var(--scene-ascent)"></i>ascent <i class="dash" style="--c: var(--scene-descent)"></i>descent</span>
		</div>
		<div class="row"><label><input type="checkbox" bind:checked={player.settings.showFlightLine} /> Flight line</label>
			<label><input type="checkbox" bind:checked={player.settings.showGroundTrack} /> Ground track</label></div>
	</div>
	{#if settingsOpen}<SettingsPane onClose={() => (settingsOpen = false)} onTopDown={() => scene?.topDown()} onFitGateways={(a) => scene?.fitGateways(a === -1 ? stage.clientWidth / stage.clientHeight : a) ?? a ?? 1} onFarthest={showFarthest} onExport={exportFigure} />{/if}
	{#if lost}<button class="btn primary recenter" type="button" onclick={recenter} title="Back to the flight (C)">Re-centre on flight</button>{/if}
	{#if note}<div class="note-flag">{note}</div>{/if}
	{:else}
	<button class="show-ui" type="button" onclick={() => (player.overlays = true)} title="Show controls (H)" aria-label="Show controls"></button>
	{/if}
	{#if glError}<div class="gl-err" role="alert">{glError}</div>{/if}
</section>

<style>
	.stage { position: relative; grid-column: 1; grid-row: 1; min-height: 320px; background: var(--scene-bg); overflow: hidden; }
	canvas { display: block; width: 100%; height: 100%; touch-action: none; }
	.viewctl { position: absolute; right: 12px; top: 12px; display: flex; flex-direction: column; gap: 8px; align-items: flex-end; }
	.row { display: flex; gap: 6px; align-items: center; background: color-mix(in srgb, var(--panel) 86%, transparent); border: 1px solid var(--line); border-radius: 10px; padding: 5px 10px; font-size: 13px; }
	input[type='range'] { width: 110px; accent-color: var(--accent); }
	.seg { padding: 0; overflow: hidden; gap: 0; }
	.seg button { border: none; background: transparent; padding: 5px 12px; cursor: pointer; font-size: 13px; }
	.seg button[aria-pressed='true'] { background: var(--accent); color: var(--accent-ink); }
	.anno { position: absolute; transform: translate(-50%, -50%); z-index: 2; font: 600 12.5px/1.2 var(--font-c); color: var(--ink);
		background: color-mix(in srgb, var(--panel) 85%, transparent); border: 1px solid var(--line); border-radius: 6px; padding: 2px 7px;
		cursor: grab; touch-action: none; white-space: nowrap; }
	.anno:active { cursor: grabbing; }
	.anno.fixed { cursor: default; }
	.anno.clamped { border-style: dashed; opacity: 0.85; }
	.btns { padding: 3px; gap: 4px; background: none; border: none; }
	.btns .btn { padding: 4px 12px; font-size: 13px; }
	.recenter { position: absolute; left: 50%; bottom: 44px; transform: translateX(-50%); }
	/* invisible corner target to bring the UI back without a keyboard */
	.show-ui { position: absolute; right: 0; top: 0; width: 40px; height: 40px; opacity: 0; border: none; background: none; cursor: pointer; }
	.stage:fullscreen { min-height: 0; height: 100vh; width: 100vw; }
	.legend { gap: 12px; color: var(--muted); }
	.legend span { display: inline-flex; align-items: center; gap: 6px; }
	.legend i { width: 16px; height: 3px; border-radius: 2px; }
	.legend i.dash { background: repeating-linear-gradient(90deg, var(--c) 0 5px, transparent 5px 8px); }
	.gl-err { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); max-width: 80%; background: var(--panel); border: 1px solid var(--accent); border-radius: 12px; padding: 12px 16px; font-size: 14px; text-align: center; }
	.note-flag { position: absolute; left: 14px; right: 14px; bottom: 12px; width: fit-content; font-size: 12.5px; color: var(--muted); background: color-mix(in srgb, var(--panel) 80%, transparent); padding: 3px 10px; border-radius: 999px; border: 1px dashed var(--line); }
	@media (max-width: 900px) {
		.stage { height: 62vh; flex: none; }
		input[type='range'] { width: 80px; }
	}
</style>
