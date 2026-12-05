#!/usr/bin/env python3
"""SNR of each reception against slant distance to the gateway, one panel per spreading factor,
coloured by balloon altitude.

Usage:
    python snr-vs-distance.py [-i INPUT.csv] [-o OUTPUT.pdf]

Defaults, relative to this script's folder:
    input:  ../../refined-data/snr-vs-distance.csv
    output: ../../figures/snr-vs-distance.pdf

The input CSV needs the columns spreading_factor, altitude_m, snr_db, distance_km.
"""

from matplotlib.ticker import MultipleLocator
from matplotlib.colors import LinearSegmentedColormap, Normalize
import matplotlib.pyplot as plt
import argparse
import csv
import math
import sys
from collections import defaultdict
from pathlib import Path

import matplotlib

matplotlib.use("Agg")

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_INPUT = (SCRIPT_DIR / ".." / ".." / "refined-data" /
                 "snr-vs-distance.csv").resolve()
DEFAULT_OUTPUT = (SCRIPT_DIR / ".." / ".." / "figures" /
                  "snr-vs-distance.pdf").resolve()

ALTITUDE_RAMP = ["#B5D4F4", "#378ADD", "#0C447C"]
NOISE_FLOOR_COLOR = "#898781"
GRID_COLOR = "#ecebe5"
AXIS_COLOR = "#c3c2b7"
TEXT_COLOR = "#52514e"

FIGURE_SIZE_IN = (3.5, 5.4)
GRID_COLUMNS = 2
M_PER_KM = 1000.0
NOISE_FLOOR_DB = 0.0
DISTANCE_TICK_KM = 200
SNR_TICK_DB = 10
MARKER_AREA = 5
MARKER_ALPHA = 0.85
REQUIRED_COLUMNS = ("spreading_factor", "altitude_m", "snr_db", "distance_km")


def parse_args():
    parser = argparse.ArgumentParser(
        description="Chart SNR against slant distance, one panel per spreading factor, coloured by altitude."
    )
    parser.add_argument("-i", "--input", type=Path, default=DEFAULT_INPUT,
                        help=f"CSV to read (default: {DEFAULT_INPUT})")
    parser.add_argument("-o", "--output", type=Path, default=DEFAULT_OUTPUT,
                        help=f"Figure to write; the extension sets the format (default: {DEFAULT_OUTPUT})")
    args = parser.parse_args()
    if not args.input.is_file():
        sys.exit(f"error: input file not found: {args.input}")
    return args


def load_points(csv_path):
    by_sf = defaultdict(list)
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
            by_sf[int(row["spreading_factor"])].append(
                (float(row["distance_km"]), float(row["snr_db"]),
                 float(row["altitude_m"]) / M_PER_KM)
            )
    if not by_sf:
        sys.exit(f"error: {csv_path} has no usable rows")
    return {sf: sorted(points, key=lambda p: p[2]) for sf, points in by_sf.items()}


def main():
    args = parse_args()
    by_sf = load_points(args.input)
    sfs = sorted(by_sf)
    all_points = [p for pts in by_sf.values() for p in pts]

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
    rows = math.ceil(len(sfs) / GRID_COLUMNS)
    fig, axes = plt.subplots(
        rows, GRID_COLUMNS, figsize=FIGURE_SIZE_IN, sharex=True, sharey=True)
    axes = axes.flatten()

    cmap = LinearSegmentedColormap.from_list("altitude", ALTITUDE_RAMP)
    norm = Normalize(vmin=0, vmax=max(p[2] for p in all_points))
    max_distance = max(p[0] for p in all_points)
    min_snr = min(p[1] for p in all_points)
    max_snr = max(max(p[1] for p in all_points), NOISE_FLOOR_DB)

    scatter = None
    for ax, sf in zip(axes, sfs):
        ax.grid(True, color=GRID_COLOR, linewidth=0.6)
        ax.set_axisbelow(True)
        pts = by_sf[sf]
        scatter = ax.scatter([p[0] for p in pts], [p[1] for p in pts], c=[p[2] for p in pts],
                             cmap=cmap, norm=norm, s=MARKER_AREA, alpha=MARKER_ALPHA, edgecolors="none")
        ax.axhline(NOISE_FLOOR_DB, color=NOISE_FLOOR_COLOR,
                   linestyle="--", linewidth=0.8)
        ax.set_title(f"SF{sf}", fontsize=8, loc="left", color=TEXT_COLOR)
        ax.xaxis.set_major_locator(MultipleLocator(DISTANCE_TICK_KM))
        ax.yaxis.set_major_locator(MultipleLocator(SNR_TICK_DB))
        ax.set_xlim(0, math.ceil(max_distance / DISTANCE_TICK_KM)
                    * DISTANCE_TICK_KM)
        ax.set_ylim(math.floor(min_snr / SNR_TICK_DB) * SNR_TICK_DB,
                    math.ceil(max_snr / SNR_TICK_DB) * SNR_TICK_DB)

    for ax in axes[len(sfs):]:
        ax.set_visible(False)

    fig.supylabel("SNR (dB)", fontsize=8, color=TEXT_COLOR)
    fig.tight_layout(rect=(0, 0.11, 1, 1))
    fig.supxlabel("Slant distance to gateway (km)",
                  fontsize=8, color=TEXT_COLOR, y=0.075)

    colorbar_ax = fig.add_axes((0.2, 0.03, 0.6, 0.012))
    colorbar = fig.colorbar(scatter, cax=colorbar_ax, orientation="horizontal")
    colorbar.set_label("Balloon altitude (km)", fontsize=7, color=TEXT_COLOR)
    colorbar.outline.set_visible(False)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(args.output, bbox_inches="tight")
    print(f"Wrote {args.output} ({len(all_points)} receptions)")


if __name__ == "__main__":
    main()
