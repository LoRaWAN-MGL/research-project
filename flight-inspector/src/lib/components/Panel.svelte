<script lang="ts">
	import { upperBound } from '#lib/data/search.ts';
	import { getPlayer } from '#lib/player.svelte.ts';
	import { gatewayRgb } from '#lib/scene/ReplayScene.ts';
	import { fmtDb, fmtKm, minus, RAMP, RANGE, rgbCss, SF_COL, SFS, type ColorBy } from '#lib/style.ts';

	let { onFocusGateway }: { onFocusGateway: (id: string) => void } = $props();
	const player = getPlayer();
	const r = $derived(player.replay);

	const MODES: { c: ColorBy; label: string }[] = [{ c: 'rssi', label: 'RSSI' }, { c: 'snr', label: 'SNR' }, { c: 'sf', label: 'SF' }];

	// whole-flight stats per SF
	const sfRows = $derived.by(() => {
		if (!r) return [];
		return SFS.flatMap((sf) => {
			const us = r.ups.filter((u) => u.sf === sf);
			if (!us.length) return [];
			return [{
				sf,
				heard: us.length,
				lost: r.lost.filter((x) => x.sf === sf).length,
				avg: us.reduce((s, u) => s + u.rx.length, 0) / us.length,
				best: Math.max(...us.map((u) => u.best ?? -999)),
				maxD: Math.max(0, ...us.map((u) => u.maxD ?? 0))
			}];
		});
	});

	const reached = $derived(r ? [...r.gws.values()].filter((g) => g.total).sort((a, b) => b.total - a.total) : []);
	// throttled: the list only needs a few updates per second
	const active = $derived(player.activeAt(player.panelT));
	const currentSf = $derived.by(() => {
		const ups = r?.ups;
		if (!ups) return null;
		const k = upperBound(ups, player.panelT);
		return k ? ups[k - 1].sf : null;
	});
	const idleColor = $derived((void player.themeVersion, getComputedStyle(document.documentElement).getPropertyValue('--gw-idle').trim()));
</script>

