/**
 * Where flights come from. Today: static files in static/flights/. In phase 2 this becomes
 * the ingest API (GET /api/flights, GET /api/flights/:id/replay) without the views changing.
 */
import { asset } from '$app/paths';
import type { AssetPath } from '$app/types';
import type { FlightFile, FlightMeta } from './types';

export async function listFlights(fetchFn: typeof fetch): Promise<FlightMeta[]> {
	const res = await fetchFn(asset('flights/index.json'));
	if (!res.ok) throw new Error(`Could not load the flight list (HTTP ${res.status}).`);
	return res.json();
}

export async function loadFlightFile(fetchFn: typeof fetch, meta: FlightMeta): Promise<FlightFile> {
	const res = await fetchFn(asset(`flights/${meta.file}` as AssetPath));
	if (!res.ok) throw new Error(`Could not load ${meta.title} (HTTP ${res.status}).`);
	return res.json();
}

export const basemapUrl = () => asset('basemap/north-europe.json');
