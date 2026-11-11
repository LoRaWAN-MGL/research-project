import { describe, expect, it } from 'vitest';
import { azimuthalEquidistant, haversineKm } from './projection';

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
