# TDoA solver research for the Øresund vessel pilot

Written 2026-10-03. Scope: Task 0 (solver options). Nothing here is implemented yet.

## 0. How to read this document

Every factual claim carries one of three tags.

- **[V]** Verified. I read the cited source (full text, official docs, API metadata) in this session.
- **[S]** Snippet only. I saw it in a search result or abstract but did not read the full source. Treat as a lead to re-check.
- **[R]** Recalled or derived. From my own knowledge or my own arithmetic. Not checked against a source. Re-check before it goes in the thesis.

Source keys such as `[Pospisil2020]` point to section 12. Bibliographic data (authors, year, venue, pages, DOI) for every reference was checked against Crossref, so the *existence* of each paper is verified. The *content* of the classic 1976 to 2008 papers is tagged [R] unless noted, because I did not read them.

PyPI and GitHub facts were fetched on 2026-10-03 from the PyPI JSON API and the GitHub REST API.

## 1. Summary and recommendation

- **Recommended set:** implement three estimators behind one interface, plus a robust wrapper.
  - **Baseline:** coarse-to-fine **grid-search maximum likelihood**. Global, needs no starting point, exposes ambiguity and gives a likelihood surface.
  - **Main solver:** **weighted nonlinear least squares** (Foy-style Gauss-Newton, run through `scipy.optimize.least_squares` with an analytic Jacobian). This is the maximum likelihood estimator under Gaussian timing noise, and it gives a covariance, DOP and residuals.
  - **Comparison:** **Chan and Ho (1994)** closed-form two-step weighted least squares. The classic textbook method, and it doubles as a starting point for the main solver.
  - **Robust wrapper:** residual-based gateway-subset rejection (exhaustive consensus over gateway subsets, since we have few gateways) plus an optional robust loss. Applies to all three.
  - **Evaluation-only baseline:** SNR-weighted centroid of the receiving gateways.
- **Skip:** Fang (subsumed by Chan for 3 gateways, no redundancy), spherical intersection and interpolation and Friedlander (higher variance, only useful as an initializer), semidefinite relaxations, scikit-learn RANSAC, learning-based methods. Tracking filters are described only (section 6).
- **Libraries:** `numpy`, `scipy`, `pyproj` (or `pymap3d`), `pytest`. No maintained, general TDoA package was found, so the estimators are written by us (section 9).
- **Biggest risk is hardware, not algorithms.** Useful accuracy needs gateways that deliver nanosecond-scale fine timestamps. Coarse timestamps are worth hundreds of metres to kilometres (section 2.3).

## 2. Problem model and what it implies

### 2.1 Measurement model

- Gateway `i` at known position `g_i` reports arrival time `t_i = |x - g_i| / c + b_i + e_i`, where `x` is the vessel, `b_i` is a per-gateway bias (cable delay, calibration, multipath) and `e_i` is noise. [R]
- The node's own clock never enters, because only differences between gateways are used. This matches the project statement. [R]
- Pick a reference gateway `r`. TDoA is `d_i = t_i - t_r` for `i != r`, so N gateways give N-1 independent measurements. [R]
- If the noise on each `t_i` is independent with variance `sigma^2`, the differences are correlated, with covariance `sigma^2 (I + 11^T)` for a single reference. [R, derived]
  - Consequence: a correctly weighted maximum likelihood fit gives the **same answer for any reference choice**. Closed-form methods do not have this property, and the reference choice is known to matter for them. [R] Kitic et al. note that choosing the reference is "not always straightforward" and tested different choices. [V, Kitic2020]

### 2.2 Degrees of freedom, minimum gateways, 2D versus 3D

- Vessel at known sea-level height means two unknowns `(x, y)`. With N gateways there are N-1 measurements, so redundancy is **N - 3**. [R, derived]
  - **N = 3:** exactly determined. A fix is possible, but there are **no residuals**, so no outlier test and no convergence check beyond "a solution exists". The two hyperbola branches can intersect in zero, one or two points. [R]
  - **N >= 4:** over-determined, residual-based quality checks become meaningful.
- Fully 3D (unknown height) needs more: unconstrained linear least squares in 3D needs 5 sensors, meaning 4 range differences. [V, Kitic2020]
- Pospisil et al. state Fang's method needs exactly 3 gateways, Chan's works with 3 or 4, and their implementations of spherical intersection, linear least squares and Foy need at least 4. [V, Pospisil2020] (Foy in 2D is mathematically solvable with 3, so the "4" is a property of their implementation.)
- **Node height is a solver input, not a hard-coded sea level (team request, 2026-10-04).** The node may sit on a pole on a ship, so the solver takes a node height as a parameter with three modes:
  - `fixed`: one value per run (`runs.node_antenna_height_m`), the default.
  - `from_payload`: per-uplink GPS altitude from the payload (`uplinks.gps_altitude_m`), useful for testing, but it is noisy, typically tens of metres for a consumer GNSS receiver [R].
  - `estimate`: height as a third unknown. **Not recommended**: the sensitivity of range to node height is roughly `dz / r`, about 1e-3 at 10 km, so a 10 ns (3 m) timing error becomes a height error of kilometres. It also needs at least 4 gateways. [R, derived] Could be tried experimentally for the thesis.
  - Keep the vertical reference consistent. NMEA altitude is normally above mean sea level, while surveyed gateway heights may be ellipsoidal (`gateways.height_reference`). The geoid offset in this region is of the order of 40 m [R, to be checked], which changes ranges by well under a metre at these distances, but the code should convert or warn rather than mix references silently.