<aside class="panel">
	<h2>Colour links by</h2>
	<div class="seg" role="group" aria-label="Colour links by">
		{#each MODES as m (m.c)}
			<button type="button" aria-pressed={player.colorBy === m.c} onclick={() => (player.colorBy = m.c)}>{m.label}</button>
		{/each}
	</div>
	<div class="legend">
		{#if player.colorBy === 'sf'}
			<div class="chips">{#each SFS as s (s)}<span style:background={SF_COL[s]}>SF{s}</span>{/each}</div>
			<p class="note">Gateways take the colour of the lowest SF that reached them.</p>
		{:else}
			{@const range = RANGE[player.colorBy]}
			{@const unit = player.colorBy === 'rssi' ? 'dBm' : 'dB'}
			<div class="bar" style:background="linear-gradient(90deg,{RAMP.join(',')})"></div>
			<div class="ends"><span>{minus(range[0])} {unit}, weak</span><span>strong, {minus(range[1])} {unit}</span></div>
			<p class="note">Gateways show the best value they’ve received so far.</p>
		{/if}
	</div>

	<h2>Spreading factors, whole flight</h2>
	<table>
		<thead><tr><th>SF</th><th>Heard</th><th>Lost</th><th>Avg GWs</th><th>Best RSSI</th><th>Max range</th></tr></thead>
		<tbody>
			{#each sfRows as row (row.sf)}
				<tr class:cur={row.sf === currentSf}>
					<td><span class="sfchip" style:background={SF_COL[row.sf]}>SF{row.sf}</span></td>
					<td>{row.heard}</td><td>{row.lost}</td><td>{row.avg.toFixed(1)}</td>
					<td>{row.best > -999 ? fmtDb(row.best, '') : 'n/a'}</td><td>{row.maxD ? fmtKm(row.maxD) : 'n/a'}</td>
				</tr>
			{/each}
		</tbody>
	</table>
	<p class="note">Lost uplinks are gaps in the frame counter; their SF follows from the fixed SF cycle. Avg GWs counts every gateway, max range only those with a known location.</p>

	<h2>Gateways ({reached.length} reached)</h2>
	{#if player.solo}
		<p class="solo-bar">Showing only <b>{player.solo}</b> <button class="btn" type="button" onclick={() => (player.solo = null)}>Show all</button></p>
	{/if}
	<ul class="gwlist">
		{#each reached as g (g.id)}
			{@const n = upperBound(g.times, player.panelT)}
			{@const p = n ? g.prefix[n - 1] : null}
			{@const c = gatewayRgb(g, player.panelT, player.colorBy)}
			{@const act = active.get(g.id)}
			<li class:active={!!act} class:idle={!n}>
				<button type="button" onclick={() => onFocusGateway(g.id)} title="Centre the view on {g.id}">
					<span class="dot" style:background={c ? rgbCss(c) : idleColor}></span>
					<span class="nm">{g.id}</span>
					<span class="hits">{n} / {g.total}</span>
					<span class="sub">
						{#if act}Now: {fmtDb(act.r.rssi, 'dBm')}, {fmtDb(act.r.snr, 'dB')}, {fmtKm(act.r.d)}
						{:else if p}Best {fmtDb(p.rssi, 'dBm')}, furthest {fmtKm(p.d)}
						{:else}Not reached yet{/if}
					</span>
				</button>
				<button type="button" class="solo" aria-pressed={player.solo === g.id}
					title={player.solo === g.id ? 'Show all gateways' : `Show only ${g.id}`}
					onclick={() => { player.solo = player.solo === g.id ? null : g.id; if (player.solo) onFocusGateway(g.id); }}>Solo</button>
			</li>
		{/each}
		{#if r?.unknownGws.length}
			<li class="idle unknown">
				<span class="nm">{r.unknownGws.length} without location</span>
				<span class="sub">{r.unknownGws.slice(0, 6).join(', ')}{r.unknownGws.length > 6 ? ', …' : ''}. Add them to the gateway CSV and run scripts/merge_gateways.py to place them.</span>
			</li>
		{/if}
	</ul>
	<p class="note">Hits count up as the replay runs. Select a gateway to centre the view on it.</p>
</aside>

<style>
	.panel { grid-column: 2; grid-row: 1 / 3; border-left: 1px solid var(--line); background: var(--panel); overflow: auto; padding: 16px 16px 24px; }
	h2 { font: 700 16px/1.2 var(--font-c); margin: 18px 0 8px; letter-spacing: 0.01em; }
	h2:first-child { margin-top: 0; }
	.seg { display: flex; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
	.seg button { flex: 1; border: none; background: transparent; padding: 6px 0; cursor: pointer; font-size: 14px; font-weight: 500; }
	.seg button[aria-pressed='true'] { background: var(--accent); color: var(--accent-ink); }
	.legend { margin-top: 8px; }
	.bar { height: 10px; border-radius: 5px; }
	.ends { display: flex; justify-content: space-between; font-size: 12.5px; color: var(--muted); margin-top: 3px; }
	.chips { display: flex; gap: 4px; flex-wrap: wrap; }
	.chips span { flex: 1; text-align: center; font: 700 13px/1.6 var(--font-c); border-radius: 6px; color: #0e1526; }
	table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
	th { font-weight: 500; color: var(--muted); text-align: right; padding: 3px 4px; border-bottom: 1px solid var(--line); }
	th:first-child, td:first-child { text-align: left; }
	td { text-align: right; padding: 4px; font-family: var(--font-c); font-weight: 600; font-variant-numeric: tabular-nums; border-bottom: 1px solid color-mix(in srgb, var(--line) 50%, transparent); }
	tr.cur td { background: color-mix(in srgb, var(--accent) 16%, transparent); }
	.gwlist { list-style: none; margin: 0; padding: 0; }
	.gwlist li { border-radius: 8px; display: flex; align-items: center; gap: 4px; }
	.solo { flex: none; border: 1px solid var(--line); background: var(--panel); border-radius: 999px; padding: 2px 8px; font-size: 12px; cursor: pointer; }
	.solo[aria-pressed='true'] { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
	.solo-bar { display: flex; align-items: center; gap: 8px; font-size: 13px; margin: 0 0 6px; }
	.solo-bar b { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.solo-bar .btn { padding: 2px 10px; font-size: 12.5px; margin-left: auto; }
	.gwlist li > button:first-child, .gwlist .unknown { all: unset; box-sizing: border-box; width: 100%; display: grid; grid-template-columns: 12px minmax(0, 1fr) auto; gap: 2px 8px; align-items: center; padding: 6px; border-radius: 8px; cursor: pointer; }
	.gwlist .unknown { cursor: default; }
	.gwlist .unknown .nm { grid-column: 2 / 4; }
	.gwlist li > button:first-child { flex: 1; min-width: 0; }
	.gwlist li > button:first-child:hover { background: color-mix(in srgb, var(--line) 40%, transparent); }
	.gwlist li > button:first-child:focus-visible { outline: 2px solid var(--accent); }
	.gwlist li.active { background: color-mix(in srgb, var(--accent) 18%, transparent); }
	.gwlist li.idle { opacity: 0.55; }
	.dot { width: 10px; height: 10px; border-radius: 50%; }
	.nm { font-weight: 500; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.hits { font-family: var(--font-c); font-weight: 600; font-variant-numeric: tabular-nums; font-size: 14px; }
	.sub { grid-column: 2 / 4; font-size: 12.5px; color: var(--muted); font-variant-numeric: tabular-nums; }
	@media (max-width: 900px) {
		.panel { border-left: none; border-top: 1px solid var(--line); overflow: visible; }
	}
</style>
