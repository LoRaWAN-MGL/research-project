<script lang="ts">
	import { STANDARD_K } from '#lib/geo/projection.ts';
	import { DEFAULT_SETTINGS, getPlayer } from '#lib/player.svelte.ts';

	let { onClose, onTopDown, onFitGateways, onFarthest, onExport }: {
		onClose: () => void;
		onTopDown: () => void;
		/** Frames all gateways; without an aspect it uses theirs and returns it (width / height). */
		onFitGateways: (aspect?: number) => number;
		/** heightIn null: as on screen (the view's own aspect). */
		onExport: (widthIn: number, heightIn: number | null, dpi: number) => void;
		/** Jump to the farthest reception of the flight and show only it; returns a description. */
		onFarthest: () => string;
	} = $props();
	const player = getPlayer();
	const s = player.settings;

	const POPS = [10_000, 20_000, 50_000, 100_000, 250_000, 500_000, 1_000_000, 2_000_000, 5_000_000];
	const fmtPop = (n: number) => (n >= 1e6 ? `${n / 1e6} M` : `${n / 1e3} k`);
	let popIdx = $state(Math.max(0, POPS.findIndex((p) => p >= s.cityMinPop)));
	$effect(() => { s.cityMinPop = POPS[popIdx]; });

	// IEEE column widths: 3.5 in (single), 7.16 in (double). Height follows the chosen aspect.
	let width = $state(3.5);
	/** Height / width of the image; -1 = as on screen; 0 = from the gateways' spread (set by "Fit all gateways"). */
	let aspect = $state(-1);
	let fitAspect = $state(0.75);
	let dpi = $state(300);
	const hw = $derived(aspect || fitAspect);
	const px = $derived(aspect === -1 ? `${Math.round(width * dpi)} px wide, height as on screen` : `${Math.round(width * dpi)} × ${Math.round(width * hw * dpi)} px`);
	/** Tallest figure that fits an IEEE page's text block. */
	const MAX_HEIGHT_IN = 9;
	function fit() {
		if (aspect === -1) return onFitGateways(-1);
		if (aspect) return onFitGateways(1 / aspect);
		fitAspect = 1 / onFitGateways();
		if (width * fitAspect > MAX_HEIGHT_IN) {
			fitAspect = MAX_HEIGHT_IN / width; // too tall for the page: cap the height and fit to that
			onFitGateways(1 / fitAspect);
		}
	}

	let farthest = $state('');
	function showFarthest() {
		farthest = onFarthest();
		// the solo takes effect on the next frame; fit after it so only that gateway is framed
		requestAnimationFrame(() => requestAnimationFrame(fit));
	}

	function reset() {
		Object.assign(s, DEFAULT_SETTINGS, { annoBearing: { ...DEFAULT_SETTINGS.annoBearing } });
		popIdx = POPS.indexOf(DEFAULT_SETTINGS.cityMinPop);
	}
</script>

