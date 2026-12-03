#!/usr/bin/env python3
"""Gateways that heard each uplink vs gateways within the radio horizon, by altitude and spreading factor.

Solid line: gateways that heard the uplink.
Dashed line, same colour: gateways within the radio horizon (should have heard).

Usage:
    python chart_heard_vs_horizon.py [-i INPUT.csv] [-o OUTPUT.pdf]

Defaults, relative to this script's folder:
    input:  ../../refined-data/heard-vs-horizon.csv
    output: ../../figures/heard-vs-horizon.pdf

The input CSV needs the columns spreading_factor, altitude_m, gateways_heard, gateways_in_horizon.
"""

from collections import defaultdict

import matplotlib.pyplot as plt
from matplotlib.lines import Line2D

from chart_common import GRID_COLOR, TEXT_COLOR, apply_style, load_rows, parse_args, save

SF_COLORS = {
    7: "#2a78d6",
    8: "#eb6834",
    9: "#1baf7a",
    10: "#eda100",
    11: "#e87ba4",
    12: "#008300",
}
SF_MARKERS = {7: "o", 8: "s", 9: "^", 10: "D", 11: "v", 12: "P"}

FIGURE_SIZE_IN = (7.0, 4.2)
M_PER_KM = 1000.0
LINE_WIDTH = 1.6
MARKER_SIZE = 3.5
DASH_PATTERN = (4, 2)


def main():
    args = parse_args(
        "Chart gateways heard vs gateways within the radio horizon, by altitude and spreading factor.",
        "heard-vs-horizon.pdf",
        default_input_name="heard-vs-horizon.csv",
    )
    rows = load_rows(args.input, "altitude_m",
                     "gateways_heard", "gateways_in_horizon")

    by_sf = defaultdict(list)
    for r in rows:
        by_sf[r["spreading_factor"]].append(r)

    apply_style()
    fig, ax = plt.subplots(figsize=FIGURE_SIZE_IN)
    ax.yaxis.grid(True, which="major", color=GRID_COLOR, linewidth=0.8)
    ax.set_axisbelow(True)

    for sf in sorted(by_sf):
        points = sorted(by_sf[sf], key=lambda r: r["altitude_m"])
        color = SF_COLORS.get(sf, TEXT_COLOR)
        marker = SF_MARKERS.get(sf, "o")
        alt_km = [p["altitude_m"] / M_PER_KM for p in points]

        ax.plot(alt_km, [p["gateways_heard"] for p in points],
                color=color, linewidth=LINE_WIDTH, marker=marker, markersize=MARKER_SIZE)
        ax.plot(alt_km, [p["gateways_in_horizon"] for p in points],
                color=color, linewidth=LINE_WIDTH, linestyle=(0, DASH_PATTERN))

    ax.set_yscale("log")
    ax.set_xlabel("Balloon altitude (km)")
    ax.set_ylabel("Gateways (log scale)")
    ax.set_xlim(left=0)

    sf_handles = [
        Line2D([], [], color=SF_COLORS.get(sf, TEXT_COLOR), marker=SF_MARKERS.get(sf, "o"),
               markersize=MARKER_SIZE + 1, linewidth=LINE_WIDTH, label=f"SF{sf}")
        for sf in sorted(by_sf)
    ]
    style_handles = [
        Line2D([], [], color=TEXT_COLOR, linewidth=LINE_WIDTH, label="Heard"),
        Line2D([], [], color=TEXT_COLOR, linewidth=LINE_WIDTH, linestyle=(0, DASH_PATTERN),
               label="Within radio horizon"),
    ]
    sf_legend = ax.legend(handles=sf_handles, frameon=False, fontsize=8, ncol=len(sf_handles),
                          loc="lower center", bbox_to_anchor=(0.5, 1.0))
    ax.add_artist(sf_legend)
    ax.legend(handles=style_handles, frameon=False,
              fontsize=8, loc="lower right")

    save(fig, args.output, extra_artists=[sf_legend])


if __name__ == "__main__":
    main()
