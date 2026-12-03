#!/usr/bin/env python3
"""Max range of each uplink against balloon altitude, one panel per spreading factor.

Each panel highlights one spreading factor; the others are drawn in light grey behind it.

Usage:
    python range-vs-altitude.py [-i INPUT.csv] [-o OUTPUT.pdf]

Defaults, relative to this script's folder:
    input:  ../../refined-data/range-vs-altitude.csv
    output: ../../figures/range-vs-altitude.pdf

The input CSV needs the columns spreading_factor, altitude_m, max_range_km.
"""

from matplotlib.ticker import MultipleLocator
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
                 "range-vs-altitude.csv").resolve()
DEFAULT_OUTPUT = (SCRIPT_DIR / ".." / ".." / "figures" /
                  "range-vs-altitude.pdf").resolve()

HIGHLIGHT_COLOR = "#2a78d6"
CONTEXT_COLOR = "#d3d1c7"
GRID_COLOR = "#ecebe5"
AXIS_COLOR = "#c3c2b7"
TEXT_COLOR = "#52514e"

FIGURE_SIZE_IN = (3.5, 5.0)
GRID_COLUMNS = 2
M_PER_KM = 1000.0
ALTITUDE_TICK_KM = 5
RANGE_TICK_KM = 100
HIGHLIGHT_LINE_WIDTH = 1.4
CONTEXT_LINE_WIDTH = 0.8
MARKER_SIZE = 3
REQUIRED_COLUMNS = ("spreading_factor", "altitude_m", "max_range_km")


def parse_args():
    parser = argparse.ArgumentParser(
        description="Chart max range against altitude, one panel per spreading factor.")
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
            if not row["altitude_m"] or not row["max_range_km"]:
                continue
            by_sf[int(row["spreading_factor"])].append(
                (float(row["altitude_m"]) / M_PER_KM,
                 float(row["max_range_km"]))
            )
    if not by_sf:
        sys.exit(f"error: {csv_path} has no data rows")
    return {sf: sorted(points) for sf, points in by_sf.items()}


def main():
    args = parse_args()
    by_sf = load_points(args.input)
    sfs = sorted(by_sf)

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

    max_alt = max(p[0] for pts in by_sf.values() for p in pts)
    max_range = max(p[1] for pts in by_sf.values() for p in pts)

    for ax, sf in zip(axes, sfs):
        ax.grid(True, color=GRID_COLOR, linewidth=0.6)
        ax.set_axisbelow(True)
        for other in sfs:
            if other == sf:
                continue
            pts = by_sf[other]
            ax.plot([p[0] for p in pts], [p[1] for p in pts],
                    color=CONTEXT_COLOR, linewidth=CONTEXT_LINE_WIDTH, zorder=1)
        pts = by_sf[sf]
        ax.plot([p[0] for p in pts], [p[1] for p in pts],
                color=HIGHLIGHT_COLOR, linewidth=HIGHLIGHT_LINE_WIDTH, marker="o",
                markersize=MARKER_SIZE, markeredgecolor="white", markeredgewidth=0.6, zorder=2)
        ax.set_title(f"SF{sf}", fontsize=9, loc="left", color=TEXT_COLOR)

        ax.xaxis.set_major_locator(MultipleLocator(ALTITUDE_TICK_KM))
        ax.yaxis.set_major_locator(MultipleLocator(RANGE_TICK_KM))
        ax.set_xlim(0, math.ceil(max_alt / ALTITUDE_TICK_KM)
                    * ALTITUDE_TICK_KM)
        ax.set_ylim(0, math.ceil(max_range / RANGE_TICK_KM) * RANGE_TICK_KM)

    for ax in axes[len(sfs):]:
        ax.set_visible(False)

    fig.supxlabel("Balloon altitude (km)", fontsize=9, color=TEXT_COLOR)
    fig.supylabel("Max range (km)", fontsize=9, color=TEXT_COLOR)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    fig.tight_layout()
    fig.savefig(args.output, bbox_inches="tight")
    print(f"Wrote {args.output}")


if __name__ == "__main__":
    main()