- Gateway height versus a sea-level node: for a height difference `dz = 50 m` at horizontal range `10 km`, the slant range differs from the horizontal range by about `dz^2 / (2 r) = 0.125 m`. [R, derived] This is far below the expected timing noise, so heights matter little for accuracy. They still belong in the model because the 3D range is exact and cheap.
- **Frame choice (for Task 2):** light travels a straight chord, so ECEF or a local ENU frame gives exact ranges. UTM zone 33N distorts distances by roughly `1e-4` at Øresund longitudes (about 1 m per 10 km), and atmospheric refractivity is of the order `3e-4` (about 3 m per 10 km). [R, both derived or recalled, verify with pyproj in Task 2] These are small next to nanosecond-class timing noise but not next to a very good one. Recommendation: local ENU or ECEF internally, UTM only for plotting.

### 2.3 Timing resolution and the noise guide

- One LoRa chip at 125 kHz lasts 1 / 125000 s = 8 microseconds, and light travels `c * 8 us = 2.4 km` in that time. [R, arithmetic from the project brief, c = 299792458 m/s]
- The SX1301-based gateway in Pospisil et al. had **1 microsecond** timestamp resolution, about 300 m of light travel. [V, Pospisil2020] Their field results were poor for that reason (section 7).
- Fargas and Petersen had gateway timestamps with microsecond accuracy, "around 300 meters", and modified a binary to get nanoseconds, "0.3 meters" per ns. [V, Fargas2017]
- Semtech says the SX1303 "introduces" a Fine Timestamp feature that stores arrival time at nanosecond resolution and quotes **75 to 150 m** typical location accuracy depending on channel conditions and gateway count. [V, SemtechBlog2020] This is a vendor claim, not a measurement.
- LoRa Alliance whitepaper, multipath-free case: better than **3 m** in conducted tests at 25 dB above sensitivity, degrading to **60 m** at sensitivity. GNSS time base error is about **25 ns (under 10 m)** with good GNSS reception. [V, LoRaAlliance2018]
- Bandwidth limits TDoA precision through the Cramer-Rao bound. Pospisil et al. give the bound as a function of signal bandwidth and SNR (their Eq. 2 and Fig. 3: wider bandwidth, better bound). [V, Pospisil2020] The standard form is that timing standard deviation scales like `1 / (rms bandwidth * sqrt(SNR * N))`. [R]
- **Suggested mock timing sigma range:** 10 ns (best case, about 3 m) to 1 microsecond (coarse timestamps, about 300 m), with a default near 100 ns (about 30 m). [R, my suggestion, sets the scale from the figures above]
- **Multipath and NLOS bias is one-sided.** The LoRa Alliance whitepaper reports that on average timestamps are **late**, errors can be negative but never below `-1/bandwidth`, and bias and spread both grow as the propagation environment degrades. [V, LoRaAlliance2018] The mock generator should therefore use a positive-skewed error for NLOS or reflected cases, not pure Gaussian.

## 3. Method survey

Legend for the table: "CRB" is the Cramer-Rao bound. "Needs init" means it needs a starting position. All statements about the 1976 to 2008 papers' own content are [R] unless a [V] source is given.

