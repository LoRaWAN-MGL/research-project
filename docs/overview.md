# Geolocation solver: overview

Status snapshot of 2026-10-07, branch `feature/geolocation-solver-v1`, after commit `ec8f2dd`. This describes the code as it is, not as it was planned. Diagrams are Mermaid and render on GitHub.

## 1. What it does

Given the time at which several GNSS-timed gateways heard the same LoRaWAN uplink, estimate where the vessel was. The pipeline is offline and batch: read receptions from a database, solve one position per uplink, write the estimates back, then compare them against the node's own GPS.

Package: `src/lora_tdoa/` (about 1,900 lines). Tests: `tests/` (65 test functions, SQLite and PostgreSQL).

## 2. Architecture at a glance

Four layers. Arrows mean "imports". The solver package is pure (numpy and scipy only, no database), and that is the one rule that keeps the design simple.

```mermaid
flowchart TD
    CLI["cli.py<br/>mock | solve | evaluate"]

    subgraph app["Application layer (touches the database)"]
        MOCK["mock.py<br/>fake campaign generator"]
        PIPE["pipeline.py<br/>DB rows to Observations to estimates"]
        EVAL["evaluation.py<br/>error stats and plots"]
    end

    subgraph solv["Solver layer (pure, no DB)"]
        CONS["consensus.py<br/>gateway-subset wrapper"]
        SOLV["grid.py | wls.py | chan.py | centroid.py"]
        CORE["core.py<br/>Problem, prepare, finish"]
        TYPES["types.py<br/>Observation, SolverConfig, Fix"]
    end

    subgraph base["Foundation (no internal imports)"]
        GEO["geo.py<br/>WGS84 and local ENU frame"]
        DB["db.py<br/>SQLite and PostgreSQL"]
        MODELS["models.py<br/>one dataclass per table"]
        PAY["payload.py<br/>13-byte node payload codec"]
    end

    SCHEMA[("db/schema.sql")]

    CLI --> MOCK & PIPE & EVAL
    PIPE --> CONS & SOLV
    PIPE --> GEO & DB & MODELS
    EVAL --> GEO & DB
    MOCK --> GEO & DB & MODELS & PAY
    CONS --> CORE
    SOLV --> CORE
    CORE --> TYPES
    DB --> SCHEMA
    MODELS -. "column names checked by tests/test_schema.py" .-> SCHEMA
```

Minor coupling: `mock.py` imports the constant `C` from `solvers/types.py`, and `wls.py` imports `ChanHo` and `GridML` (it uses them to find starting points).

## 3. Files and their job

| File | Lines | Job | Key items |
|---|---|---|---|
| **`cli.py`** | 111 | Argument parsing, calls the three entry points below. | `main`, `_mock`, `_solve`, `_evaluate` |
| **`pipeline.py`** | 141 | The only bridge between the database and the solvers. Builds the ENU frame, turns rows into `Observation`s, calls a solver, converts the result back to lat/lon, stores it. | `solve_run`, `make_solver`, `SOLVERS`, `SolveSettings` |
| **`evaluation.py`** | 192 | Compares stored estimates with truth (payload GPS or mock truth). Error stats per solver, a common-subset table, CDF and error-map plots. | `evaluate`, `_stats`, `format_report`, `plot_cdf` |
| **`mock.py`** | 233 | Generates a whole fake run into the database: gateways, vessel track, noisy arrival times, GPS payloads, truth. | `generate`, `track_samples`, `MockConfig` |
| **`solvers/types.py`** | 80 | The three shared data types and the `Solver` protocol. | `Observation`, `SolverConfig`, `Fix`, `Solver` |
| **`solvers/core.py`** | 220 | The TDoA measurement model every solver shares: choose reference gateway, form time differences, whiten with the full covariance, compute cost and Jacobian, and fill in diagnostics. | `prepare`, `Problem`, `finish`, `too_few`, `residuals_all_ns` |
| **`solvers/grid.py`** | 99 | Grid-search maximum likelihood, coarse to fine. Global, no starting point. | `GridML.solve`, `coarse_search`, `refine` |
| **`solvers/wls.py`** | 78 | Main solver. Weighted nonlinear least squares from several starting points, keeps the best. | `WLS.solve` |
| **`solvers/chan.py`** | 103 | Closed-form Chan and Ho two-step solver, with a special case for exactly 3 gateways. | `ChanHo.solve`, `_three_gateways` |
| **`solvers/centroid.py`** | 36 | SNR-weighted centroid of the gateways. Baseline only, not TDoA. | `Centroid.solve` |
| **`solvers/consensus.py`** | 86 | Wraps any solver. Drops gateways whose residual is inconsistent and re-solves. | `Consensus.solve`, `_inliers` |
| **`geo.py`** | 104 | WGS84 conversions and the local east-north-up frame used by all solvers. | `LocalFrame` (`around`, `to_enu`, `to_geodetic`, `surface_up`), `horizontal_error_m` |
| **`db.py`** | 131 | One `connect()` for SQLite or PostgreSQL, and `insert(conn, dataclass)`. Everything else uses plain SQL with `?`. | `connect`, `create_schema`, `insert`, `PgConnection` |
| **`models.py`** | 217 | One dataclass per table in `db/schema.sql`. | `Uplink`, `Reception`, `PositionEstimate`, `EstimateGateway`, ... |
| **`payload.py`** | 54 | Encode and decode the 13-byte node payload (GPS position, altitude, HDOP, satellites). | `encode`, `decode` |
| `db/schema.sql` | | The 12 tables and the `v_delivery` view. | |

