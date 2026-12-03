/**
 * Drawing helpers for PNG export: print-weight lines in place of WebGL's one-device-pixel lines, and
 * the 2D overlays (legend, scale bar). Sizes are CSS pixels × `scale` (device pixels per CSS pixel),
 * text sizes × `k` (scale × label scale).
 */
import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';

/** Axis-aligned box in image pixels: [x0, y0, x1, y1]. */
export type Box = [number, number, number, number];
export const overlaps = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/**
 * WebGL draws plain lines one device pixel wide whatever the resolution: 0.08 mm at 300 dpi, which
 * all but vanishes in print. Swap every visible plain line under `root` for a "fat" line of
 * `userData.printWidth` CSS px. Returns a function that puts the originals back.
 */
export function thickenLines(root: THREE.Object3D, o: { scale: number; width: number; height: number; kmPerCssPx: number; background: THREE.Color }): () => void {
	const lines: THREE.Line[] = [];
	root.traverse((ob) => { if ((ob as THREE.Line).isLine && ob.visible) lines.push(ob as THREE.Line); });
	const added: LineSegments2[] = [];
	for (const line of lines) {
		const pos = line.geometry.attributes.position;
		const rgba = line.geometry.attributes.rgba; // reception links: colour and opacity per vertex
		const { start, count } = line.geometry.drawRange;
		const end = Math.min(pos.count, start + count);
		const stride = (line as THREE.LineSegments).isLineSegments ? 2 : 1;
		const mat = line.material as THREE.LineDashedMaterial;
		// segments are batched by opacity, because a fat line material has only one
		const batches = new Map<number, { p: number[]; c: number[] }>();
		for (let i = start; i + 1 < end; i += stride) {
			const alpha = rgba ? Math.round(((rgba.getW(i) + rgba.getW(i + 1)) / 2) * 20) / 20 : 1;
			let b = batches.get(alpha);
			if (!b) batches.set(alpha, (b = { p: [], c: [] }));
			for (const j of [i, i + 1]) {
				b.p.push(pos.getX(j), pos.getY(j), pos.getZ(j));
				if (rgba) b.c.push(rgba.getX(j), rgba.getY(j), rgba.getZ(j));
			}
		}
		for (const [alpha, b] of batches) {
			const g = new LineSegmentsGeometry();
			g.setPositions(b.p);
			if (rgba) g.setColors(b.c);
			const m = new LineMaterial(rgba ? { vertexColors: true, transparent: true, opacity: alpha, depthWrite: false } : {});
			// Translucent fat polylines show a bead at every joint, so blend into the background instead.
			if (!rgba) m.color.copy(o.background).lerp(mat.color, mat.transparent ? mat.opacity : 1);
			m.linewidth = (line.userData.printWidth ?? 1) * o.scale;
			m.resolution.set(o.width, o.height);
			const fat = new LineSegments2(g, m);
			if (mat.isLineDashedMaterial) {
				m.dashed = true;
				m.dashSize = 6 * o.kmPerCssPx;
				m.gapSize = 4 * o.kmPerCssPx;
				fat.computeLineDistances();
			}
			fat.renderOrder = line.renderOrder;
			fat.frustumCulled = false;
			line.parent!.add(fat);
			added.push(fat);
		}
		line.visible = false;
	}
	return () => {
		for (const f of added) { f.removeFromParent(); f.geometry.dispose(); f.material.dispose(); }
		for (const l of lines) l.visible = true;
	};
}

export type LegendItem =
	| { kind: 'line'; label: string; color: string; width: number; dash?: boolean; alpha?: number }
	| { kind: 'dot' | 'mast' | 'balloon'; label: string; color: string }
	| { kind: 'ramp'; label: string; colors: string[]; min: string; max: string }
	| { kind: 'swatches'; label: string; entries: [label: string, color: string][] }
	| { kind: 'text'; label: string };

export interface Theme { font: string; ink: string; panel: string; line: string }

const SWATCH = 22, GAP = 6, RAMP_W = 80, ROW = 18, PAD = 9, BETWEEN = 20;
const font = (t: Theme, k: number) => `${12 * k}px ${t.font}`;

