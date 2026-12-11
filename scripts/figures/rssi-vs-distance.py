#!/usr/bin/env python3
"""Expected signal power (ESP) of each reception against slant distance to the gateway, coloured by
balloon altitude, with a fitted free-space line (n = 2, ITU-R P.525): P(d) = A - 20 * log10(d / 1 km),
the ideal free-space level for 14 dBm ERP and 0 dBi antennas as a dashed reference, and the
SX1302/SX1303 gateway sensitivity at SF12 (-140 dBm) as a dotted line.
Receptions with the balloon below 1000 m (launch phase) are left out.

If the Pinelo et al. (2023) dataset is found (see --pinelo), its sea receptions at the 1040 m
gateway on Terceira are drawn behind the flight data, with that gateway's radio horizon
(4/3 effective Earth radius, ITU-R P.834) as a vertical line.

Usage:
    python rssi-vs-distance.py [-i INPUT.csv] [-o OUTPUT.pdf] [--pinelo PINELO.csv | --no-pinelo]

Defaults, relative to this script's folder:
    input:  ../../refined-data/rssi-vs-distance.csv
    output: ../../figures/rssi-vs-distance.pdf

The input CSV needs the columns altitude_m, distance_km, rssi_dbm (holding the ESP from the SQL query).
"""

import argparse
import csv
import math
import sys
from pathlib import Path

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.colors import LinearSegmentedColormap, Normalize  # noqa: E402
from matplotlib.ticker import MultipleLocator  # noqa: E402

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_INPUT = (SCRIPT_DIR / ".." / ".." / "refined-data" /
                 "rssi-vs-distance.csv").resolve()
DEFAULT_OUTPUT = (SCRIPT_DIR / ".." / ".." / "figures" /
                  "rssi-vs-distance.pdf").resolve()
DEFAULT_PINELO = (SCRIPT_DIR / ".." / ".." / "raw-data" / "pinelo-2023" /
                  "lora_terceira_signal_measurements.csv").resolve()

ALTITUDE_RAMP = ["#B5D4F4", "#378ADD", "#0C447C"]
FIT_COLOR = "#0C447C"
THEORY_COLOR = "#898781"
SENSITIVITY_COLOR = "#52514e"
PINELO_COLOR = "#f47230"
GRID_COLOR = "#ecebe5"
AXIS_COLOR = "#c3c2b7"
TEXT_COLOR = "#52514e"

FIGURE_SIZE_IN = (3.5, 3.0)
M_PER_KM = 1000.0
MIN_ALTITUDE_M = 1000.0
PATH_LOSS_EXPONENT = 2.0
FREQUENCY_MHZ = 868.0
EIRP_DBM = 16.15  # 14 dBm ERP (EU868 limit) + 2.15 dB
SENSITIVITY_DBM = -140.0  # SX1302/SX1303, SF12, 125 kHz (datasheet, typical)
DISTANCE_TICK_KM = 100
X_MAX_KM = 750
RSSI_TICK_DB = 10
MARKER_AREA = 5
MARKER_ALPHA = 0.85
FIT_SAMPLES = 300
REQUIRED_COLUMNS = ("altitude_m", "distance_km", "rssi_dbm")

# Pinelo et al. (2023): Kerlink Wirnet iStation on Serra de Santa Barbara, Terceira, 1040 m
PINELO_GATEWAY_EUI = "7076FF0056060728"
PINELO_GATEWAY_HEIGHT_KM = 1.040
EARTH_RADIUS_KM = 6370.0  # ITU-R P.2345-3, section 3.1
K_FACTOR = 4 / 3  # ITU-R P.834-9, section 2
PINELO_MARKER_AREA = 2
PINELO_MARKER_ALPHA = 0.25


