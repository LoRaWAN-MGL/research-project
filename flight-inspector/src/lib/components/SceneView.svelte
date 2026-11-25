<script lang="ts">
	import { onMount } from 'svelte';
	import { getPlayer } from '#lib/player.svelte.ts';
	import type { Basemap } from '#lib/scene/basemap.ts';
	import { ReplayScene } from '#lib/scene/ReplayScene.ts';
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

	/** Save the current view as a print-ready PNG (IEEE column width at the given dpi). */
	function exportFigure(widthIn: number, heightIn: number, dpi: number) {
		if (!scene) return;
		const url = scene.exportPng(Math.round(widthIn * dpi), Math.round(heightIn * dpi), dpi / 96, step);
		const a = document.createElement('a');
		const r = player.replay, tt = r ? Math.round((player.t - r.t0) / 60_000) : 0;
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
			playing: player.playing, speed: player.speed, reduceMotion: player.reduceMotion, s: player.settings
		});
		const off = player.onFrame(() => {
			if (failed) return;
			try {
				step();
				s.render();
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
		const r = player.replay, exag = player.exag;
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
</script>

<section class="stage" bind:this={stage} aria-label="3D flight view">
	<canvas bind:this={canvas}></canvas>
	{#if player.overlays}
	<Hud />
	<div class="viewctl">
		<div class="row btns">
			<button class="btn" type="button" onclick={toggleFullscreen} title="Full screen (F)">{fullscreen ? 'Exit full screen' : 'Full screen'}</button>
			<button class="btn" type="button" onclick={() => (player.overlays = false)} title="Hide overlays for a screenshot (H)">Hide UI</button>
			<button class="btn" type="button" onclick={() => (settingsOpen = true)}>Settings</button>
		</div>
		<div class="row">
			<label for="exag">Height ×{player.exag}</label>
			<input type="range" id="exag" min="1" max="10" step="0.5" bind:value={player.exag} />
		</div>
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
		<div class="row legend" aria-label="Ground track colours">
			<span><i style="background: var(--scene-ascent)"></i>Ascent</span>
			<span><i style="background: var(--scene-descent)"></i>Descent</span>
		</div>
	</div>
	{#if settingsOpen}<SettingsPane onClose={() => (settingsOpen = false)} onTopDown={() => scene?.topDown()} onExport={exportFigure} />{/if}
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
	.btns { padding: 3px; gap: 4px; background: none; border: none; }
	.btns .btn { padding: 4px 12px; font-size: 13px; }
	.recenter { position: absolute; left: 50%; bottom: 44px; transform: translateX(-50%); }
	/* invisible corner target to bring the UI back without a keyboard */
	.show-ui { position: absolute; right: 0; top: 0; width: 40px; height: 40px; opacity: 0; border: none; background: none; cursor: pointer; }
	.stage:fullscreen { min-height: 0; height: 100vh; width: 100vw; }
	.legend { gap: 12px; color: var(--muted); }
	.legend span { display: inline-flex; align-items: center; gap: 6px; }
	.legend i { width: 16px; height: 3px; border-radius: 2px; }
	.gl-err { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); max-width: 80%; background: var(--panel); border: 1px solid var(--accent); border-radius: 12px; padding: 12px 16px; font-size: 14px; text-align: center; }
	.note-flag { position: absolute; left: 14px; right: 14px; bottom: 12px; width: fit-content; font-size: 12.5px; color: var(--muted); background: color-mix(in srgb, var(--panel) 80%, transparent); padding: 3px 10px; border-radius: 999px; border: 1px dashed var(--line); }
	@media (max-width: 900px) {
		.stage { height: 62vh; flex: none; }
		input[type='range'] { width: 80px; }
	}
</style>
