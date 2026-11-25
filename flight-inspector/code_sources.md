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
  - The receiver height is 0 m. A gateway antenna at height hᵣ adds its own horizon (≈ 4.12 √hᵣ km,
      e.g. +16 km at 15 m). `radioHorizonKm(h, rxM)` takes that height if needed.
  - Terrain is ignored (smooth Earth).
  - k = 4/3 is a long-term median. Real refractivity gradients vary (ITU-R P.453), and ducting can extend the range.
  - The horizon is a geometric line-of-sight limit, not a link budget. Whether a gateway actually decodes
      the frame depends on the SF, path loss and noise.

## Data

### Basemap: coastlines, borders, lakes, cities
- Built by `scripts/build-basemap.mjs` (`npm run basemap`) from Natural Earth 1:10m, public domain:
  `ne_10m_coastline`, `ne_10m_admin_0_boundary_lines_land`, `ne_10m_lakes`, `ne_10m_populated_places_simple`.
  https://www.naturalearthdata.com/ (GeoJSON from https://github.com/nvkelso/natural-earth-vector)
- Lines are simplified with Ramer–Douglas–Peucker at 0.004° (~300–450 m), so they are for orientation and
  not for measuring. Ramer, U. (1972), *Computer Graphics and Image Processing* 1(3), 244–256;
  Douglas, D. & Peucker, T. (1973), *Cartographica* 10(2), 112–122.
- City labels: places with Natural Earth `pop_max` ≥ 50 000 (metropolitan-area population estimate).
  Natural Earth's places layer is a cartographic selection, so a few towns above the threshold are missing
  (e.g. Randers, Kolding). Labels appear by zoom level: ≥ 1 M always, ≥ 250 k at mid zoom, ≥ 50 k up close.

### Gateway locations
- From the TTN gateway registry and the reception metadata (`scripts/build_flight.py`), plus
  `../gateways.csv` merged in by `scripts/merge_gateways.py`. The CSV has no altitude column, so those
  gateways get an altitude of 0 m. That only affects slant distance, by under 0.1 %.

### Lost-uplink spreading factor
- `build_flight.py`: SF = 7 + (f_cnt mod 6), from the node's fixed SF cycle (firmware configuration, not a formula).