<div class="pane" role="dialog" aria-label="View settings">
	<header>
		<h2>Settings</h2>
		<button class="btn" type="button" onclick={reset}>Reset</button>
		<button class="btn" type="button" onclick={onClose} aria-label="Close settings">Close</button>
	</header>

	<section>
		<h3>Theme</h3>
		<div class="seg" role="group" aria-label="Theme">
			{#each [['system', 'System'], ['light', 'Light'], ['dark', 'Dark'], ['paper', 'Paper']] as [v, l] (v)}
				<button type="button" aria-pressed={s.theme === v} onclick={() => (s.theme = v as typeof s.theme)}>{l}</button>
			{/each}
		</div>
		<p class="note">Paper: white background, black ink, serif labels and colour-blind-safe colours for print.</p>
	</section>

	<section>
		<h3>Figure export</h3>
		<label class="row">Width
			<select class="mini" bind:value={width}>
				<option value={3.5}>Single column, 3.5 in</option>
				<option value={7.16}>Double column, 7.16 in</option>
			</select>
		</label>
		<label class="row">Aspect
			<select class="mini" bind:value={aspect}>
				<option value={-1}>As on screen</option>
				<option value={0.75}>4 : 3</option><option value={0.5625}>16 : 9</option>
				<option value={1}>1 : 1</option><option value={0.5}>2 : 1</option>
				<option value={0}>Fit gateways (tight)</option>
			</select>
		</label>
		<label class="row">Resolution
			<select class="mini" bind:value={dpi}><option value={300}>300 dpi</option><option value={600}>600 dpi</option></select>
		</label>
		<div class="row btns">
			<button class="btn" type="button" onclick={onTopDown}>Top-down view</button>
			<button class="btn" type="button" onclick={fit} title="Frame every gateway shown, for this export size">Fit all gateways</button>
			<button class="btn" type="button" onclick={showFarthest} title="Jump to the farthest reception of the flight and show only that link">Show farthest reception</button>
			<button class="btn primary" type="button" onclick={() => { if (!aspect) fit(); onExport(width, aspect === -1 ? null : width * hw, dpi); }}>Export PNG</button>
		</div>
		<p class="sub">Export applies (the screen stays as it is):</p>
		<label class="row"><input type="checkbox" bind:checked={s.exportPaper} /> Paper colours (white, serif, print-safe)</label>
		<label class="row"><input type="checkbox" bind:checked={s.exportNoFill} /> No horizon fill (rings stay)</label>
		<label class="row"><input type="checkbox" bind:checked={s.exportNoGrid} /> No latitude/longitude grid</label>
		<label class="row"><input type="checkbox" bind:checked={s.exportLegend} /> Legend of what is drawn</label>
		<label class="row"><input type="checkbox" bind:checked={s.exportLargeText} /> Larger text (×1.25)</label>
		<label class="row"><input type="checkbox" bind:checked={s.exportSmallMarkers} /> Smaller markers in print (×0.6)</label>
		{#if farthest}<p class="note"><b>{farthest}</b></p>{/if}
		<p class="note">{px}. “Fit all gateways” frames every gateway currently shown (with solo or the gateway filter applied) and the track, straight down, with 4 % padding. With aspect “Fit gateways” the image height follows their spread, so the crop is tight on all sides (height capped at 9 in, the IEEE text block). Labels and icons keep their screen size in print (13 px ≈ 10 pt). A scale bar and north arrow are added in top-down view, the only view where one scale holds across the image.</p>
	</section>

	<section>
		<h3>Cities</h3>
		<label class="row">Min. population <b>{fmtPop(POPS[popIdx])}</b>
			<input type="range" min="0" max={POPS.length - 1} step="1" bind:value={popIdx} />
		</label>
		<label class="row"><input type="checkbox" bind:checked={s.cityZoom} /> Fewer towns when zoomed out</label>
	</section>

	<section>
		<h3>Sizes</h3>
		<label class="row">Labels <b>×{s.labelScale.toFixed(2)}</b>
			<input type="range" min="0.6" max="2.5" step="0.05" bind:value={s.labelScale} /></label>
		<label class="row">Icons <b>×{s.iconScale.toFixed(2)}</b>
			<input type="range" min="0.4" max="3" step="0.05" bind:value={s.iconScale} /></label>

	</section>

	<section>
		<h3>Flight line and ground track</h3>
		<label class="row"><input type="checkbox" bind:checked={s.showFlightLine} /> Flight line (at altitude, solid)</label>
		<label class="row">Width <b>{s.pathWidth} px</b>
			<input type="range" min="1" max="10" step="0.5" bind:value={s.pathWidth} /></label>
		<label class="row"><input type="checkbox" bind:checked={s.showGroundTrack} /> Ground track (on the map, dashed)</label>
		<label class="row">Width <b>{s.trackWidth} px</b>
			<input type="range" min="1" max="10" step="0.5" bind:value={s.trackWidth} /></label>
		<label class="row">Solo link width <b>{s.linkWidth} px</b>
			<input type="range" min="1" max="10" step="0.5" bind:value={s.linkWidth} /></label>
		<p class="note">Seen from straight above (2D, top-down) the two lie on top of each other; hide one to show only the other.</p>
	</section>

	<section>
		<h3>Radio horizon</h3>
		<label class="row">Receiver height <b>{s.rxHeightM} m</b>
			<input type="range" min="0" max="100" step="1" bind:value={s.rxHeightM} /></label>
		<label class="row">Refraction k
			<select class="mini" bind:value={s.kFactor}>
				<option value={1}>1 (geometric)</option>
				<option value={STANDARD_K}>4/3 (standard atmosphere)</option>
			</select>
		</label>
		<label class="row">Fill opacity <b>{Math.round(s.horizonOpacity * 100)} %</b>
			<input type="range" min="0" max="0.5" step="0.01" bind:value={s.horizonOpacity} /></label>
		<label class="row"><input type="checkbox" bind:checked={s.horizonMax} /> Widest horizon so far (dashed)</label>
		<label class="row"><input type="checkbox" bind:checked={s.annotate} /> Label the circles (drag a label to move it)</label>
	</section>

	<section>
		<h3>Gateways and links</h3>
		<label class="row">Show gateways
			<select class="mini" bind:value={s.gateways}>
				<option value="all">All in the flight file</option>
				<option value="heard">Heard during the flight</option>
				<option value="reached">Reached so far</option>
			</select>
		</label>
		<label class="row">“Recent” links window <b>{s.recentMin} min</b>
			<input type="range" min="1" max="30" step="1" bind:value={s.recentMin} /></label>
	</section>

	<section>
		<h3>Map layers</h3>
		<label class="row"><input type="checkbox" bind:checked={s.showCoast} /> Coastline</label>
		<label class="row"><input type="checkbox" bind:checked={s.showBorders} /> Borders</label>
		<label class="row"><input type="checkbox" bind:checked={s.showLakes} /> Lakes</label>
		<label class="row"><input type="checkbox" bind:checked={s.showGrid} /> Latitude/longitude grid</label>
	</section>
</div>

<style>
	.pane { position: absolute; right: 12px; top: 12px; width: 310px; max-width: calc(100% - 24px); max-height: calc(100% - 24px); overflow: auto; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px; z-index: 3; font-size: 13.5px; }
	header { display: flex; gap: 6px; align-items: center; }
	header h2 { flex: 1; margin: 0; font: 700 17px/1.2 var(--font-c); }
	header .btn { padding: 3px 10px; font-size: 13px; }
	section { border-top: 1px solid var(--line); margin-top: 10px; padding-top: 8px; }
	h3 { margin: 0 0 6px; font: 600 14px/1.2 var(--font-c); color: var(--muted); }
	.row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 5px 0; }
	.row b { margin-left: auto; font-family: var(--font-c); font-variant-numeric: tabular-nums; }
	.row input[type='range'] { width: 100%; accent-color: var(--accent); }
	.row select { margin-left: auto; }
	.btns { justify-content: flex-end; }
	.btns .btn { padding: 4px 12px; font-size: 13px; }
	.seg { display: flex; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
	.seg button { flex: 1; border: none; background: transparent; padding: 5px 0; cursor: pointer; font-size: 13px; }
	.seg button[aria-pressed='true'] { background: var(--accent); color: var(--accent-ink); }
	.note { font-size: 12px; }
	.sub { margin: 8px 0 2px; font-size: 12.5px; color: var(--muted); }
</style>
