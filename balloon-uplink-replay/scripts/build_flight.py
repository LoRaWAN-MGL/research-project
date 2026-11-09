"""Turn the DB table exports into the compact flight dataset embedded in the page.

Usage:
  python scripts/build_flight.py --exports path/to/csv-folder [--dev-eui 70B3D57ED0079575]

Expects uplinks.csv, receptions.csv, gateways.csv and locations.csv in the export folder.
Writes data/flight.json:
  track: [[t_ms, lat, lon, alt_m], ...]
  ups:   [[t_ms, sf, f_cnt, [[gw_index, rssi, snr], ...]], ...]
  lost:  [[t_ms, sf, f_cnt], ...]      frame-counter gaps, SF from the fixed cycle
  gws:   [[id, lat, lon, alt] or [id], ...]   id only when no location is known

Decisions baked in (change them here if needed):
  * Positions come from locations.csv (reference GPS), not from the node payload.
  * A ground point is added before the first and after the last fix, using the
    first/last vertical rate, because the GPS log starts and ends in the air.
  * Only uplinks between launch and landing are kept.
  * Uplink time is TTN received_at; per-gateway timestamps are unreliable.
  * Packet Broker receptions (gateway_id "packetbroker") are split per forwarding
    gateway as "<forwarder_gateway_id>@<forwarder_tenant_id>".
  * SF of lost frames follows the cycle SF = 7 + f_cnt mod 6.
"""
import argparse, json, pathlib
import pandas as pd

OUT = pathlib.Path(__file__).resolve().parent.parent / "data" / "flight.json"
ms = lambda ts: int(ts.value // 1_000_000)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--exports", required=True)
    ap.add_argument("--dev-eui", default="70B3D57ED0079575")
    ap.add_argument("--launch-alt", type=float, default=20)
    ap.add_argument("--landing-alt", type=float, default=10)
    ap.add_argument("--out", default=str(OUT), help="output path (default: data/flight.json)")
    a = ap.parse_args()
    d = pathlib.Path(a.exports)
    u = pd.read_csv(d / "uplinks.csv"); r = pd.read_csv(d / "receptions.csv")
    g = pd.read_csv(d / "gateways.csv"); l = pd.read_csv(d / "locations.csv")

    # --- track with inferred launch and landing points
    l["t"] = pd.to_datetime(l.timestamp_utc, format="ISO8601")
    l = l.sort_values("t")
    tr = [[ms(t), float(la), float(lo), float(al)] for t, la, lo, al in zip(l.t, l.lattitude, l.longtitude, l.altitude_m)]
    up_rate = (tr[1][3] - tr[0][3]) / ((tr[1][0] - tr[0][0]) / 1000)
    dn_rate = (tr[-2][3] - tr[-1][3]) / ((tr[-1][0] - tr[-2][0]) / 1000)
    t_launch = tr[0][0] - int((tr[0][3] - a.launch_alt) / up_rate * 1000)
    t_land = tr[-1][0] + int((tr[-1][3] - a.landing_alt) / dn_rate * 1000)
    tr.insert(0, [t_launch, tr[0][1], tr[0][2], a.launch_alt])
    tr.append([t_land, tr[-1][1], tr[-1][2], a.landing_alt])

    # --- uplinks of the balloon node inside the flight window
    u["t"] = pd.to_datetime(u.received_at, format="ISO8601")
    t0 = pd.Timestamp(t_launch, unit="ms", tz="UTC"); t1 = pd.Timestamp(t_land, unit="ms", tz="UTC")
    # same device, same session: frame counters restart between test days, so stay near the flight
    pad = pd.Timedelta(hours=6)
    dev = u[(u.dev_eui == a.dev_eui) & (u.t > t0 - pad) & (u.t < t1 + pad)].sort_values("f_cnt")
    f = dev[(dev.t >= t0) & (dev.t <= t1)]
    fr = r[r.uplink_id.isin(f.id)].copy()

    # --- gateways: registry locations, then locations carried in the receptions
    gl = {}
    for _, x in g.iterrows():
        if pd.notna(x.latitude_deg) and x.gateway_id != "packetbroker":
            gl[x.gateway_id] = (x.latitude_deg, x.longitude_deg, 0 if pd.isna(x.altitude_m) else x.altitude_m)
    gids = []
    for gid, js in zip(fr.gateway_id, fr.rx_json):
        j = json.loads(js); pb = j.get("packet_broker")
        if pb:
            gid = f"{pb.get('forwarder_gateway_id') or pb.get('forwarder_gateway_eui') or 'unknown'}@{pb.get('forwarder_tenant_id') or pb.get('forwarder_net_id')}"
        L = j.get("location")
        if gid not in gl and L and L.get("latitude"):
            gl[gid] = (L["latitude"], L["longitude"], L.get("altitude", 0) or 0)
        gids.append(gid)
    fr["gid"] = gids
    ids = sorted(fr.gid.unique()); idx = {k: i for i, k in enumerate(ids)}
    gws = [[k] + ([round(gl[k][0], 5), round(gl[k][1], 5), round(float(gl[k][2]))] if k in gl else []) for k in ids]

    ups = []
    for _, x in f.iterrows():
        rx = fr[fr.uplink_id == x.id]
        ups.append([ms(x.t), int(x.spreading_factor), int(x.f_cnt),
                    [[idx[gg], None if pd.isna(rs) else float(rs), None if pd.isna(sn) else float(sn)]
                     for gg, rs, sn in zip(rx.gid, rx.rssi_dbm, rx.snr_db)]])

    # --- lost uplinks: frame-counter gaps, time interpolated over all uplinks of the node
    have = {int(fc): ms(t) for fc, t in zip(dev.f_cnt, dev.t)}; fc = sorted(have); lost = []
    for n in range(fc[0], fc[-1] + 1):
        if n in have: continue
        lo = max(k for k in fc if k < n); hi = min(k for k in fc if k > n)
        t = int(have[lo] + (have[hi] - have[lo]) * (n - lo) / (hi - lo))
        if t_launch <= t <= t_land: lost.append([t, 7 + n % 6, n])

    out = pathlib.Path(a.out); out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"track": tr, "ups": ups, "lost": lost, "gws": gws}, separators=(",", ":")))
    print(f"{len(ups)} uplinks, {len(lost)} lost, {len(gws)} gateways ({sum(len(x) > 1 for x in gws)} located) -> {out}")

if __name__ == "__main__":
    main()
