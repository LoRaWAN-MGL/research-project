/**
 * Timeline canvas: an altitude profile on top and one lane per SF below. The static part is
 * rendered once into an offscreen canvas; each frame only blits it and draws the cursor.
 */
import type { Replay, Uplink } from '#lib/data/types.ts';
import { cssVar, fmtT, metricRgb, rgbCss, SF_COL, sfRgb, type ColorBy } from '#lib/style.ts';

export interface TimelineLayout {
	W: number; H: number; L: number; R: number; T: number; B: number;
	altH: number; laneTop: number; laneH: number;
	x(t: number): number;
	tAt(x: number): number;
	laneY(sf: number): number;
}

export function layout(W: number, H: number, r: Replay): TimelineLayout {
	const L = 46, R = 12, T = 8, B = 18;
	const altH = (H - T - B) * 0.48, laneTop = T + altH + 8, laneH = (H - B - laneTop) / 6;
	const span = r.t1 - r.t0 || 1;
	return {
		W, H, L, R, T, B, altH, laneTop, laneH,
		x: (t) => L + ((t - r.t0) / span) * (W - L - R),
		tAt: (x) => r.t0 + Math.min(1, Math.max(0, (x - L) / (W - L - R))) * span,
		laneY: (sf) => laneTop + laneH * (sf - 7 + 0.5)
	};
}

export function drawStatic(r: Replay, Lo: TimelineLayout, dpr: number, colorBy: ColorBy): HTMLCanvasElement {
	const c = document.createElement('canvas');
	c.width = Math.round(Lo.W * dpr); c.height = Math.round(Lo.H * dpr);
	const g = c.getContext('2d')!;
	g.scale(dpr, dpr);
	const { W, H, L, R, T, B, altH, x } = Lo;
	const muted = cssVar('--muted'), line = cssVar('--line'), acc = cssVar('--accent');
	const family = getComputedStyle(document.body).fontFamily;
	g.font = `500 11px ${family}`;
	g.fillStyle = muted; g.strokeStyle = line; g.lineWidth = 1;

	// time ticks
	const dur = (r.t1 - r.t0) / 1000;
	const step = [60, 300, 600, 900, 1800, 3600, 7200].find((s) => dur / s <= 10) ?? 14400;
	for (let s = 0; s <= dur; s += step) {
		const xx = x(r.t0 + s * 1000);
		g.globalAlpha = 0.6; g.beginPath(); g.moveTo(xx, T); g.lineTo(xx, H - B); g.stroke(); g.globalAlpha = 1;
		g.textAlign = 'center';
		g.fillText(fmtT(s * 1000).replace(/:00$/, ''), xx, H - 4);
	}

	// altitude profile
	const ay = (a: number) => T + altH - (a / r.maxAlt) * altH;
	g.textAlign = 'right';
	for (const f of [0, 0.5, 1]) g.fillText(((r.maxAlt * f) / 1000).toFixed(0) + ' km', L - 6, ay(r.maxAlt * f) + 4);
	if (r.track.length) {
		const tr = r.track;
		g.beginPath(); g.moveTo(x(tr[0].t), ay(0));
		for (const p of tr) g.lineTo(x(p.t), ay(p.alt));
		g.lineTo(x(tr[tr.length - 1].t), ay(0)); g.closePath();
		g.fillStyle = acc; g.globalAlpha = 0.16; g.fill(); g.globalAlpha = 1;
		g.beginPath();
		tr.forEach((p, i) => (i ? g.lineTo(x(p.t), ay(p.alt)) : g.moveTo(x(p.t), ay(p.alt))));
		g.strokeStyle = acc; g.lineWidth = 1.5; g.stroke();
	}

	// SF lanes
	g.lineWidth = 1;
	g.font = `700 11px ${family}`;
	for (let sf = 7; sf <= 12; sf++) {
		const yy = Lo.laneY(sf);
		g.fillStyle = SF_COL[sf]; g.textAlign = 'right'; g.fillText('SF' + sf, L - 6, yy + 4);
		g.strokeStyle = line; g.globalAlpha = 0.5; g.beginPath(); g.moveTo(L, yy); g.lineTo(W - R, yy); g.stroke(); g.globalAlpha = 1;
	}
	// heard uplinks: dot size by gateway count, colour by the best reception
	const maxN = Math.max(1, ...r.ups.map((u) => u.rx.length));
	for (const u of r.ups) {
		if (u.sf == null || u.sf < 7 || u.sf > 12) continue;
		const rr = 1.5 + Math.sqrt(u.rx.length / maxN) * Math.min(Lo.laneH * 0.48, 6);
		const cc = colorBy === 'sf' ? sfRgb(u.sf) : metricRgb(colorBy, { rssi: u.best ?? null, snr: u.bestSnr ?? null }, u.sf);
		g.fillStyle = rgbCss(cc);
		g.beginPath(); g.arc(x(u.t), Lo.laneY(u.sf), rr, 0, Math.PI * 2); g.fill();
	}
	// lost uplinks: crossed rings
	g.lineWidth = 1.3; g.strokeStyle = muted;
	for (const u of r.lost) {
		const xx = x(u.t), yy = Lo.laneY(u.sf);
		g.beginPath(); g.arc(xx, yy, 3, 0, Math.PI * 2); g.stroke();
		g.beginPath(); g.moveTo(xx - 2, yy - 2); g.lineTo(xx + 2, yy + 2); g.stroke();
	}
	return c;
}

export function drawCursor(ctx: CanvasRenderingContext2D, bg: HTMLCanvasElement, Lo: TimelineLayout, dpr: number, t: number) {
	ctx.setTransform(1, 0, 0, 1, 0, 0);
	ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
	ctx.drawImage(bg, 0, 0);
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
	const xx = Lo.x(t), ink = cssVar('--ink');
	ctx.fillStyle = cssVar('--panel'); ctx.globalAlpha = 0.55;
	ctx.fillRect(xx, Lo.T, Lo.W - Lo.R - xx, Lo.H - Lo.B - Lo.T);
	ctx.globalAlpha = 1;
	ctx.strokeStyle = ink; ctx.lineWidth = 1.5;
	ctx.beginPath(); ctx.moveTo(xx, Lo.T); ctx.lineTo(xx, Lo.H - Lo.B); ctx.stroke();
	ctx.fillStyle = ink;
	ctx.beginPath(); ctx.moveTo(xx - 5, Lo.T); ctx.lineTo(xx + 5, Lo.T); ctx.lineTo(xx, Lo.T + 6); ctx.fill();
}

export function nearestUplink(r: Replay, Lo: TimelineLayout, mx: number, my: number): Uplink | null {
	let best: Uplink | null = null, bd = 9;
	for (const u of r.ups) {
		if (u.sf == null || u.sf < 7 || u.sf > 12) continue;
		const d = Math.hypot(Lo.x(u.t) - mx, Lo.laneY(u.sf) - my);
		if (d < bd) { bd = d; best = u; }
	}
	return best;
}
