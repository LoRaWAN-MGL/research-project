import { describe, expect, it } from 'vitest';
import { azimuthalEquidistant, destination, haversineKm, radioHorizonKm } from './projection';

describe('azimuthal equidistant projection', () => {
	const p = azimuthalEquidistant(55.4, 10.4); // Odense

	it('maps the centre to the origin', () => {
		const [x, y] = p.forward(55.4, 10.4);
		expect(Math.abs(x)).toBeLessThan(1e-9);
		expect(Math.abs(y)).toBeLessThan(1e-9);
	});

	it('preserves distance from the centre, even at the Czech border', () => {
		for (const [lat, lon] of [[50.3, 12.1], [54.5, 18.5], [58.0, 7.5], [52.37, 4.9]]) {
			const [x, y] = p.forward(lat, lon);
			expect(Math.hypot(x, y)).toBeCloseTo(haversineKm(55.4, 10.4, lat, lon), 6);
		}
	});

	it('keeps directions: north is +y, east is +x', () => {
		expect(p.forward(56.4, 10.4)[1]).toBeGreaterThan(100);
		expect(p.forward(55.4, 12.4)[0]).toBeGreaterThan(100);
	});

	it('round-trips through the inverse', () => {
		for (const [lat, lon] of [[50.3, 12.1], [57.7, 11.9], [55.4, 10.4]]) {
			const [la, lo] = p.inverse(...p.forward(lat, lon));
			expect(la).toBeCloseTo(lat, 9);
			expect(lo).toBeCloseTo(lon, 9);
		}
	});
});

describe('radio horizon', () => {
	it('matches the 4.12·√h km rule of thumb for low antennas', () => {
		expect(radioHorizonKm(100)).toBeCloseTo(4.122 * 10, 0);
		expect(radioHorizonKm(0)).toBe(0);
	});
	it('is about 742 km at 32.4 km altitude', () => {
		expect(radioHorizonKm(32431)).toBeGreaterThan(735);
		expect(radioHorizonKm(32431)).toBeLessThan(745);
	});
	it('adds the receiver antenna horizon', () => {
		expect(radioHorizonKm(1000, 15)).toBeCloseTo(radioHorizonKm(1000) + radioHorizonKm(15), 9);
	});
});

describe('destination', () => {
	it('lands at the requested great-circle distance', () => {
		for (const brg of [0, 1, 2.5, 4]) {
			const [la, lo] = destination(55.4, 10.4, brg, 700);
			expect(haversineKm(55.4, 10.4, la, lo)).toBeCloseTo(700, 6);
		}
	});
});