## 4. Data flow

### 4.1 End to end

```mermaid
flowchart LR
    MOCKG["mock.generate"] -->|writes| T1[("runs, gateways,<br/>gateway_calibrations,<br/>uplinks, receptions,<br/>node_log, mock_truth")]
    FIELD["ChirpStack ingest<br/>NOT WRITTEN YET"] -.->|would write| T1

    T1 -->|"SELECT"| SR["pipeline.solve_run"]
    SR -->|"list of Observation<br/>(ENU position, arrival ns, SNR, correction ns)"| SOL["solver.solve"]
    SOL -->|"Fix<br/>(ENU east/north, sigma, hdop, residuals)"| SR
    SR -->|"INSERT"| T2[("position_estimates,<br/>estimate_gateways")]

    T2 --> EV["evaluation.evaluate"]
    T1 -->|"GPS truth or mock_truth"| EV
    EV -->|"Report"| OUT["text table | JSON | PNG plots"]
```

### 4.2 What gets passed between stages

| Stage boundary | Object | Defined in | Content |
|---|---|---|---|
| DB to pipeline | SQL rows | `schema.sql` | `receptions.fine_time_ns`, `snr_db`, gateway lat/lon/height, calibration ns |
| pipeline to solver | `list[Observation]` + `SolverConfig` | `solvers/types.py` | Positions already in the run's ENU frame. Arrival time is an integer ns. Cable delay plus calibration is carried as `correction_ns`. Config holds node height above frame origin, earth radius, timing sigma, reference rule, minimum gateways. |
| inside a solver | `Problem` | `solvers/core.py` | Gateway array, reference index, measured range differences in metres, Cholesky factor of the covariance, plausible-area box. Has `model_d`, `cost_at`, `whitened_residual`, `whitened_jacobian`. |
| solver to pipeline | `Fix` | `solvers/types.py` | `status`, ENU east/north, error ellipse, hdop, RMS residual, per-gateway residuals and weights, `extra` dict. |
| pipeline to DB | `PositionEstimate` + one `EstimateGateway` per gateway | `models.py` | Lat/lon from `LocalFrame.to_geodetic`, solver name and version, hash of all parameters. |
| DB to evaluation | rows joined with truth | `evaluation.py` | Estimate lat/lon vs `uplinks.gps_*` or `mock_truth`. |

Two design points worth knowing:

- **Solvers work in ENU metres, the database holds lat/lon.** The conversion happens only in `pipeline.solve_run`, once in each direction. One frame is fixed per run (centred on the gateways that heard it), so all fixes of a run share it.
- **Estimates are idempotent.** `estimate_id` is a UUID derived from `(uplink, solver, version, params_hash)`. Re-running the same solver with the same settings replaces the rows. Changing any setting gives a new `params_hash` and a new row, so several configurations sit side by side.

## 5. Key function flows

### 5.1 `lora-tdoa solve`: the main path

```mermaid
sequenceDiagram
    participant CLI as cli._solve
    participant P as pipeline.solve_run
    participant G as geo.LocalFrame
    participant DB as database
    participant S as solver.solve
    CLI->>P: make_solver(name, consensus), SolveSettings
    P->>DB: run height, gateways that heard the run, calibrations
    P->>G: LocalFrame.around(gateways)
    Note over P: once per run: frame, gateway ENU positions,<br/>SolverConfig, params_hash
    loop every uplink of the run
        P->>DB: receptions with fine_time_ns
        P->>P: build Observation list, node height (fixed or from payload)
        P->>S: solve(observations, cfg)
        S-->>P: Fix (ENU)
        P->>G: surface_up, to_geodetic
        P->>DB: replace PositionEstimate and EstimateGateway rows
    end
    P->>DB: commit, return counts
```

