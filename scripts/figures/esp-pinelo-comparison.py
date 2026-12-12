#!/usr/bin/env python3
"""Expected signal power (ESP) against slant distance for the balloon flight and for the sea receptions
of Pinelo et al. (2023) at their 1040 m gateway on Terceira, each with its own free-space fit (drawn as one line when they agree)
(n = 2, ITU-R P.525): P(d) = A - 20 * log10(d / 1 km). The radio horizon of the 1040 m gateway
(4/3 effective Earth radius, ITU-R P.834) is drawn as a vertical line.
Flight receptions with the balloon below 1000 m (launch phase) are left out.

Usage:
    python esp-pinelo-comparison.py [-i FLIGHT.csv] [--pinelo PINELO.csv] [-o OUTPUT.pdf]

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
DEFAULT_PINELO = ROOT / "raw-data" / "pinelo-2023" / "lora_terceira_signal_measurements.csv"
DEFAULT_OUTPUT = ROOT / "figures" / "esp-pinelo-comparison.pdf"

FLIGHT_COLOR = "#378ADD"
PINELO_COLOR = "#f47230"
GRID_COLOR = "#ecebe5"
AXIS_COLOR = "#c3c2b7"
TEXT_COLOR = "#52514e"

FIGURE_SIZE_IN = (3.5, 2.6)
MIN_ALTITUDE_M = 1000.0
PATH_LOSS_EXPONENT = 2.0
X_MAX_KM = 750
DISTANCE_TICK_KM = 100
ESP_TICK_DB = 10
FIT_SAMPLES = 300
FLIGHT_MARKER = dict(s=4, alpha=0.6)
PINELO_MARKER = dict(s=2, alpha=0.25)

# Pinelo et al. (2023): Kerlink Wirnet iStation on Serra de Santa Barbara, Terceira, 1040 m
PINELO_GATEWAY_EUI = "7076FF0056060728"
PINELO_GATEWAY_HEIGHT_KM = 1.040
EARTH_RADIUS_KM = 6370.0  # ITU-R P.2345-3, section 3.1
K_FACTOR = 4 / 3  # ITU-R P.834-9, section 2


def parse_args():
    parser = argparse.ArgumentParser(description="Compare flight ESP with Pinelo et al. (2023).")
    parser.add_argument("-i", "--input", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("--pinelo", type=Path, default=DEFAULT_PINELO)
    parser.add_argument("-o", "--output", type=Path, default=DEFAULT_OUTPUT)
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
            points.append((d, rssi + snr - 10 * math.log10(1 + 10 ** (snr / 10))))
    return points


def fit_a(points):
    # With n fixed, the least-squares fit of A is the mean of ESP + 10·n·log10(d).
    return sum(e + 10 * PATH_LOSS_EXPONENT * math.log10(d) for d, e in points) / len(points)


def dbm(x):
    return f"{x:.1f}".replace("-", "−")


def main():
    args = parse_args()
    flight, pinelo = load_flight(args.input), load_pinelo(args.pinelo)
    a_flight, a_pinelo = fit_a(flight), fit_a(pinelo)
    horizon_km = math.sqrt(2 * K_FACTOR * EARTH_RADIUS_KM * PINELO_GATEWAY_HEIGHT_KM)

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

    fit_d = [1 + (X_MAX_KM - 1) * i / (FIT_SAMPLES - 1) for i in range(FIT_SAMPLES)]
    # The two fits are drawn as one line when they agree to 0.1 dB, so that one does not hide the other.
    if round(a_flight, 1) == round(a_pinelo, 1):
        ax.plot(fit_d, [a_flight - 20 * math.log10(d) for d in fit_d], color="#2f2e2b", linewidth=1.0,
                zorder=3, label=f"Free-space fit, both ($A$ = {dbm(a_flight)} dBm)")
    else:
        ax.plot(fit_d, [a_flight - 20 * math.log10(d) for d in fit_d], color="#0C447C", linewidth=1.0,
                zorder=3, label=f"Free-space fit, flight ($A$ = {dbm(a_flight)} dBm)")
        ax.plot(fit_d, [a_pinelo - 20 * math.log10(d) for d in fit_d], color="#a8431a", linewidth=1.0,
                linestyle="--", zorder=4, label=f"Free-space fit, Pinelo et al. ($A$ = {dbm(a_pinelo)} dBm)")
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
    legend = ax.legend(frameon=False, fontsize=6, loc="upper right", labelcolor=TEXT_COLOR)
    for handle in legend.legend_handles:
        handle.set_alpha(1)
        if hasattr(handle, "set_sizes"):
            handle.set_sizes([8])

    fig.tight_layout()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(args.output, bbox_inches="tight")
    print(f"Wrote {args.output}: flight {len(flight)} receptions, A = {a_flight:.1f} dBm; "
          f"Pinelo {len(pinelo)} receptions, A = {a_pinelo:.1f} dBm, max {max(d for d, _ in pinelo):.1f} km, "
          f"horizon {horizon_km:.0f} km")


if __name__ == "__main__":
    main()
