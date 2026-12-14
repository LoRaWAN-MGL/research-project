#!/usr/bin/env python3
"""Expected signal power (ESP) against slant distance for the balloon flight and for the sea receptions
of Pinelo et al. (2023) at their 1040 m gateway on Terceira, each with its own log-distance fit

    P(d) = A - 10 * n * log10(d / 1 km)

where both A and the path loss exponent n are fitted by least squares (free slope). With --exponent,
n is fixed instead (n = 2 is free space, ITU-R P.525), as in the original figure. Each fit is drawn
across the whole chart. The radio horizon of the 1040 m gateway
(4/3 effective Earth radius, ITU-R P.834) is drawn as a vertical line.
Flight receptions with the balloon below 1000 m (launch phase) are left out.

Because A is an extrapolation to 1 km, it depends strongly on n when n is free. The script therefore
also prints the fitted ESP at a shared distance (default 120 km, inside the range where the two
datasets overlap), which is the fairer comparison of signal levels.

Usage:
    python esp-pinelo-comparison.py [-i FLIGHT.csv] [--pinelo PINELO.csv] [-o OUTPUT.pdf]
                                    [--exponent N] [--compare-km D]

Defaults, relative to this script's folder:
    flight: ../../refined-data/rssi-vs-distance.csv  (altitude_m, distance_km, rssi_dbm holding the ESP)
    pinelo: ../../raw-data/pinelo-2023/lora_terceira_signal_measurements.csv
    output: ../../figures/esp-pinelo-comparison.pdf
"""

import argparse
import csv
import math
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.ticker import MultipleLocator  # noqa: E402

SCRIPT_DIR = Path(__file__).resolve().parent
ROOT = (SCRIPT_DIR / ".." / "..").resolve()
DEFAULT_INPUT = ROOT / "refined-data" / "rssi-vs-distance.csv"
DEFAULT_PINELO = ROOT / "raw-data" / "pinelo-2023" / \
    "lora_terceira_signal_measurements.csv"
DEFAULT_OUTPUT = ROOT / "figures" / "esp-pinelo-comparison.pdf"

FLIGHT_COLOR = "#378ADD"
FLIGHT_FIT_COLOR = "#0C447C"
PINELO_COLOR = "#f47230"
PINELO_FIT_COLOR = "#a8431a"
GRID_COLOR = "#ecebe5"
AXIS_COLOR = "#c3c2b7"
TEXT_COLOR = "#52514e"

FIGURE_SIZE_IN = (3.5, 2.6)
MIN_ALTITUDE_M = 1000.0
X_MAX_KM = 750
DISTANCE_TICK_KM = 100
ESP_TICK_DB = 10
FIT_SAMPLES = 300
FIT_MIN_KM = 0.5  # fit lines start here, so they run in from the top of the chart
DEFAULT_COMPARE_KM = 120.0
FLIGHT_MARKER = dict(s=4, alpha=0.6)
PINELO_MARKER = dict(s=2, alpha=0.25)

# Pinelo et al. (2023): Kerlink Wirnet iStation on Serra de Santa Barbara, Terceira, 1040 m
PINELO_GATEWAY_EUI = "7076FF0056060728"
PINELO_GATEWAY_HEIGHT_KM = 1.040
EARTH_RADIUS_KM = 6370.0  # ITU-R P.2345-3, section 3.1
K_FACTOR = 4 / 3  # ITU-R P.834-9, section 2


