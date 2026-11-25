/** Basemap built by scripts/build-basemap.mjs: flat [lon, lat, lon, lat, ...] polylines. */
export interface Basemap {
	bbox: [number, number, number, number];
	coast: number[][];
	borders: number[][];
	/** Filled areas: polygons as [outer ring, hole rings...], each ring flat [lon, lat, ...]. */
	land?: number[][][];
	lakeAreas?: number[][][];
	/** [name, lon, lat, population], largest first. */
	cities?: [string, number, number, number][];
}

export const EMPTY_BASEMAP: Basemap = { bbox: [0, 0, 0, 0], coast: [], borders: [] };

export async function loadBasemap(fetchFn: typeof fetch, url: string): Promise<Basemap> {
	try {
		const res = await fetchFn(url);
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return await res.json();
	} catch (err) {
		// The replay still works without a map, so this is not fatal.
		console.warn('Basemap could not be loaded:', err);
		return EMPTY_BASEMAP;
	}
}
