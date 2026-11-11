import { listFlights } from '#lib/data/catalog.ts';
import type { PageLoad } from './$types';

export const load: PageLoad = async ({ fetch }) => ({ flights: await listFlights(fetch) });
