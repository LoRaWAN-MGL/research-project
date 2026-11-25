<script lang="ts">
	import { getPlayer } from '#lib/player.svelte.ts';
	import { fmtDb, fmtKm, fmtT } from '#lib/style.ts';
	import { drawCursor, drawStatic, layout, nearestUplink, type TimelineLayout } from '#lib/timeline/timelineDraw.ts';
	import type { Uplink } from '#lib/data/types.ts';

	const player = getPlayer();
	const SPEEDS = [10, 30, 60, 120, 300];

	let canvas: HTMLCanvasElement;
	let size = $state({ w: 0, h: 0 });
	let bg = $state.raw<{ img: HTMLCanvasElement; lo: TimelineLayout; dpr: number } | null>(null);
	let tip = $state<{ x: number; y: number; u: Uplink } | null>(null);
	let dragging = false;

	$effect(() => {
		const ro = new ResizeObserver(() => {
			const r = canvas.getBoundingClientRect();
			size = { w: r.width, h: r.height };
		});
		ro.observe(canvas);
		return () => ro.disconnect();
	});

	// static layer: redraw on data, size, colour mode or theme change
	$effect(() => {
		const r = player.replay, { w, h } = size, colorBy = player.colorBy;
		void player.themeVersion;
		if (!r || !w || !h) return;
		const dpr = Math.min(devicePixelRatio, 2);
		canvas.width = Math.round(w * dpr);
		canvas.height = Math.round(h * dpr);
		const lo = layout(w, h, r);
		bg = { img: drawStatic(r, lo, dpr, colorBy), lo, dpr };
	});

	// cursor: every time t moves
	$effect(() => {
		const t = player.t;
		if (bg) drawCursor(canvas.getContext('2d')!, bg.img, bg.lo, bg.dpr, t);
	});

	function local(e: PointerEvent) {
		const r = canvas.getBoundingClientRect();
		return [e.clientX - r.left, e.clientY - r.top] as const;
	}
	function onDown(e: PointerEvent) {
		const r = player.replay;
		if (!bg || !r) return;
		dragging = true;
		canvas.setPointerCapture(e.pointerId);
		const [mx, my] = local(e);
		const u = nearestUplink(r, bg.lo, mx, my);
		player.seek(u ? u.t + 1 : bg.lo.tAt(mx));
	}
	function onMove(e: PointerEvent) {
		const r = player.replay;
		if (!bg || !r) return;
		const [mx, my] = local(e);
		if (dragging) { player.seek(bg.lo.tAt(mx)); tip = null; return; }
		const u = nearestUplink(r, bg.lo, mx, my);
		tip = u ? { x: bg.lo.x(u.t), y: bg.lo.laneTop + bg.lo.laneH * (u.sf! - 7), u } : null;
	}

	const r = $derived(player.replay);
</script>

<section class="timeline" aria-label="Timeline">
	<div class="tl-controls">
		<button class="play" aria-label={player.playing ? 'Pause' : 'Play'} onclick={() => player.setPlaying(!player.playing)}>
			<svg viewBox="0 0 16 16" aria-hidden="true">
				{#if player.playing}
					<rect x="3" y="2" width="3.5" height="12" fill="currentColor" /><rect x="9.5" y="2" width="3.5" height="12" fill="currentColor" />
				{:else}
					<path d="M4 2 L14 8 L4 14 Z" fill="currentColor" />
				{/if}
			</svg>
		</button>
		<button class="step" title="Previous uplink (←)" onclick={() => player.step(-1)}>Prev uplink</button>
		<button class="step" title="Next uplink (→)" onclick={() => player.step(1)}>Next uplink</button>
		<select class="mini" aria-label="Playback speed" bind:value={player.speed}>
			{#each SPEEDS as s (s)}<option value={s}>{s}×{s === 10 ? ' speed' : ''}</option>{/each}
		</select>
		{#if r}<span class="readout">{fmtT(player.t - r.t0)} of {fmtT(r.t1 - r.t0)}  {player.k} of {r.ups.length} uplinks</span>{/if}
	</div>
	<div class="wrap">
		<canvas bind:this={canvas} onpointerdown={onDown} onpointermove={onMove} onpointerup={() => (dragging = false)}
			onpointerleave={() => (tip = null)}></canvas>
		{#if tip && r}
			<div class="tip" style:left="{tip.x}px" style:top="{tip.y}px">
				SF{tip.u.sf}, T+{fmtT(tip.u.t - r.t0)}, {tip.u.rx.length} gateway{tip.u.rx.length === 1 ? '' : 's'}, best {fmtDb(tip.u.best, 'dBm')}{tip.u.maxD ? ', ' + fmtKm(tip.u.maxD) : ''}
			</div>
		{/if}
	</div>
</section>

<style>
	.timeline { grid-column: 1; grid-row: 2; border-top: 1px solid var(--line); background: var(--panel); padding: 8px 14px 10px; position: relative; }
	.tl-controls { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 4px; }
	.play { width: 38px; height: 38px; border-radius: 50%; border: none; background: var(--accent); color: var(--accent-ink); cursor: pointer; display: grid; place-items: center; }
	.play svg { width: 16px; height: 16px; }
	.step { border: 1px solid var(--line); background: var(--panel); border-radius: 8px; padding: 4px 9px; cursor: pointer; font-size: 13px; }
	.readout { font-family: var(--font-c); font-weight: 600; font-variant-numeric: tabular-nums; color: var(--muted); font-size: 14px; white-space: pre; }
	.wrap { position: relative; height: 178px; }
	canvas { width: 100%; height: 100%; display: block; cursor: pointer; touch-action: none; }
	.tip { position: absolute; pointer-events: none; background: var(--ink); color: var(--bg); font-size: 12.5px; padding: 5px 9px; border-radius: 8px; white-space: nowrap; transform: translate(-50%, -110%); z-index: 3; }
</style>