| Method | Min. gateways (2D, fixed height) | Reference choice | Noise behaviour and CRB | Poor or collinear geometry | Outlier and NLOS | Uncertainty | Difficulty |
|---|---|---|---|---|---|---|---|
| **Foy 1976 Taylor series** | 3 (exact), more for redundancy | Matters unless full covariance is used | Iterative linearization. Reaches CRB when it converges to the global minimum and weights are right [R] | Sensitive. Iterative schemes are sensitive to initialization and ill-conditioning [V, Kitic2020]. May not converge from a bad start [S] | Not robust by itself | Yes: `(J^T R^-1 J)^-1` [R] | Low to medium |
| **Fang 1990** | Exactly 3 [V, Pospisil2020] | Fixed reference | Closed form via a quadratic, cannot use redundant data [S] | Quadratic can give two roots [R] | Not robust | No | Low |
| **Chan and Ho 1994** | 3 (works with 3 or 4 in Pospisil's implementation [V]) | Matters | Closed-form two-step weighted least squares. Attains the CRB at moderate to high SNR, then a **threshold effect**: performance falls quickly at low SNR [V, Kitic2020]. Abstract: approximate ML, attains CRB near the small error region, higher noise threshold than divide and conquer [S, ChanHo1994 via Semantic Scholar] | Degrades with bad geometry. Needs a position-dependent weighting matrix [R] | Not robust | Approximate closed-form covariance [R] | Medium |
| **Spherical intersection (Schau and Robinson 1987)** | 4 in Pospisil's implementation [V] | Matters | Closed form. Cheaper but less accurate than Chan [S] | Poor | Not robust | No | Low |
| **Spherical interpolation (Smith and Abel 1987)** | 4 in 2D, 5 in 3D for the unconstrained LS [V, Kitic2020] | Matters | The unconstrained LS estimate "is known to have a large variance compared to the CRB" [V, Kitic2020]. Chan and Ho report it is clearly worse than theirs [S] | Poor | Not robust | No | Low |
| **Friedlander 1987** | Linear LS family | Matters | Linear-correction family, same story as SI [R] | Poor | Not robust | No | Low |
| **Squared-range LS, SR-LS (Beck, Stoica and Li 2008)** | 3 | Matters | Global solution of the constrained problem, "orders of magnitude" more accurate than unconstrained LS at higher cost [V, Kitic2020 reporting Beck and Stoica] | Better than unconstrained LS [R] | Not robust | No | Medium to high |
| **Nonlinear least squares, Gauss-Newton or Levenberg-Marquardt** | 3 | Reference-invariant if full covariance used [R] | ML under Gaussian noise. Attains CRB when converged to the global minimum [R] | Hyperbolic ambiguity creates **multiple local minima**. Needs a good start or multi-start [R] | Robust losses available in SciPy (section 4) | Yes, from `J` [R] | Low with SciPy |
| **Maximum likelihood with grid search** | 3 | Reference-invariant with full covariance | Exact ML on the grid. Fine grid needed, coarse-to-fine refinement fixes cost [R] | Handles it well: shows the whole likelihood surface and all ambiguous minima [R] | Easy to add robust cost | Yes: from the likelihood surface [R] | Very low |
| **Convex relaxations (SDP, SOCP)** | 4+ | Varies | Near-ML without initialization but expensive [V, Kitic2020] | Reported more robust to bad geometry [V, Kitic2020] | Robust versions exist [V, Kitic2020] | No | High (needs `cvxpy` or similar) |

Notes that matter for this project:

- **Chan's computed fix is not always usable.** Pospisil et al. found large failures: mean error 1.4 km and maximum above 13 km on raw output, with filtering needed. [V, Pospisil2020] Their gateways had only 1 microsecond resolution, but it shows how fast unfiltered closed-form output degrades.
- **Pospisil et al. compared five algorithms in simulation** (Fang, Chan, spherical intersection, linear least squares, Foy). Chan and Foy were the most accurate and were carried into the field test. [V, Pospisil2020] Chan with 3 gateways beat Fang by about 10 m in their mean absolute error. [V, Pospisil2020]
- **Fargas and Petersen** used a linear multilateration for 4 gateways and an "iterative" method that is actually a **grid search** over latitude and longitude with a 0.0001 degree step (about 11 m), and found the grid version better because candidates always stayed inside the search area. [V, Fargas2017] That supports the grid baseline.

## 4. Robust variants

- **Weighting.** Weight each gateway by an SNR-derived noise estimate. Low SNR means larger timing variance (CRB depends on SNR [V, Pospisil2020]). The exact SNR to sigma mapping is an assumption we have to calibrate on data, not a known law. [R]
- **Robust loss.** `scipy.optimize.least_squares` supports `loss` in `linear`, `soft_l1`, `huber`, `cauchy`, `arctan`. `soft_l1` is described as "usually a good choice for robust least squares", `cauchy` "severely weakens outliers influence, but may cause difficulties in optimization". Method `lm` supports only the linear loss. `f_scale` sets the inlier margin. [V, SciPy docs]
- **RANSAC.** The original is Fischler and Bolles. [V-meta] scikit-learn's `RANSACRegressor` "only supports regression estimators" with `fit`, `predict` and `score`, so it does not fit a nonlinear multilateration model directly. [V, sklearn docs] We would write our own loop anyway.
- **Recommended robust scheme for few gateways: exhaustive subset consensus.** With N up to about 8 there are at most `C(8,3) = 56` three-gateway subsets. Solve each (or each leave-one-out subset), score the remaining gateways by residual, keep the largest consistent set. Deterministic, cheap and explainable. [R] It needs N >= 4 to detect an inconsistency and N >= 5 to tell which gateway is bad, because 4 gateways leave one degree of freedom. The implementation therefore rejects an inconsistent 4-gateway fix rather than guessing.
- **Statistical outlier tests.** Fargas and Petersen removed bad TDoA samples with the Generalized ESD test (Grubbs and Tietjen-Moore are alternatives). [V, Fargas2017] This works on repeated samples at a static spot, not on a single fix.
- **Filtering after the fact.** Pospisil et al. applied moving median plus averaging and cut the maximum error from over 13 km to about 1300 m, ending at a mean of 543 m and a median of 424 m for about half of the test cases. [V, Pospisil2020]

## 5. Geometry, DOP and the Cramer-Rao bound

- **GDOP is the right geometry metric for TDoA too.** The LoRa Alliance whitepaper frames gateway placement with GDOP, shows error ellipses that are longer along directions with low gateway density, notes accuracy is best in the middle of a square of four gateways, and says HDOP rises very quickly outside the gateway hull. [V, LoRaAlliance2018]
- **Expected consequence for Øresund.** Gateways on both coasts give a good baseline across the strait but weak geometry along the strait, and extrapolation to the north or south of the gateway set blows up the error. [R, my inference from the above, to be checked with a DOP map in Task 3]
- **Definition to use.** With position Jacobian `J` (rows are differences of unit vectors from the gateways to the vessel), noise covariance `R`, the Gaussian CRB covariance is `(J^T R^-1 J)^-1`. Define horizontal DOP as `sqrt(trace(cov)) / sigma` using the same `sigma` as the range noise. [R] This is also what the NLLS solver reports as its uncertainty.
- **Related literature to cite:** Levanon (2000, "Lowest GDOP in 2-D scenarios") and Yang and Scheuing (2005, CRB and optimum array geometry for TDoA) [V-meta for both, content R]. A general geometry analysis of TDoA maps is arXiv 1402.2642 [S].
- **Closeness to CRB:** Chan and Ho is the classic "attains the CRB near the small-error region" estimator [S, V for the threshold effect via Kitic2020]. Properly weighted NLLS and grid ML attain it asymptotically when they find the global minimum [R]. Linear LS and SI do not [V, Kitic2020].

## 6. Tracking (thesis scope, no implementation)

- **Kalman, EKF, UKF with a vessel motion model.** A constant-velocity or coordinated-turn model suits a vessel. The LoRa Alliance whitepaper says Kalman filtering estimates location and speed from sparse noisy fixes, improves when the filter knows an end-device speed profile, and map-matching helps. [V, LoRaAlliance2018]
- **Evidence it helps.** Podevijn et al. (2018): raw TDoA median 200 m and 90th percentile below 480 m, improved to median 75 m and 90th percentile below 180 m after using road map and speed. [V abstract, Podevijn2018] Their later work adds a compass. [V-meta, Podevijn2020] Bakkali et al. used a Kalman filter for LoRaWAN end points. [V-meta, Bakkali2017]
- **Particle filter** handles the multimodal hyperbolic ambiguity better than an EKF, at higher cost. [R]
- **Interacting multiple model (IMM)** for transects versus stationary stops fits the planned track shape. [R]
- **Libraries:** `FilterPy` is stale (section 9). `pykalman`, `Stone Soup` or a 30-line NumPy Kalman filter are the options.

## 7. Practice: how real LoRaWAN geolocation works

### 7.1 Architecture

- The LoRa Alliance whitepaper (dated January 2018): transmissions received by three or more gateways need not be special geolocation transmissions. The network server groups all receptions of a frame with their timestamps and requests a solver, which computes time-of-reception differences between gateway pairs. Gateways need accurate time synchronization. [V, LoRaAlliance2018] This is exactly our flow, with the solver being our offline code.

### 7.2 What the platforms expose

- **ChirpStack.** Geolocation is offered through the LoRa Cloud integration, and the docs say ChirpStack exposes "gateway location, RSSI, SNR and fine-timestamp (if supported by the gateway) in every uplink event", so you can implement your own resolver. For TDoA, the gateway must support fine-timestamp, and if applicable it must be encrypted by the packet forwarder. [V, ChirpStackGeo]
  - Proto fields in `gw.UplinkRxInfo`: `gateway_id`, `uplink_id`, `gw_time`, `ns_time`, `time_since_gps_epoch`, `fine_time_since_gps_epoch` (comment: "can be used for TDOA based geolocation"), `rssi`, `snr`, `channel`, `rf_chain`, `board`, `antenna`, `location`, `fine_timestamp_type` (NONE, ENCRYPTED, PLAIN) and an encrypted or plain fine-timestamp payload. `UplinkEvent` carries `repeated gw.UplinkRxInfo rx_info`, plus `f_cnt`, `dev_addr`, `dr`, `data`. [V, chirpstack proto files]
  - A community post running ChirpStack with SX1303 concentrators, concentratord and mqtt-forwarder shows real JSON with `fineTimeSinceGpsEpoch` such as `"0.841145814s"` per gateway and says each base station attaches a high-accuracy timestamp. [V, ChirpStackForum21017] Note that the two example gateways there report values 159 ns apart, which is the kind of data our schema must hold.
- **The Things Stack (TTS).** `RxMetadata` has `gateway_ids`, `time` ("accuracy is undefined"), `timestamp` (concentrator, microseconds), **`fine_timestamp` (nanoseconds)**, `encrypted_fine_timestamp` and key id, `rssi`, `channel_rssi`, `snr`, `frequency_offset`, `location`, `uplink_token`, `channel_index`, `gps_time`, `received_at`. Location sources include `SOURCE_LORA_TDOA_GEOLOCATION`. [V, TTS metadata.proto]
  - TTS contains a LoRa Cloud Geolocation application package whose request builder builds a single-frame request from rx metadata, with per gateway uplink fields `gatewayId`, `rssi`, `snr`, `toa`, `antennaId`, `antennaLocation`. [V, TTS loragls package docs v3.36.2]
  - **Not verified:** whether the public TTN community network passes `fine_timestamp` through to webhooks and MQTT. The documented uplink JSON example shows no fine timestamp, but an example is not proof of absence. [V for the example, open for the behaviour]
- **Semtech LoRa Cloud Geolocation.** Accepts TOA and/or RSSI and SNR plus gateway locations. Input per gateway: id, latitude, longitude, altitude. Per reception: gateway id, antenna id, TOA, RSSI, SNR. Output: latitude, longitude, altitude, **`accuracy` (integer, metres)**, `algorithmType` (Rssi, Tdoa, Wifi), `numberOfGatewaysReceived`, `numberOfGatewaysUsed`. TDoA needs "at least three gateways" with fine timestamps. Multi-frame mode combines several frames from a static device into one estimate and is described as better than averaging single-frame fixes. [V, Semtech LoRa Cloud docs]
  - What it does **not** expose: DOP, residuals, covariance, solver internals, convergence. Our solver should expose more.
- **Kerlink.** Wanesy geolocation is multilateration on time-stamped signals from three or more gateways [S, Kerlink marketing page]. The iStation has no fine timestamp, the Wirnet iBTS does, with the format documented in a Kerlink protocol text. [S, via ChirpStack forum and search snippet]
- **Gateway hardware.** Semtech presents Fine Timestamp as new in the SX1303 and the SX1303 as pin-compatible with the SX1302. [V, SemtechBlog2020] Recalled and not verified: the SX1302 lacks it, so an SX1302 gateway would be coarse. [R] A RAK guide on enabling fine timestamp exists but returned HTTP 403, so its content is unread.

### 7.3 Published LoRa TDoA results (calibration for our expectations)

| Study | Setup | Result | Tag |
|---|---|---|---|
| Fargas and Petersen 2017 | Kerlink gateways, GNSS-synced, 4 gateways, static spots in Denmark, grid search and linear multilateration, Generalized ESD outlier removal | About 100 m static after averaging, nanosecond timestamps after modifying a binary | [V] |
| Podevijn et al. 2018 | Public LoRa network, walking, cycling, driving, several SF | Median 200 m, 90th percentile below 480 m raw. With tracking, median 75 m, 90th percentile below 180 m | [V abstract] |
| Pospisil et al. 2020 | Own low-cost SX1301 gateways with GNSS PPS, 1 microsecond resolution, Chan and Foy | Raw mean 1.4 km, max above 13 km. With filtering, mean 543 m and median 424 m for about half of the cases | [V] |
| Semtech 2020 blog | SX1303 fine timestamp | 75 to 150 m, vendor claim | [V as claim] |
| LoRa Alliance whitepaper 2018 | Conducted and mobile tests | Better than 3 m conducted at +25 dB, 60 m at sensitivity, timestamps late on average in multipath | [V] |
| Muppala 2021 | Standalone GNSS-free TDoA using a stationary sync node, error over a gateway triangle, effect of timing resolution | Simulation and analysis | [V abstract] |
| Maul et al. 2024 | SDR and Cloud-RAN testbed, urban | Time synchronization about 200 ps | [V abstract] |
| Bouras et al. 2020 | TDoA for search and rescue over LoRaWAN | Not read | [V-meta only] |

**Nothing found about vessels at sea.** Searches returned LoRaWAN marine connectivity studies and an Azores coverage study, but no TDoA positioning of a vessel with coastal gateways. [S, search results] This is the gap the project fills, and it is worth stating as a literature finding after a more systematic search for the thesis.

### 7.4 Survey papers

- Guvenc and Chong (2009), survey of TOA-based localization and NLOS mitigation. [V-meta]
- Gustafsson and Gunnarsson (2005), positioning with wireless networks. [V-meta]
- Stoica and Li (2006), lecture notes on source localization from range-difference measurements. [V-meta]
- Kitic, Gaultier and Pallone (2020), multilateration survey and benchmark, written for audio but covers the estimator families in detail. [V]
- A 2016 *Review of Scientific Instruments* review of source localization with TOA and TDOA (Rev. Sci. Instrum. 87, 041502) appeared in search results. [S, not read]

## 8. What the thesis can claim from this section

- Our unusual conditions are favourable (near line of sight over water) and unfavourable (long ranges, gateways confined to two coastlines, poor geometry along the strait, vessel motion, sparse GNSS-timed gateways). [R]
- Expected error is dominated by timestamp resolution and geometry, not by estimator choice, once a proper ML-type estimator is used. The estimator comparison matters most under poor geometry and with outliers. [R, hypothesis to test in Task 3]

## 9. Python libraries

All data from PyPI and GitHub on 2026-10-03 [V]. "Fit" is my judgement [R].

| Library | Latest on PyPI (date) | License | Activity | Fit for this project |
|---|---|---|---|---|
| **numpy** | 2.5.3 (2026-09-06), requires Python >= 3.12 | BSD-3-Clause AND others | Active | Core. |
| **scipy** | 1.18.1 (2026-08-21), requires Python >= 3.12 | BSD | Last GitHub push 2026-10-02 | Core: `least_squares` with `trf`, `dogbox`, `lm` and robust losses. |
| **pyproj** | 3.8.0 (2026-09-05) | MIT | Push 2026-09-16 | Good for geodetic to ECEF, ENU, UTM. |
| **pymap3d** | 3.2.0 (2025-07-08) | BSD | Push 2026-06-22 | Lightweight alternative for ECEF and ENU. Single maintainer. |
| **utm** | 0.9.0 (2026-07-27) | MIT | Push 2026-09-27 | Only UTM, not needed if pyproj is used. |
| **geographiclib** | 2.1 (2025-08-21) | MIT | Stable | Geodesic distances for evaluation. |
| **scikit-learn** | 1.9.1 (2026-09-10) | BSD-3-Clause | Very active | RANSAC does not fit (regression estimators only [V]). Not needed. |
| **lmfit** | 1.3.4 (2025-07-19) | BSD-3-Clause per PyPI, GitHub shows NOASSERTION | Push 2026-08-03 | Nice parameter objects, but SciPy suffices. |
| **FilterPy** | 1.4.5 (2018-10-10) | MIT | Last GitHub push 2024-02-07, no release since 2018 | **Stale.** Avoid as a dependency for new work. Fine as a reference for textbook code. |
| **pykalman** | 0.11.2 (2026-01-31) | BSD-style (license text on PyPI, GitHub shows NOASSERTION) | Push 2026-04-20 | Works for a later tracking step. Check license wording before use. |
| **Stone Soup** | 1.9.1 (2026-06-24) | MIT | Push 2026-10-01 | Tracking framework from UK Dstl. Candidate for the tracking part. Whether it ships TDoA measurement models was **not checked**. |
| **pyroomacoustics** | 0.10.1 (2026-05-01) | MIT (GitHub) | Active | Audio-focused. Has an `experimental.localization` module [S]. Wrong abstraction for us. |
| **cvxpy** | 1.9.3 (2026-09-19) | Apache-2.0 | Active | Only if we wanted convex relaxations. Out of scope. |
| **SQLAlchemy / pydantic / pytest** | 2.1.3 / 2.13.5 / 9.1.1 | MIT | Active | For Tasks 1 and 2. |

**Dedicated TDoA or multilateration packages.** PyPI lookups for the names `multilateration`, `tdoa` and `pytdoa` returned 404. `trilateration` 1.0 (2017) is unrelated. A GitHub search for Python TDoA repositories found small, mostly dormant projects and I did **not** review their code: `AlexisTM/MultilaterationTDOA` (25 stars, last push 2023-01, MIT), `vineeths96/TDOA-Localization` (last push 2020-07, MIT), `petrokn/LocalizationTDOA` (2018, MIT), `xiongyihui/tdoa` (GCC-PHAT signal processing, not multilateration), `swkrueger/Thrifty` (GPL-3.0). There are also new LoRa TDoA repositories from 2026 with very few stars (`pidler/lora-geolocation`, `DiegoCoria0/LoRaWAN-TDoA-Tracker`, `khengari77/HALO`), none reviewed. [V for metadata only]

**Conclusion:** no dependency worth adopting for the estimators. We write them ourselves on top of NumPy and SciPy. What we must write:

- Frame conversion helpers and the TDoA residual and Jacobian.
- Grid search, Gauss-Newton and Chan-Ho.
- Covariance, DOP and residual diagnostics.
- Gateway-subset consensus.

**Python version note.** NumPy 2.5.x and SciPy 1.18.x need Python 3.12 or newer. The brief says 3.11 or newer. The dev machine has Python 3.12.10 on `PATH`. No scientific packages were installed in the default interpreter. If 3.11 compatibility matters, pin older NumPy and SciPy releases. Otherwise target 3.12 or newer.

## 10. Comparison and recommendation

Scores are my judgement [R], relative within the set (high is better, except effort).

| Criterion | Grid ML | Weighted NLLS (Foy-style) | Chan and Ho | Subset consensus wrapper |
|---|---|---|---|---|
| Accuracy | High up to grid step, refine to match NLLS | High (ML) | High at moderate SNR, drops at low SNR | Improves the base method when outliers exist |
| Robustness to noise and bad geometry | Highest, no starting point | Medium, needs a start | Medium, threshold effect | High |
| Uncertainty output | Yes, from the likelihood surface | Yes, from `J` | Approximate | Inherits |
| Simple to implement and explain | Highest | High | Medium | High |
| Library health | NumPy only | SciPy, healthy | NumPy only | NumPy only |
| License | BSD | BSD | BSD | BSD |
| Needs N >= 4 to detect, N >= 5 to identify a bad gateway | No (works at 3) | No | No | **Yes** |

**Proposal for Task 2 (awaiting your approval):**

1. `grid_ml` as the baseline, coarse-to-fine, reporting the whole-surface ambiguity (second minimum if any).
2. `wls_gauss_newton` as the main method (SciPy `least_squares`, analytic Jacobian, full TDoA covariance, optional robust loss, start from `grid_ml` or Chan).
3. `chan_ho` as the closed-form comparison and optional initializer.
4. `subset_consensus` wrapper around any of the above, active when N >= 4.
5. `centroid` for evaluation only.

**Node height option for all solvers:** each solver takes `node_height_mode` (`fixed` or `from_payload`) and a height value, and the chosen mode and value are written into `position_estimates.params_json`. The mock generator also gets a configurable node height, so tests can check that a wrong assumed height degrades accuracy only slightly.

**Reference gateway rule to document:** use the gateway with the highest SNR as the reference (a common practical choice [R]), and note that the weighted ML methods do not depend on this choice while Chan does.

**Explicitly skipped, with reasons:** Fang (3 gateways only, no redundancy), spherical intersection, spherical interpolation and Friedlander (high variance, only useful as initializers), SR-LS and SDP relaxations (complexity beyond a pilot), scikit-learn RANSAC (wrong estimator type), learned or fingerprint methods, and any tracking implementation.

## 11. Open items and things I could not verify

- Whether the TTN community network forwards fine timestamps to webhooks and MQTT.
- How the ChirpStack v4 concentratord and gateway bridge handle key management for **encrypted** fine timestamps on non-SX1303 or Kerlink gateways. Only the v3-era wording was seen in a search snippet.
- Whether our chosen gateway hardware really delivers nanosecond-scale timestamps. This is one of your open decisions and the largest accuracy risk.
- Content of the classic papers (Foy, Fang, Chan and Ho, Smith and Abel, Friedlander, Beck et al.). Existence is verified, content is recalled.
- Whether Stone Soup offers TDoA measurement models.
- Full text of Podevijn et al. (Hindawi returned 403, so only the abstract was read) and of Bouras et al.
- The T-Beam board revision and LoRa chip (not part of Task 0, to be checked under Task 1).

## 12. References

All bibliographic data checked against Crossref on 2026-10-03.

**Estimators and theory**

- `[Foy1976]` W. H. Foy, "Position-location solutions by Taylor-series estimation," IEEE Trans. Aerosp. Electron. Syst. 12(2), 187-194, 1976. doi:10.1109/TAES.1976.308294
- `[Fang1990]` B. T. Fang, "Simple solutions for hyperbolic and related position fixes," IEEE Trans. Aerosp. Electron. Syst. 26(5), 748-753, 1990. doi:10.1109/7.102710
- `[ChanHo1994]` Y. T. Chan and K. C. Ho, "A simple and efficient estimator for hyperbolic location," IEEE Trans. Signal Process. 42(8), 1905-1915, 1994. doi:10.1109/78.301830
- `[HoChan1993]` K. C. Ho and Y. T. Chan, "Solution and performance analysis of geolocation by TDOA," IEEE Trans. Aerosp. Electron. Syst. 29(4), 1311-1322, 1993. doi:10.1109/7.259534
- `[SmithAbel1987a]` J. O. Smith and J. S. Abel, "Closed-form least-squares source location estimation from range-difference measurements," IEEE Trans. ASSP 35(12), 1661-1669, 1987. doi:10.1109/TASSP.1987.1165089
- `[SmithAbel1987b]` J. O. Smith and J. S. Abel, "The spherical interpolation method of source localization," IEEE J. Oceanic Eng. 12(1), 246-252, 1987. doi:10.1109/JOE.1987.1145217
- `[Friedlander1987]` B. Friedlander, "A passive localization algorithm and its accuracy analysis," IEEE J. Oceanic Eng. 12(1), 234-245, 1987. doi:10.1109/JOE.1987.1145216
- `[SchauRobinson1987]` H. C. Schau and A. Z. Robinson, "Passive source localization employing intersecting spherical surfaces from time-of-arrival differences," IEEE Trans. ASSP 35(8), 1223-1225, 1987. doi:10.1109/TASSP.1987.1165266
- `[Torrieri]` D. J. Torrieri, "Statistical theory of passive location systems." Crossref lists the 1990 book-chapter reprint (Autonomous Robot Vehicles, 151-166, doi:10.1007/978-1-4613-8997-2_13). I recall the original as IEEE Trans. Aerosp. Electron. Syst., 1984. [R]
- `[Beck2008]` A. Beck, P. Stoica and J. Li, "Exact and approximate solutions of source localization problems," IEEE Trans. Signal Process. 56(5), 1770-1778, 2008. doi:10.1109/TSP.2007.909342
- `[Stoica2006]` P. Stoica and J. Li, "Lecture notes: source localization from range-difference measurements," IEEE Signal Process. Mag. 23(6), 63-66, 2006. doi:10.1109/SP-M.2006.248717
- `[Gillette2008]` M. D. Gillette and H. F. Silverman, "A linear closed-form algorithm for source localization from time-differences of arrival," IEEE Signal Process. Lett. 15, 1-4, 2008. doi:10.1109/LSP.2007.910324
- `[Huang2001]` Y. Huang, J. Benesty, G. W. Elko and R. M. Mersereau, "Real-time passive source localization: a practical linear-correction least-squares approach," IEEE Trans. Speech Audio Process. 9(8), 943-956, 2001. doi:10.1109/89.966097
- `[Levanon2000]` N. Levanon, "Lowest GDOP in 2-D scenarios," IEE Proc. Radar Sonar Navig. 147(3), 149-155, 2000. doi:10.1049/ip-rsn:20000322
- `[YangScheuing2005]` B. Yang and J. Scheuing, "Cramer-Rao bound and optimum sensor array for source localization from time differences of arrival," ICASSP 2005, vol. 4, 961-964. doi:10.1109/ICASSP.2005.1416170
- `[Fischler1981]` M. A. Fischler and R. C. Bolles, "Random sample consensus," originally Commun. ACM 24(6), 1981 [R]. Crossref lists the 1987 reprint in *Readings in Computer Vision*, 726-740, doi:10.1016/B978-0-08-051581-6.50070-2.
- `[Kitic2020]` S. Kitic, C. Gaultier and G. Pallone, "A comparative study of multilateration methods for single-source localization in distributed audio," arXiv:1910.10661v4, 2020. Full text read. [V]

**Surveys**

- `[Guvenc2009]` I. Guvenc and C.-C. Chong, "A survey on TOA based wireless localization and NLOS mitigation techniques," IEEE Commun. Surveys Tuts. 11(3), 107-124, 2009. doi:10.1109/SURV.2009.090308
- `[Gustafsson2005]` F. Gustafsson and F. Gunnarsson, "Mobile positioning using wireless networks," IEEE Signal Process. Mag. 22(4), 41-53, 2005. doi:10.1109/MSP.2005.1458284

**LoRa TDoA**

- `[Fargas2017]` B. C. Fargas and M. N. Petersen, "GPS-free geolocation using LoRa in low-power WANs," GIoTS 2017. doi:10.1109/GIOTS.2017.8016251. Full text read. [V]
- `[Podevijn2018]` N. Podevijn, D. Plets, J. Trogh, L. Martens, P. Suanet, K. Hendrikse and W. Joseph, "TDoA-based outdoor positioning with tracking algorithm in a public LoRa network," Wireless Commun. Mob. Comput. 2018. doi:10.1155/2018/1864209. Abstract read via Semantic Scholar. [V abstract]
- `[Podevijn2020]` N. Podevijn, J. Trogh, M. Aernouts et al., "Compass aided TDoA tracking in LoRaWAN networks," IEEE/ION PLANS 2020, 1420-1424. doi:10.1109/PLANS46316.2020.9110210
- `[Pospisil2020]` J. Pospisil, R. Fujdiak and K. Mikhaylov, "Investigation of the performance of TDoA-based localization over LoRaWAN in theory and practice," Sensors 20(19), 5464, 2020. doi:10.3390/s20195464. Full text read. [V]
- `[Bouras2020]` Bouras, Gkamas and Kokkinos, "Time difference of arrival localization study for SAR systems over LoRaWAN," Procedia Comput. Sci. 175, 292-299, 2020. doi:10.1016/j.procs.2020.07.043. Not read.
- `[Bakkali2017]` W. Bakkali, M. Kieffer, M. Lalam and T. Lestable, "Kalman filter-based localization for Internet of Things LoRaWAN end points," PIMRC 2017. doi:10.1109/PIMRC.2017.8292242. Not read.
- `[Muppala2021]` R. Muppala, "Feasibility of GNSS-free localization: a TDoA-based approach using LoRaWAN," arXiv:2107.14494, 2021. Abstract read. [V abstract]
- `[Maul2024]` T. Maul, J. Robert and S. Klob, "IoT Cloud RAN testbed for ultra-precise TDoA-based localization in LPWANs," VTC2024-Spring. doi:10.1109/VTC2024-Spring62846.2024.10683504, arXiv:2401.11435. Abstract read. [V abstract]
- `[LoRaAlliance2018]` LoRa Alliance, "Geolocation whitepaper," dated January 2018 in the document, hosted at lora-alliance.org/wp-content/uploads/2020/11/geolocation_whitepaper.pdf. Read via text extraction. [V]

**Platform documentation**

- `[ChirpStackGeo]` ChirpStack docs, Geolocation, https://www.chirpstack.io/docs/chirpstack/features/geolocation.html
- ChirpStack protobuf definitions `api/proto/gw/gw.proto` and `api/proto/integration/integration.proto` (master branch, read 2026-10-03).
- `[ChirpStackForum21017]` ChirpStack community forum, "Solution for resolving the geolocation of a LoRa sensor - SX1303 - Fine timestamp - TDoA", 2024-06-05.
- TTS `api/ttn/lorawan/v3/metadata.proto` (HEAD, read 2026-10-03) and Gateway Server API reference at thethingsindustries.com.
- TTS Go package `loragls/v3/api` (v3.36.2) on pkg.go.dev.
- Semtech LoRa Cloud documentation, Overview and Geolocation API Primitives (semtech.com/loracloud-documentation).
- `[SemtechBlog2020]` D. Katta, "Enhancing asset tracking with the LoRa SX1303 fine timestamp feature," Semtech blog, 14 Dec 2020.
- SciPy 1.18 `scipy.optimize.least_squares` and scikit-learn 1.9.1 `RANSACRegressor` documentation.
- Kerlink LoRaWAN Geolocation page (kerlink.com) [S].

## 13. Implementation notes (added after building Tasks 2 and 3)

What the code does that this document did not spell out:

- **Plausible area.** Every solver treats a fix outside the gateway bounding box plus a margin (50% of the span, at least 10 km) as not converged. Without this, weighted NLLS can run away to millions of metres when geometry is poor and noise is high, because the cost surface is lowest at infinity for some noisy data sets. Found in testing at 1 microsecond timing noise with 4 gateways.
- **Narrow minima on a coarse grid.** Timing noise of 100 ns makes the cost valley about 30 m wide, narrower than the 450 m coarse grid step, so plain sampling can step over it. Coarse candidates are therefore scored on a smoothed cost (extra variance equal to the grid step), then refined on the true cost.
- **Ambiguity with 3 gateways.** Two hyperbola intersections fit with zero residual, so the fix is a coin toss between two roots. Solutions within 4 chi-square units of the best are treated as equal, the one nearest the gateway centroid is returned, and the fix is flagged `ambiguous` (stored in `position_estimates.ambiguous`). Evaluation can exclude such fixes.
- **Observed in the mock campaign** (342 transmissions, 7 placeholder gateways): at 100 ns timing noise grid search, weighted NLLS and Chan-Ho all give a median error of about 27 m. At 1000 ns, grid search and NLLS give about 256 m with a worst case of 2 km, while Chan-Ho has the same median but a worst case of 14.5 km, which matches its documented threshold effect at low SNR. The centroid baseline gives about 4.9 km. These are results on invented geometry and noise, not on field data.
- **Node height.** Solvers take the node height as an input; the pipeline supports `fixed` (run value or `--node-height`) and `from_payload` modes. The `estimate` mode was not implemented, as recommended above.
