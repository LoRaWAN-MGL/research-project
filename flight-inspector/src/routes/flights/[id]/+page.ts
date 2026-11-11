import { error } from '@sveltejs/kit';
import { basemapUrl, listFlights, loadFlightFile } from '#lib/data/catalog.ts';
import { loadBasemap } from '#lib/scene/basemap.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch, params }) => {
	const flights = await listFlights(fetch);
	const meta = flights.find((f) => f.id === params.id);
	if (!meta) error(404, `No flight called "${params.id}".`);
	const [flight, basemap] = await Promise.all([loadFlightFile(fetch, meta), loadBasemap(fetch, basemapUrl())]);
	return { meta, flight, basemap };
};