### 5.2 Inside every TDoA solver: the shared skeleton

`grid_ml`, `wls` and `chan_ho` all follow the same three steps. Only the middle step differs.

```mermaid
flowchart TD
    A["solve(observations, cfg)"] --> B{"too_few?<br/>fewer than min_gateways"}
    B -->|yes| X["Fix: too_few_gateways"]
    B -->|no| C["prepare(observations, cfg)<br/>pick reference gateway<br/>integer-ns time differences, wrapped at 1 s<br/>subtract gateway corrections<br/>covariance, Cholesky factor<br/>plausible-area box"]
    C --> D["solver-specific search<br/>(see 5.3)"]
    D --> E["finish(problem, east, north, ...)<br/>residuals, weights, cost<br/>covariance from whitened Jacobian:<br/>sigma major/minor, orientation, hdop<br/>flags solution outside the area"]
    E --> F["Fix"]
```

`prepare` and `finish` are where the shared maths lives. The covariance whitening makes the result independent of which gateway is the reference.

### 5.3 The solver-specific step

```mermaid
flowchart TD
    subgraph GRID["grid_ml"]
        G1["coarse_search<br/>score a grid over the area on a smoothed cost,<br/>keep the best local minima"] --> G2["refine<br/>zoom in around each candidate<br/>down to step_m"]
        G2 --> G3["pool minima within 4 chi-square of the best,<br/>pick the one nearest the gateway centroid,<br/>flag ambiguous if a distant rival remains"]
    end
    subgraph WLS["wls"]
        W1["starting points:<br/>gateway centroid<br/>ChanHo.solve result<br/>top GridML.coarse_search minima"] --> W2["scipy least_squares from each start<br/>(analytic whitened Jacobian)"]
        W2 --> W3["prefer results inside the area,<br/>same ambiguity rule as grid_ml"]
    end
    subgraph CHAN["chan_ho"]
        C1["repeat 3 times: build linear system<br/>from range differences at height z0"] --> C2{"gateways"}
        C2 -->|"3"| C3["_three_gateways<br/>quadratic, up to 2 roots,<br/>take the one nearest the centroid"]
        C2 -->|"4 or more"| C4["two-step weighted least squares"]
        C3 --> C5["update z0 from earth curvature"]
        C4 --> C5
    end
    subgraph CEN["centroid"]
        N1["SNR-weighted mean of gateway positions<br/>(skips prepare and finish: no diagnostics)"]
    end
```

### 5.4 The consensus wrapper

`Consensus(base)` is itself a `Solver`, so the pipeline treats it like any other. Enabled with `--consensus`.

```mermaid
flowchart TD
    A["base.solve(all gateways)"] --> B{"status ok<br/>and 4+ gateways?"}
    B -->|no| R1["return as is"]
    B -->|yes| C["_inliers: residual of every gateway<br/>against this fix, using residuals_all_ns,<br/>limit 3 sigma"]
    C --> D{"all consistent?"}
    D -->|yes| R1
    D -->|no| E{"exactly 4 gateways?"}
    E -->|yes| R2["status rejected<br/>(cannot tell which gateway is bad)"]
    E -->|no| F["try dropping 1, then 2 gateways:<br/>base.solve(subset), count inliers against ALL gateways,<br/>keep the subset with most inliers"]
    F --> G{"3 or more inliers?"}
    G -->|no| R2
    G -->|yes| H["base.solve(inlier set)<br/>excluded gateways recorded in extra"]
```

### 5.5 `lora-tdoa evaluate`

```mermaid
flowchart TD
    A["evaluate(conn, run, truth)"] --> B["v_delivery: transmissions, share heard by 1+ and by 3+ gateways"]
    A --> C["join ok estimates with truth<br/>(payload GPS or mock_truth),<br/>optional filters: ambiguous, max hdop"]
    C --> D["label each solver, add hash suffix if several configs"]
    D --> E["build(): horizontal_error_m per fix,<br/>_stats: mean, median, p90, std, rmse, max,<br/>median error per map cell"]
    E --> F["run for all fixes and for the common subset<br/>(uplinks where every solver has a fix)"]
    F --> G["Report to format_report | report_to_dict | plot_cdf, plot_error_map"]
```

### 5.6 `lora-tdoa mock`