def parse_args():
    parser = argparse.ArgumentParser(
        description="Chart expected signal power against slant distance with a fitted free-space line."
    )
    parser.add_argument("-i", "--input", type=Path, default=DEFAULT_INPUT,
                        help=f"CSV to read (default: {DEFAULT_INPUT})")
    parser.add_argument("-o", "--output", type=Path, default=DEFAULT_OUTPUT,
                        help=f"Figure to write; the extension sets the format (default: {DEFAULT_OUTPUT})")
    parser.add_argument("--pinelo", type=Path, default=DEFAULT_PINELO,
                        help=f"Pinelo et al. (2023) CSV to overlay, if it exists (default: {DEFAULT_PINELO})")
    parser.add_argument("--no-pinelo", action="store_true",
                        help="Leave out the Pinelo et al. (2023) overlay")
    args = parser.parse_args()
    if not args.input.is_file():
        sys.exit(f"error: input file not found: {args.input}")
    return args


def load_points(csv_path):
    points = []
    with open(csv_path, newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        missing = [c for c in REQUIRED_COLUMNS if c not in (
            reader.fieldnames or [])]
        if missing:
            sys.exit(f"error: {csv_path} is missing column(s): {
                     ', '.join(missing)}")
        for row in reader:
            if not all(row[c] for c in REQUIRED_COLUMNS):
                continue
            altitude = float(row["altitude_m"])
            distance = float(row["distance_km"])
            if altitude <= MIN_ALTITUDE_M or distance <= 0:
                continue
            points.append(
                (distance, float(row["rssi_dbm"]), altitude / M_PER_KM))
    if not points:
        sys.exit(f"error: {csv_path} has no usable rows")
    return sorted(points, key=lambda p: p[2])


def expected_signal_power(rssi, snr):
    return rssi + snr - 10 * math.log10(1 + 10 ** (snr / 10))


def load_pinelo(csv_path):
    """Sea receptions at the 1040 m gateway as (distance km, ESP dBm, SNR dB)."""
    points = []
    with open(csv_path, newline="", encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if row["gw_eui"] != PINELO_GATEWAY_EUI or row["land_or_sea"] != "sea":
                continue
            distance = float(row["distance_to_gw_km"])
            if distance <= 0:
                continue
            snr = float(row["snr_db"])
            points.append((distance, expected_signal_power(
                float(row["rssi_dbm"]), snr), snr))
    if not points:
        sys.exit(f"error: {csv_path} has no sea receptions at gateway {PINELO_GATEWAY_EUI}")
    return points


def main():
    args = parse_args()
    points = load_points(args.input)

    # With n fixed, the least-squares fit of A is the mean of ESP + 10·n·log10(d).
    a = sum(p[1] + 10 * PATH_LOSS_EXPONENT * math.log10(p[0])
            for p in points) / len(points)

    plt.rcParams.update({
        "font.family": "serif",
        "font.size": 7,
        "axes.edgecolor": AXIS_COLOR,
        "axes.labelcolor": TEXT_COLOR,
        "xtick.color": TEXT_COLOR,
        "ytick.color": TEXT_COLOR,
        "axes.spines.top": False,
        "axes.spines.right": False,
    })
    fig, ax = plt.subplots(figsize=FIGURE_SIZE_IN)
    ax.grid(True, color=GRID_COLOR, linewidth=0.6)
    ax.set_axisbelow(True)

    pinelo = None
    if not args.no_pinelo and args.pinelo.is_file():
        pinelo = load_pinelo(args.pinelo)
        a_pinelo = sum(p[1] + 10 * PATH_LOSS_EXPONENT * math.log10(p[0])
                       for p in pinelo) / len(pinelo)
        horizon_km = math.sqrt(2 * K_FACTOR * EARTH_RADIUS_KM * PINELO_GATEWAY_HEIGHT_KM)
        ax.scatter([p[0] for p in pinelo], [p[1] for p in pinelo], color=PINELO_COLOR,
                   s=PINELO_MARKER_AREA, alpha=PINELO_MARKER_ALPHA, edgecolors="none",
                   zorder=1, label="Pinelo et al., sea (gateway at 1040 m)")
        ax.axvline(horizon_km, color=PINELO_COLOR, linestyle="-.", linewidth=0.8,
                   label=f"Radio horizon, 1040 m gateway ({horizon_km:.0f} km)")

    cmap = LinearSegmentedColormap.from_list("altitude", ALTITUDE_RAMP)
    norm = Normalize(vmin=0, vmax=max(p[2] for p in points))
    scatter = ax.scatter([p[0] for p in points], [p[1] for p in points], c=[p[2] for p in points],
                         cmap=cmap, norm=norm, s=MARKER_AREA, alpha=MARKER_ALPHA, edgecolors="none",
                         zorder=2)

    d_first = min(p[0] for p in points)
    d_last = X_MAX_KM
    fit_d = [d_first + (d_last - d_first) * i / (FIT_SAMPLES - 1)
             for i in range(FIT_SAMPLES)]
    ax.plot(fit_d, [a - 10 * PATH_LOSS_EXPONENT * math.log10(d) for d in fit_d],
            color=FIT_COLOR, linewidth=1.0,
            label=f"Free-space fit ($A$ = {a:.1f} dBm)".replace(" -", " −"))

    # Free-space reference, ITU-R P.525 eq. (4): Lbf = 32.4 + 20·log10(f MHz) + 20·log10(d km)
    p0 = EIRP_DBM - 32.4 - 20 * math.log10(FREQUENCY_MHZ)
    ax.plot(fit_d, [p0 - 20 * math.log10(d) for d in fit_d],
            color=THEORY_COLOR, linestyle="--", linewidth=0.8,
            label=f"Ideal free space ($P_0$ = {p0:.1f} dBm)".replace(" -", " −"))

    # Gateway sensitivity, and where the fitted line reaches it: d_max = 10^((A - S) / 20)
    d_max = 10 ** ((a - SENSITIVITY_DBM) / 20)
    ax.axhline(SENSITIVITY_DBM, color=SENSITIVITY_COLOR, linestyle=":", linewidth=0.8,
               label=f"Sensitivity SX1302/SX1303, SF12 ({SENSITIVITY_DBM:.0f} dBm)".replace("(-", "(−"))

    esp = [p[1] for p in points] + [a - 20 *
                                    math.log10(X_MAX_KM), SENSITIVITY_DBM]
    if pinelo:
        esp += [p[1] for p in pinelo]
    ax.xaxis.set_major_locator(MultipleLocator(DISTANCE_TICK_KM))
    ax.yaxis.set_major_locator(MultipleLocator(RSSI_TICK_DB))
    ax.set_xlim(0, X_MAX_KM)
    ax.set_ylim(math.floor(min(esp) / RSSI_TICK_DB) * RSSI_TICK_DB,
                math.ceil(max(esp) / RSSI_TICK_DB) * RSSI_TICK_DB)
    ax.set_ylabel("Expected signal power (dBm)", fontsize=8)
    legend = ax.legend(frameon=False, fontsize=6,
                       loc="upper right", labelcolor=TEXT_COLOR)
    for handle in legend.legend_handles:
        handle.set_alpha(1)
        if hasattr(handle, "set_sizes"):
            handle.set_sizes([8])

    fig.tight_layout(rect=(0, 0.13, 1, 1))
    fig.supxlabel("Slant distance to gateway (km)",
                  fontsize=8, color=TEXT_COLOR, y=0.09)

    colorbar_ax = fig.add_axes((0.2, 0.03, 0.6, 0.015))
    colorbar = fig.colorbar(scatter, cax=colorbar_ax, orientation="horizontal")
    colorbar.set_label("Balloon altitude (km)", fontsize=7, color=TEXT_COLOR)
    colorbar.outline.set_visible(False)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(args.output, bbox_inches="tight")
    print(f"Wrote {args.output} ({len(points)
                                  } receptions, A = {a:.1f} dBm at 1 km, d_max = {d_max:.0f} km)")
    if pinelo:
        print(f"Pinelo et al.: {len(pinelo)} sea receptions, A = {a_pinelo:.1f} dBm at 1 km, "
              f"max {max(p[0] for p in pinelo):.1f} km, horizon {horizon_km:.0f} km")


if __name__ == "__main__":
    main()