function itemWidth(ctx: CanvasRenderingContext2D, it: LegendItem, k: number): number {
	const tw = (s: string) => ctx.measureText(s).width;
	if (it.kind === 'text') return tw(it.label);
	if (it.kind === 'ramp') return tw(it.label) + tw(it.min) + tw(it.max) + RAMP_W * k + 3 * GAP * k;
	if (it.kind === 'swatches') return tw(it.label) + it.entries.reduce((w, [l]) => w + tw(l) + 18 * k, GAP * k);
	return (SWATCH + GAP) * k + tw(it.label);
}

function drawItem(ctx: CanvasRenderingContext2D, it: LegendItem, x: number, y: number, scale: number, k: number, ink: string) {
	const text = (s: string) => { ctx.fillStyle = ink; ctx.fillText(s, x, y); x += ctx.measureText(s).width; };
	const dot = (color: string, r: number) => { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x + r, y, r, 0, Math.PI * 2); ctx.fill(); };
	if (it.kind === 'text') {
		text(it.label);
	} else if (it.kind === 'ramp') {
		text(it.label); x += GAP * k; text(it.min); x += GAP * k;
		const g = ctx.createLinearGradient(x, 0, x + RAMP_W * k, 0);
		it.colors.forEach((c, i) => g.addColorStop(i / (it.colors.length - 1), c));
		ctx.fillStyle = g;
		ctx.fillRect(x, y - 4 * k, RAMP_W * k, 8 * k);
		x += (RAMP_W + GAP) * k; text(it.max);
	} else if (it.kind === 'swatches') {
		text(it.label); x += GAP * k;
		for (const [label, color] of it.entries) { dot(color, 4 * k); x += 11 * k; text(label); x += 7 * k; }
	} else {
		if (it.kind === 'line') {
			ctx.strokeStyle = it.color;
			ctx.globalAlpha = it.alpha ?? 1;
			ctx.lineWidth = Math.max(1, it.width) * scale;
			ctx.setLineDash(it.dash ? [6 * scale, 4 * scale] : []);
			ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + SWATCH * k, y); ctx.stroke();
			ctx.setLineDash([]);
			ctx.globalAlpha = 1;
			x += SWATCH * k;
		} else if (it.kind === 'dot') {
			drawMarker(ctx, x + SWATCH * k / 2, y, 4 * k, it.color, scale); x += SWATCH * k;
		} else if (it.kind === 'balloon') {
			drawBalloon(ctx, x + SWATCH * k / 2, y, 5.5 * k, it.color); x += SWATCH * k;
		} else {
			ctx.fillStyle = it.color;
			const c = x + SWATCH * k / 2;
			ctx.beginPath(); ctx.moveTo(c, y - 6 * k); ctx.lineTo(c + 4 * k, y + 5 * k); ctx.lineTo(c - 4 * k, y + 5 * k); ctx.closePath(); ctx.fill();
			x += SWATCH * k;
		}
		x += GAP * k; text(it.label);
	}
}

export interface LegendLayout { items: LegendItem[]; at: [x: number, y: number][]; width: number; height: number }

/**
 * Colour scales first, flowing along rows; then the symbols in equal columns, so their keys line up;
 * remarks last. With maxWidth 0 (a legend box on the map) everything is one column.
 */
export function layoutLegend(ctx: CanvasRenderingContext2D, items: LegendItem[], maxWidth: number, k: number, t: Theme): LegendLayout {
	ctx.save();
	ctx.font = font(t, k);
	const group = (it: LegendItem) => (it.kind === 'ramp' || it.kind === 'swatches' ? 0 : it.kind === 'text' ? 2 : 1);
	const sorted = [...items].sort((a, b) => group(a) - group(b));
	const widths = sorted.map((it) => itemWidth(ctx, it, k));
	const symbolW = Math.max(0, ...widths.filter((_, i) => group(sorted[i]) === 1)) + BETWEEN * k;
	const inner = maxWidth - 2 * PAD * k;
	const columns = maxWidth ? Math.max(1, Math.floor((inner + BETWEEN * k) / symbolW)) : 1;
	const at: [number, number][] = [];
	let x = 0, row = -1, col = 0, width = 0, prev = -1;
	sorted.forEach((it, i) => {
		const g = group(it), w = widths[i];
		let left: number;
		if (!maxWidth || g === 2 || g !== prev) { row++; x = col = 0; }
		else if (g === 0 ? x + w > inner : col === columns) { row++; x = col = 0; }
		if (g === 1) left = col++ * symbolW;
		else { left = x; x += w + BETWEEN * k; }
		prev = g;
		at.push([PAD * k + left, (PAD + ROW * (row + 0.5)) * k]);
		width = Math.max(width, left + w + 2 * PAD * k);
	});
	ctx.restore();
	return { items: sorted, at, width, height: (2 * PAD + ROW * (row + 1)) * k };
}

