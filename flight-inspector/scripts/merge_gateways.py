"""Add gateway locations from a CSV to an existing replay file, in place.

Usage:
  python scripts/merge_gateways.py --flight static/flights/<id>.json --gateways ../gateways.csv [--overwrite]

The CSV needs gateway_id, latitude and longitude columns (altitude or altitude_m, metres, optional; without it existing altitudes are kept); NULL or empty means
unknown. Gateways in the flight file without a location get one from the CSV. With --overwrite,
CSV locations also replace ones the file already has. Re-running is safe.
"""
import argparse, csv, json, pathlib


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--flight", required=True)
    ap.add_argument("--gateways", required=True)
    ap.add_argument("--overwrite", action="store_true")
    a = ap.parse_args()

    loc = {}
    with open(a.gateways, newline="") as f:
        for r in csv.DictReader(f):
            lat, lon = num(r.get("latitude")), num(r.get("longitude"))
            if lat is not None and lon is not None:
                alt = num(r.get("altitude", r.get("altitude_m")))  # None: not in this CSV
                loc[r["gateway_id"]] = [round(lat, 5), round(lon, 5), None if alt is None else round(alt)]

    p = pathlib.Path(a.flight)
    d = json.loads(p.read_text())
    added = replaced = 0
    for i, g in enumerate(d["gws"]):
        new = loc.get(g[0])
        if not new:
            continue
        if new[2] is None:  # no altitude in the CSV: keep the one we have, else 0 m
            new = [new[0], new[1], g[3] if len(g) > 1 else 0]
        if len(g) == 1:
            d["gws"][i] = [g[0], *new]; added += 1
        elif a.overwrite and g[1:] != new:
            d["gws"][i] = [g[0], *new]; replaced += 1
    p.write_text(json.dumps(d, separators=(",", ":")))
    located = sum(len(g) > 1 for g in d["gws"])
    print(f"{added} located, {replaced} replaced; {located}/{len(d['gws'])} gateways have a location -> {p}")


if __name__ == "__main__":
    main()
