# Sources for formulas and data

Every calculation in the flight inspector that a result depends on, with the code that does it and
where the method comes from.

## Geometry

### Great-circle distance (haversine)
- Code: `haversineKm()` in `src/lib/geo/projection.ts`. Used for gateway ground distances (`finalize.ts`).
- Spherical Earth, mean radius R = 6371.0088 km (IUGG mean radius R₁).
- Sinnott, R. W. (1984). "Virtues of the Haversine". *Sky and Telescope* 68(2), 159.
- Moritz, H. (2000). "Geodetic Reference System 1980". *Journal of Geodesy* 74, 128–133 (source of R₁).
- Spherical rather than ellipsoidal: the error is up to ~0.5 % compared with WGS84 geodesics (Karney 2013, below).

### Slant distance
- Code: `finalize.ts`, `d = hypot(groundDistance, Δaltitude)`.
- A flat-Earth Pythagorean approximation. The error is under 0.1 % for the distances and altitudes in these flights.

### Destination point (geodesic circles)
- Code: `destination()` in `src/lib/geo/projection.ts`. Used to draw the radio horizon and the reach ring as
  true circles of constant great-circle distance around the balloon.
- Direct problem on the sphere: φ₂ = asin(sin φ₁ cos δ + cos φ₁ sin δ cos θ),
  λ₂ = λ₁ + atan2(sin θ sin δ cos φ₁, cos δ − sin φ₁ sin φ₂), δ = d/R.
- Snyder, J. P. (1987). *Map Projections: A Working Manual*. USGS Professional Paper 1395, ch. 5 (spherical trigonometry).
  https://doi.org/10.3133/pp1395
- Karney, C. F. F. (2013). "Algorithms for geodesics". *Journal of Geodesy* 87, 43–55 (ellipsoidal reference).

### Azimuthal equidistant projection
- Code: `azimuthalEquidistant()` in `src/lib/geo/projection.ts`. All map drawing goes through this projection.
- Snyder (1987), ch. 25 "Azimuthal Equidistant projection", spherical forward and inverse formulas.
- Distances and bearings from the projection centre (the middle of the flight) are exact. Other distances
  have a scale error that stays under about 1 % within 500 km. Distances shown as numbers are always
  computed with haversine, never measured on the map.

## Radio

### Radio horizon
- Code: `radioHorizonKm()` in `src/lib/geo/projection.ts`. Drawn under the balloon and shown in the HUD.
- d = kR · acos(kR / (kR + h)) with effective Earth radius factor k = 4/3, for a receiver at ground level.
  For h ≪ R this reduces to the usual d ≈ 4.12 √h km (h in metres).
- ITU-R P.834-9 (2017). *Effects of tropospheric refraction on radiowave propagation*, §1 (effective
  Earth radius, k = 4/3 for the standard atmosphere). https://www.itu.int/rec/R-REC-P.834
- ITU-R P.453-14 (2019). *The radio refractive index*, for the reference atmosphere behind k = 4/3.
- Assumptions to keep in mind:
  - Both k (1 = geometric line of sight, 4/3 = standard atmosphere) and the receiver antenna height can be
      changed in the Settings pane. The defaults are k = 4/3 and a receiver at 0 m.
  - With the default receiver height of 0 m, the horizon is a lower bound: a gateway antenna at height hᵣ adds its own horizon (≈ 4.12 √hᵣ km,
      e.g. +16 km at 15 m).
  - Terrain is ignored (smooth Earth).
  - k = 4/3 is a long-term median. Real refractivity gradients vary (ITU-R P.453), and ducting can extend the range.
  - The horizon is a geometric line-of-sight limit, not a link budget. Whether a gateway actually decodes
      the frame depends on the SF, path loss and noise.

## Data

### Basemap: coastlines, borders, lakes, cities
- Built by `scripts/build-basemap.mjs` (`npm run basemap`) from Natural Earth 1:10m, public domain:
  `ne_10m_coastline`, `ne_10m_admin_0_boundary_lines_land`, `ne_10m_lakes`, `ne_10m_populated_places_simple`.
  https://www.naturalearthdata.com/ (GeoJSON from https://github.com/nvkelso/natural-earth-vector)
- Land and lakes are drawn as filled areas from `ne_10m_land` and `ne_10m_lakes`. The polygons are clipped
  to the map box with Sutherland–Hodgman (Sutherland, I. E. & Hodgman, G. W. (1974), "Reentrant polygon
  clipping", *Communications of the ACM* 17(1), 32–42). They are triangulated in the browser with three.js
  `ShapeUtils` (earcut). The edge of the filled land is the simplified coastline, so it can sit a few hundred
  metres off the separately simplified coastline and border lines.
- Lines are simplified with Ramer–Douglas–Peucker at 0.004° (~300–450 m), so they are for orientation and
  not for measuring. Ramer, U. (1972), *Computer Graphics and Image Processing* 1(3), 244–256;
  Douglas, D. & Peucker, T. (1973), *Cartographica* 10(2), 112–122.
- City labels: places with Natural Earth `pop_max` ≥ 50 000 (metropolitan-area population estimate).
  Natural Earth's places layer is a cartographic selection, so a few towns above the threshold are missing
  (e.g. Randers, Kolding). Labels appear by zoom level: ≥ 1 M always, ≥ 250 k at mid zoom, ≥ 50 k up close.

### Gateway locations
- From the TTN gateway registry and the reception metadata (`scripts/build_flight.py`), plus
  `../gateways.csv` merged in by `scripts/merge_gateways.py`, altitudes included. Where the registry
  already had a gateway, the CSV agrees with it exactly (position and altitude). Gateways with no altitude
  get 0 m. Altitudes are as entered by the gateway owners: five are negative (−3 to −7 m, around Hamburg/Jork
  and Rostock) and are used as given.

### Lost-uplink spreading factor
- `build_flight.py`: SF = 7 + (f_cnt mod 6), from the node's fixed SF cycle (firmware configuration, not a formula).

## Figures

### Scale bar
- Code: `layoutScaleBar()` and `drawScaleBar()` in `src/lib/scene/figure.ts`. It is only drawn when the camera looks straight
  down (view direction within ~1.8° of vertical).
- Ground km per image pixel = 2 · h_camera · tan(fov/2) / image height (pinhole camera over a flat plane). The
  plane is the azimuthal equidistant map, so the bar is exact along lines through the projection centre.
  Elsewhere the projection's scale error (< 1 % within 500 km, see above) applies.

### PNG resolution
- `setPngDpi()` in `src/lib/scene/png.ts` writes the `pHYs` chunk (pixels per metre) and its CRC-32 as defined in
  the PNG specification, https://www.w3.org/TR/png/

### Data colours in paper-style exports
- Samples of the viridis (RSSI/SNR) and plasma (spreading factor) colour maps (S. van der Walt and N. Smith,
  matplotlib, released under CC0), which are perceptually uniform and readable with colour-vision deficiency. https://bids.github.io/colormap/

### Colours in the Paper theme
- Ascent `#0072B2` and descent `#D55E00` come from the Okabe–Ito palette, which colour-blind readers can tell apart.
  Okabe, M. & Ito, K. (2008). *Color Universal Design (CUD): How to make figures and presentations that are
  friendly to colorblind people*. https://jfly.uni-koeln.de/color/
- IEEE figure widths (3.5 in single column, 7.16 in double) and the 300 dpi minimum for colour and greyscale images
  come from the IEEE Author Center graphics guidelines. https://journals.ieeeauthorcenter.ieee.org/
