"""Download Natural Earth 10m coastline, clip it to the Danish/Swedish region and simplify it.

Usage: python scripts/build_coast.py
Writes data/coast_min.json (list of flat [lon, lat, lon, lat, ...] polylines).
Change the bounding box below if a flight goes outside it.
"""
import json, math, urllib.request, pathlib

URL = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_coastline.geojson"
LON0, LON1, LAT0, LAT1 = 4, 21, 53, 60.5   # bounding box
EPS = 0.004                                # simplification tolerance in degrees
OUT = pathlib.Path(__file__).resolve().parent.parent / "data" / "coast_min.json"

def inb(p): return LON0 <= p[0] <= LON1 and LAT0 <= p[1] <= LAT1

def rdp(pts, eps):
    if len(pts) < 3: return pts
    a, b = pts[0], pts[-1]
    dx, dy = b[0]-a[0], b[1]-a[1]; L = math.hypot(dx, dy) or 1e-12
    mi, md = 0, 0
    for i in range(1, len(pts)-1):
        p = pts[i]
        d = abs(dy*p[0]-dx*p[1]+b[0]*a[1]-b[1]*a[0])/L if (dx or dy) else math.hypot(p[0]-a[0], p[1]-a[1])
        if d > md: mi, md = i, d
    if md > eps: return rdp(pts[:mi+1], eps)[:-1] + rdp(pts[mi:], eps)
    return [a, b]

def main():
    d = json.load(urllib.request.urlopen(URL))
    segs = []
    for f in d["features"]:
        g = f["geometry"]
        for ln in ([g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]):
            seg = []
            for p in ln:
                if inb(p): seg.append(p)
                else:
                    if len(seg) > 1: segs.append(seg)
                    seg = []
            if len(seg) > 1: segs.append(seg)
    out = []
    for s in segs:
        s = rdp(s, EPS)
        if len(s) >= 2: out.append([round(v, 3) for p in s for v in p])
    OUT.write_text(json.dumps(out, separators=(",", ":")))
    print(f"{len(out)} polylines -> {OUT}")

if __name__ == "__main__":
    main()
