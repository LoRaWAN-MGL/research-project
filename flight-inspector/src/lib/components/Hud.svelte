<script lang="ts">
	import { trackAt } from '#lib/data/search.ts';
	import { radioHorizonKm } from '#lib/geo/projection.ts';
	import { getPlayer } from '#lib/player.svelte.ts';
	import { fmtAlt, fmtDb, fmtKm, fmtT, SF_COL } from '#lib/style.ts';

	const player = getPlayer();
	const r = $derived(player.replay);
	const pos = $derived(r ? trackAt(r.track, player.t) : null);
	const u = $derived(player.last);
	const placed = $derived(u && r ? u.rx.filter((x) => r.gws.has(x.gw)).length : 0);
</script>

<div class="hud" aria-live="off">
	<div class="clock">T+{fmtT(r ? player.t - r.t0 : 0)}</div>
	<div class="utc">{new Date(player.t).toISOString().slice(0, 19).replace('T', ' ')} UTC</div>
	<dl>
		<dt>Altitude</dt><dd>{pos ? fmtAlt(pos.alt) : 'n/a'}</dd>
		<dt>Radio horizon</dt><dd>{pos ? fmtKm(radioHorizonKm(pos.alt, player.settings.rxHeightM, player.settings.kFactor)) : 'n/a'}</dd>
		<dt>Last uplink</dt>
		<dd>
			{#if u}<span class="sfchip" style:background={SF_COL[u.sf ?? 0] ?? '#999'}>SF{u.sf ?? '?'}</span>
				{Math.round((player.t - u.t) / 1000)}s ago{:else}none yet{/if}
		</dd>
		<dt>Gateways hit</dt><dd>{u ? (placed === u.rx.length ? u.rx.length : `${u.rx.length} (${placed} on map)`) : 0}</dd>
		<dt>Best RSSI</dt><dd>{fmtDb(u?.best, 'dBm')}</dd>
		<dt>Best SNR</dt><dd>{fmtDb(u?.bestSnr, 'dB')}</dd>
		<dt>Furthest gateway</dt><dd>{u ? fmtKm(u.maxD) : 'n/a'}</dd>
	</dl>
</div>

<style>
	.hud { position: absolute; left: 14px; top: 12px; background: color-mix(in srgb, var(--panel) 86%, transparent); backdrop-filter: blur(6px); border: 1px solid var(--line); border-radius: 12px; padding: 10px 14px; min-width: 210px; pointer-events: none; }
	.clock { font: 700 28px/1 var(--font-c); font-variant-numeric: tabular-nums; }
	.utc { color: var(--muted); font-size: 12.5px; margin-top: 2px; }
	dl { display: grid; grid-template-columns: auto auto; gap: 2px 14px; margin: 10px 0 0; font-size: 13.5px; }
	dt { color: var(--muted); }
	dd { margin: 0; text-align: right; font-family: var(--font-c); font-weight: 600; font-size: 15px; font-variant-numeric: tabular-nums; }
	@media (max-width: 900px) {
		.hud { min-width: 0; padding: 8px 10px; }
		.clock { font-size: 22px; }
		dl { font-size: 12.5px; }
	}
</style>