/** A gateway seen from above: a disc with a thin white rim that separates it from neighbours and links. */
export function drawMarker(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, scale: number) {
	ctx.beginPath();
	ctx.arc(x, y, r, 0, Math.PI * 2);
	ctx.fillStyle = color;
	ctx.fill();
	ctx.lineWidth = 0.7 * scale;
	ctx.strokeStyle = '#fff';
	ctx.stroke();
}

/** The balloon seen from above: a ringed target, unlike any gateway dot. */
export function drawBalloon(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
	for (const [f, fill] of [[1.25, '#fff'], [1, color], [0.64, '#fff'], [0.32, color]] as const) {
		ctx.beginPath();
		ctx.arc(x, y, r * f, 0, Math.PI * 2);
		ctx.fillStyle = fill;
		ctx.fill();
	}
}

export function drawLegend(ctx: CanvasRenderingContext2D, lg: LegendLayout, x: number, y: number, scale: number, k: number, t: Theme) {
	ctx.save();
	ctx.font = font(t, k);
	ctx.textBaseline = 'middle';
	ctx.textAlign = 'left';
	lg.items.forEach((it, i) => drawItem(ctx, it, x + lg.at[i][0], y + lg.at[i][1], scale, k, t.ink));
	ctx.restore();
}

export interface ScaleBar { km: number; len: number; x: number; y: number; box: Box }

/** A round-numbered scale bar of at most a fifth of the width, with room for the north arrow, bottom left. */
export function layoutScaleBar(w: number, h: number, kmPerPx: number, k: number): ScaleBar {
	const target = Math.max(w * 0.2, 60 * k) * kmPerPx, p10 = 10 ** Math.floor(Math.log10(target));
	const km = [5, 2, 1].map((m) => m * p10).find((v) => v <= target) ?? p10;
	const len = km / kmPerPx, x = 14 * k, y = h - 12 * k;
	return { km, len, x, y, box: [x - 6 * k, y - 30 * k, x + len + 34 * k, y + 6 * k] };
}

/** `north` is the screen angle of north, radians clockwise from up. */
export function drawPanel(ctx: CanvasRenderingContext2D, box: Box, scale: number, k: number, t: Theme) {
	ctx.beginPath();
	ctx.roundRect(box[0], box[1], box[2] - box[0], box[3] - box[1], 4 * k);
	ctx.fillStyle = t.panel;
	ctx.fill();
	ctx.lineWidth = scale;
	ctx.strokeStyle = t.line;
	ctx.stroke();
}

export function drawScaleBar(ctx: CanvasRenderingContext2D, bar: ScaleBar, north: number, scale: number, k: number, t: Theme) {
	const { km, len, x, y, box } = bar;
	ctx.save();
	drawPanel(ctx, box, scale, k, t);
	ctx.strokeStyle = ctx.fillStyle = t.ink;
	ctx.lineWidth = 1.5 * scale;
	ctx.beginPath();
	ctx.moveTo(x, y - 6 * k); ctx.lineTo(x, y); ctx.lineTo(x + len, y); ctx.lineTo(x + len, y - 6 * k);
	ctx.stroke();
	ctx.font = font(t, k);
	ctx.textAlign = 'center';
	ctx.textBaseline = 'bottom';
	ctx.fillText(`${km} km`, x + len / 2, y - 3 * k);
	ctx.translate(x + len + 20 * k, y - 18 * k);
	ctx.save();
	ctx.rotate(north);
	ctx.beginPath();
	ctx.moveTo(0, -9 * k); ctx.lineTo(4.5 * k, 4 * k); ctx.lineTo(0, k); ctx.lineTo(-4.5 * k, 4 * k); ctx.closePath();
	ctx.fill();
	ctx.restore();
	ctx.textBaseline = 'top';
	ctx.fillText('N', 0, 5 * k);
	ctx.restore();
}