def parse_args():
    parser = argparse.ArgumentParser(
        description="Compare flight ESP with Pinelo et al. (2023).")
    parser.add_argument("-i", "--input", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("--pinelo", type=Path, default=DEFAULT_PINELO)
    parser.add_argument("-o", "--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--exponent", type=float, default=None,
                        help="fix the path loss exponent n (e.g. 2 for free space); default: fit n freely")
    parser.add_argument("--compare-km", type=float, default=DEFAULT_COMPARE_KM,
                        help=f"distance at which the two fits are compared (default {DEFAULT_COMPARE_KM:g} km)")
    args = parser.parse_args()
    for p in (args.input, args.pinelo):
        if not p.is_file():
            sys.exit(f"error: input file not found: {p}")
    return args


def load_flight(csv_path):
    """(distance km, ESP dBm) of flight receptions above MIN_ALTITUDE_M."""
    with open(csv_path, newline="", encoding="utf-8") as f:
        return [(float(r["distance_km"]), float(r["rssi_dbm"])) for r in csv.DictReader(f)
                if r["distance_km"] and r["rssi_dbm"] and r["altitude_m"]
                and float(r["altitude_m"]) > MIN_ALTITUDE_M and float(r["distance_km"]) > 0]


def load_pinelo(csv_path):
    """(distance km, ESP dBm) of sea receptions at the 1040 m gateway."""
    points = []
    with open(csv_path, newline="", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            if r["gw_eui"] != PINELO_GATEWAY_EUI or r["land_or_sea"] != "sea":
                continue
            d = float(r["distance_to_gw_km"])
            if d <= 0:
                continue
            rssi, snr = float(r["rssi_dbm"]), float(r["snr_db"])
            points.append(
                (d, rssi + snr - 10 * math.log10(1 + 10 ** (snr / 10))))
    return points


def fit(points, exponent=None):
    """Least-squares fit of ESP = A - 10·n·log10(d).

    Returns a dict with A, n, their standard errors (0 for a fixed n), the residual standard
    deviation, R² and the distance range of the data.
    """
    xs = [math.log10(d) for d, _ in points]
    ys = [e for _, e in points]
    count = len(points)
    if count < 3:
        sys.exit("error: need at least 3 points to fit")
    x_mean = sum(xs) / count
    y_mean = sum(ys) / count
    sxx = sum((x - x_mean) ** 2 for x in xs)

    if exponent is None:
        if sxx == 0:
            sys.exit(
                "error: all points at the same distance; slope cannot be fitted")
        slope = sum((x - x_mean) * (y - y_mean) for x, y in zip(xs, ys)) / sxx
        a = y_mean - slope * x_mean
        dof = count - 2
    else:
        slope = -10 * exponent
        # with n fixed, A is the mean of ESP + 10·n·log10(d)
        a = y_mean - slope * x_mean
        dof = count - 1

    residuals = [y - (a + slope * x) for x, y in zip(xs, ys)]
    ssr = sum(r * r for r in residuals)
    sst = sum((y - y_mean) ** 2 for y in ys)
    s2 = ssr / dof
    if exponent is None:
        se_slope = math.sqrt(s2 / sxx)
        se_a = math.sqrt(s2 * (1 / count + x_mean ** 2 / sxx))
    else:
        se_slope = 0.0
        se_a = math.sqrt(s2 / count)

    return {
        "A": a,
        "n": -slope / 10,
        "se_A": se_a,
        "se_n": se_slope / 10,
        "sigma": math.sqrt(s2),
        "r2": 1 - ssr / sst if sst > 0 else float("nan"),
        "d_min": min(d for d, _ in points),
        "d_max": max(d for d, _ in points),
        "count": count,
        # kept for the standard error of the prediction at a given distance
        "_x_mean": x_mean, "_sxx": sxx, "_s2": s2, "_free": exponent is None,
    }


def predict(result, d_km):
    """Fitted ESP at d_km and its standard error."""
    x = math.log10(d_km)
    value = result["A"] - 10 * result["n"] * x
    if result["_free"]:
        se = math.sqrt(result["_s2"] * (1 / result["count"] +
                       (x - result["_x_mean"]) ** 2 / result["_sxx"]))
    else:
        se = math.sqrt(result["_s2"] / result["count"])
    return value, se


def dbm(x):
    return f"{x:.1f}".replace("-", "−")


def fit_label(name, result):
    return f"Fit, {name} ($n$ = {result['n']:.2f}, $A$ = {dbm(result['A'])} dBm)"


def fit_line(result):
    """Points along the fit across the whole chart; the axes clip what falls outside."""
    lo, hi = FIT_MIN_KM, X_MAX_KM
    ds = [lo * (hi / lo) ** (i / (FIT_SAMPLES - 1))
          for i in range(FIT_SAMPLES)]  # log-spaced
    return ds, [result["A"] - 10 * result["n"] * math.log10(d) for d in ds]


def report(name, result, compare_km):
    value, se = predict(result, compare_km)
    mode = "free" if result["_free"] else "fixed"
    print(f"{name}: {result['count']} receptions, {
          result['d_min']:.1f}–{result['d_max']:.1f} km")
    print(f"  n = {result['n']:.2f} ± {result['se_n']:.2f} ({mode}), "
          f"A = {result['A']:.1f} ± {result['se_A']:.1f} dBm, "
          f"residual sd = {result['sigma']:.1f} dB, R² = {result['r2']:.2f}")
    inside = result["d_min"] <= compare_km <= result["d_max"]
    print(f"  ESP at {compare_km:g} km = {value:.1f} ± {se:.1f} dBm"
          f"{'' if inside else '  (extrapolated: outside the data range)'}")


def main():
    args = parse_args()
    flight, pinelo = load_flight(args.input), load_pinelo(args.pinelo)
    fit_flight, fit_pinelo = fit(
        flight, args.exponent), fit(pinelo, args.exponent)
    horizon_km = math.sqrt(
        2 * K_FACTOR * EARTH_RADIUS_KM * PINELO_GATEWAY_HEIGHT_KM)

    plt.rcParams.update({
        "font.family": "serif", "font.size": 7,
        "axes.edgecolor": AXIS_COLOR, "axes.labelcolor": TEXT_COLOR,
        "xtick.color": TEXT_COLOR, "ytick.color": TEXT_COLOR,
        "axes.spines.top": False, "axes.spines.right": False,
    })
    fig, ax = plt.subplots(figsize=FIGURE_SIZE_IN)
    ax.grid(True, color=GRID_COLOR, linewidth=0.6)
    ax.set_axisbelow(True)

    ax.scatter(*zip(*pinelo), color=PINELO_COLOR, edgecolors="none", zorder=1,
               label="Pinelo et al., sea (gateway at 1040 m)", **PINELO_MARKER)
    ax.scatter(*zip(*flight), color=FLIGHT_COLOR, edgecolors="none", zorder=2,
               label="Balloon flight", **FLIGHT_MARKER)

    ax.plot(*fit_line(fit_flight), color=FLIGHT_FIT_COLOR, linewidth=1.0, zorder=3,
            label=fit_label("flight", fit_flight))
    ax.plot(*fit_line(fit_pinelo), color=PINELO_FIT_COLOR, linewidth=1.0, linestyle="--", zorder=4,
            label=fit_label("Pinelo et al.", fit_pinelo))
    ax.axvline(horizon_km, color=PINELO_COLOR, linestyle="-.", linewidth=0.8,
               label=f"Radio horizon, 1040 m gateway ({horizon_km:.0f} km)")

    esp = [e for _, e in flight + pinelo]
    ax.xaxis.set_major_locator(MultipleLocator(DISTANCE_TICK_KM))
    ax.yaxis.set_major_locator(MultipleLocator(ESP_TICK_DB))
    ax.set_xlim(0, X_MAX_KM)
    ax.set_ylim(math.floor(min(esp) / ESP_TICK_DB) * ESP_TICK_DB,
                math.ceil(max(esp) / ESP_TICK_DB) * ESP_TICK_DB)
    ax.set_xlabel("Slant distance to gateway (km)", fontsize=8)
    ax.set_ylabel("Expected signal power (dBm)", fontsize=8)
    legend = ax.legend(frameon=False, fontsize=6,
                       loc="upper right", labelcolor=TEXT_COLOR)
    for handle in legend.legend_handles:
        handle.set_alpha(1)
        if hasattr(handle, "set_sizes"):
            handle.set_sizes([8])

    fig.tight_layout()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(args.output, bbox_inches="tight")
    print(f"Wrote {args.output}, horizon {horizon_km:.0f} km")
    report("Flight", fit_flight, args.compare_km)
    report("Pinelo et al.", fit_pinelo, args.compare_km)


if __name__ == "__main__":
    main()
