/**
 * Azimuthal equidistant projection on a sphere, centred on the flight.
 *
 * Distances and directions from the centre are exact, and scale error stays below ~1% within
 * 500 km, which covers Denmark to the Czech border. The old page used a flat lat/lon grid with
 * one east-west scale factor, which is off by ~25% at the edges of that range.
 *
 * Output is km: x east, y north.
 */
export const EARTH_R_KM = 6371.0088;
const RAD = Math.PI / 180;

export interface Projection {
	lat0: number;
	lon0: number;
	forward(lat: number, lon: number): [x: number, y: number];
	inverse(x: number, y: number): [lat: number, lon: number];
}

export function azimuthalEquidistant(lat0: number, lon0: number): Projection {
	const sin0 = Math.sin(lat0 * RAD), cos0 = Math.cos(lat0 * RAD);
	return {
		lat0,
		lon0,
		forward(lat, lon) {
			const phi = lat * RAD, dl = (lon - lon0) * RAD;
			const sp = Math.sin(phi), cp = Math.cos(phi), cdl = Math.cos(dl);
			const cosc = Math.min(1, Math.max(-1, sin0 * sp + cos0 * cp * cdl));
			const c = Math.acos(cosc);
			const k = c < 1e-12 ? 1 : c / Math.sin(c);
			return [EARTH_R_KM * k * cp * Math.sin(dl), EARTH_R_KM * k * (cos0 * sp - sin0 * cp * cdl)];
		},
		inverse(x, y) {
			const rho = Math.hypot(x, y);
			if (rho < 1e-9) return [lat0, lon0];
			const c = rho / EARTH_R_KM, sc = Math.sin(c), cc = Math.cos(c);
			const lat = Math.asin(cc * sin0 + (y * sc * cos0) / rho) / RAD;
			const lon = lon0 + Math.atan2(x * sc, rho * cos0 * cc - y * sin0 * sc) / RAD;
			return [lat, lon];
		}
	};
}

/** Great-circle distance in km. */
export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
	const x = Math.sin(((lat2 - lat1) * RAD) / 2) ** 2 +
		Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(((lon2 - lon1) * RAD) / 2) ** 2;
	return 2 * EARTH_R_KM * Math.asin(Math.sqrt(x));
}
