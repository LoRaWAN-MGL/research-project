import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeFlight, finalize } from './finalize';
import { segmentTrends } from './trend';
import type { FlightFile, TrackPoint } from './types';

/** Track sampled every `dt` seconds from altitude function `alt(seconds)`. */
const track = (n: number, dt: number, alt: (s: number) => number): TrackPoint[] =>
	Array.from({ length: n }, (_, i) => ({ t: i * dt * 1000, lat: 55, lon: 10, alt: alt(i * dt) }));

describe('segmentTrends', () => {
	it('returns one trend per segment', () => {
		expect(segmentTrends(track(5, 10, (s) => s * 5))).toHaveLength(4);
		expect(segmentTrends(track(1, 10, () => 0))).toEqual([]);
		expect(segmentTrends([])).toEqual([]);
	});

	it('splits a climb and descent at the apex', () => {
		const tr = segmentTrends(track(41, 10, (s) => (s <= 200 ? s * 5 : 1000 - (s - 200) * 8)));
		expect(tr.slice(0, 15).every((x) => x === 'up')).toBe(true);
		expect(tr.slice(-15).every((x) => x === 'down')).toBe(true);
	});

	it('treats slow drift and noise as level', () => {
		const tr = segmentTrends(track(60, 5, (s) => 3000 + 0.2 * s + (s % 10 === 0 ? 4 : -4)));
		expect(tr.every((x) => x === 'level')).toBe(true);
	});

	it('does not flicker on a single noisy fix during a climb', () => {
		const tr = segmentTrends(track(30, 10, (s) => s * 5 - (s === 150 ? 40 : 0)));
		expect(tr.every((x) => x === 'up')).toBe(true);
	});
});

describe('28 Oct 2026 Odense flight', () => {
	const flight: FlightFile = JSON.parse(readFileSync(new URL('../../../static/flights/2026-10-28-odense.json', import.meta.url), 'utf8'));
	const r = finalize(decodeFlight(flight));
	const tr = segmentTrends(r.track);

	it('climbs, then descends, switching once', () => {
		expect(tr[1]).toBe('up');
		expect(tr.at(-2)).toBe('down');
		const moving = tr.filter((x) => x !== 'level');
		const switches = moving.filter((x, i) => i > 0 && x !== moving[i - 1]).length;
		expect(switches).toBe(1);
	});
});
