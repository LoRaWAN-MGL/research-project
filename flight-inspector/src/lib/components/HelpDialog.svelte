<script lang="ts">
	let dialog: HTMLDialogElement;
	export function open() {
		dialog.showModal();
	}
</script>

<dialog bind:this={dialog}>
	<h3>Files you can load</h3>
	<p>Drop files anywhere on the page or use the buttons. Loading your own files replaces the flight data. Uplink positions come from the flight track at the uplink time, or from the decoded payload if there is no track.</p>
	<h4>Flight track</h4>
	<ul>
		<li>FlightAware KML (<code>gx:Track</code> with <code>when</code> and <code>gx:coord</code>), altitude in metres.</li>
		<li>FlightAware AeroAPI JSON (<code>positions[]</code>), altitude in hundreds of feet.</li>
		<li>CSV with time, latitude, longitude and altitude columns, such as our <code>locations.csv</code>. A header containing “ft” or “feet” is read as feet. Use the altitude menu to override.</li>
	</ul>
	<h4>Uplinks</h4>
	<ul>
		<li>The Things Stack JSON: Storage Integration export (one <code>{'{"result": …}'}</code> per line), webhook or MQTT messages, as an array or one per line. Uses <code>rx_metadata</code>, <code>settings.data_rate.lora.spreading_factor</code> and gateway locations.</li>
		<li>ChirpStack event JSON (<code>rxInfo</code>, <code>txInfo</code>).</li>
		<li>CSV with one row per gateway reception: time, sf, gateway, rssi, snr, and optionally gateway lat/lon and fcnt.</li>
	</ul>
	<h4>Gateways</h4>
	<ul><li>CSV or JSON with id, latitude, longitude and optional altitude, such as our <code>gateways.csv</code> or the ingest API’s <code>/api/gateways</code>. Needed when uplinks don’t carry gateway locations.</li></ul>
	<p><button class="btn primary" type="button" onclick={() => dialog.close()}>Close</button></p>
</dialog>

<style>
	dialog { border: 1px solid var(--line); border-radius: 14px; background: var(--panel); color: var(--ink); max-width: 640px; width: calc(100% - 32px); padding: 20px 22px; }
	dialog::backdrop { background: rgba(10, 18, 35, 0.45); }
	h3 { font: 700 19px/1.2 var(--font-c); margin: 0 0 8px; }
	h4 { font: 600 15px/1.2 var(--font-c); margin: 14px 0 4px; }
	p, li { font-size: 14px; }
	code { font-size: 12.5px; background: color-mix(in srgb, var(--line) 45%, transparent); padding: 1px 5px; border-radius: 4px; }
</style>