`mock.generate` writes one run: `Run`, `Device`, `Gateway` and optional `GatewayCalibration` rows, then for every transmission along the track a `NodeLogEntry`. If any gateway heard it, it also writes `Uplink`, `MockTruth` and one `Reception` per gateway. Arrival time is `tx + distance / c + gateway bias + Gaussian noise (+ optional late outlier)`. The node GPS goes through `payload.encode` and `decode`, so the stored GPS carries the real quantisation of the 13-byte format.

## 6. Solvers at a glance

| Name | Type | Needs | Strength | Role |
|---|---|---|---|---|
| `centroid` | Weighted mean of gateway positions | 1+ gateways | Always gives something | Baseline for comparison |
| `grid_ml` | Global grid search, maximum likelihood | 3+ | No starting point, reports ambiguity | Reference / starting points |
| `wls` | Nonlinear least squares, multi-start | 3+ | Statistically best, full covariance | Main solver |
| `chan_ho` | Closed form | 3+ (3 is ambiguous) | Fast, textbook method | Comparison, and one starting point for `wls` |
| `consensus(x)` | Wrapper | 4+ to test, 5+ to identify a bad gateway | Rejects bad gateways | Optional robustness |

## 7. Status

**Works and is tested** (65 tests; I did not run them for this document because no virtual environment with pytest exists in this checkout yet):

- All four solvers plus consensus, on synthetic data with known truth.
- Database round trip on SQLite and PostgreSQL with one schema.
- Mock campaign generation, solving and evaluation through the CLI.

**Not there yet:**

- **Ingestion of real ChirpStack data.** Nothing writes `raw_events`, `uplinks` or `receptions` from real messages. Only `mock.py` writes them. `payload.decode` is therefore only called inside the mock, and `RawEvent` and `GatewayHealth` in `models.py` are never used by code.
- **The reason for a failed fix is lost.** `Fix.message` ("inconsistent with 4 gateways", "outside the plausible area") is never stored, so a `rejected` or `no_convergence` row does not say why.
- Gateway positions and calibrations are placeholders, and the mock geometry has not been checked against a sea chart (stated in `mock.py`).

## 8. Where it can be simpler

These are candidates from reading the code, ordered by value for effort. None is done. Each keeps all current functionality unless noted.

1. **Remove `SolveSettings`.** It repeats four fields of `SolverConfig` (`sigma_ns`, `snr_weighting`, `reference`, `min_gateways`), and `solve_run` copies them across. Passing a `SolverConfig` plus the two node-height options removes a class and a copy step.
2. **Make the ambiguity choice one function.** `GridML.solve` and `WLS.solve` contain the same block: pool minima within `AMBIGUITY_DCOST`, take the one nearest the gateway centroid, look for a distant rival. Moving it, and `coarse_search`, into `core.py` also removes the odd dependency of `wls.py` on the `GridML` class.
3. **Fold duplicated residual maths in `core.py`.** `residuals_all_ns` repeats the residual dictionary built in `finish`, and `cost_at` has a branch that repeats `whiten`. Both can reuse one helper.
4. **Decide what `Fix.extra` is for.** Only `ambiguous` reaches the database. The rest (`second_east_m`, `second_north_m`, `second_dcost`, `poor_geometry`, `reduced_chi2`, `n_starts`, `loss`, `best_on_search_boundary`, `outside_area`) is visible only to callers. Either store the useful ones (a single `diagnostics_json` column would also fix the lost `message`) or delete the rest. Check which ones tests read before deleting.
5. **Turn never-changed knobs into constants.** `SolverConfig.time_wrap_ns`, `area_margin_frac`, `area_margin_min_m` and `snr_ref_db` are not exposed in the CLI, and `Observation.sigma_ns` (per-gateway override) is never set by the pipeline. Remove them unless a real need appears, for example a gateway with known worse timing.
6. **Move test-only helpers out of `db.py`.** `table_names`, `table_columns`, `new_test_schema_name` and `PgConnection.drop_schema` are used only by tests. They belong in `tests/conftest.py`.

**Decisions for you rather than clean-ups:**

- **Keep all four solvers?** `chan_ho` is the least simple piece (its 3-gateway branch is the most intricate code per benefit) and `wls` already covers 3 gateways. It is kept because the solver research recommends it as the textbook comparison and `wls` uses it as a starting point. If the thesis does not need that comparison, it is the first thing to cut.
- **Keep `evaluation.py` plotting and map cells?** About a quarter of that file. Worth keeping only if those figures go in the report.

Items 1 to 3 are pure refactors with no behaviour change and are covered by the existing tests. 4 to 6 change or remove public fields.
