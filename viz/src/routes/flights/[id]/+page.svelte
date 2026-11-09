<script lang="ts">
	import ReplayView from '#lib/components/ReplayView.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head><title>{data.meta.title} · Balloon uplink replay</title></svelte:head>

{#key data.meta.id}
	<ReplayView meta={data.meta} flight={data.flight} basemap={data.basemap} />
{/key}
