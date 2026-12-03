"""Shared loading, styling and command-line handling for the spreading factor charts."""

import matplotlib.pyplot as plt
import argparse
import csv
import sys
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

import matplotlib

matplotlib.use("Agg")

SCRIPT_DIR = Path(__file__).resolve().parent
DATA_NAME = "sf-reception.csv"
DEFAULT_INPUT = (SCRIPT_DIR / ".." / ".." /
                 "refined-data" / DATA_NAME).resolve()
DEFAULT_OUTPUT_DIR = (SCRIPT_DIR / ".." / ".." / "figures").resolve()

SERIES_COLOR = "#2a78d6"
GRID_COLOR = "#e1e0d9"
AXIS_COLOR = "#c3c2b7"
TEXT_COLOR = "#52514e"


def parse_args(description, default_output_name, default_input_name=DATA_NAME):
    default_input = DEFAULT_INPUT.parent / default_input_name
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument(
        "-i", "--input", type=Path, default=default_input,
        help=f"CSV exported from the query (default: {default_input})",
    )
    parser.add_argument(
        "-o", "--output", type=Path, default=DEFAULT_OUTPUT_DIR / default_output_name,
        help=f"Figure to write; the extension sets the format (default: {
            DEFAULT_OUTPUT_DIR / default_output_name})",
    )
    args = parser.parse_args()
    if not args.input.is_file():
        sys.exit(f"error: input file not found: {args.input}")
    return args


def load_rows(csv_path, *columns):
    """Return rows sorted by spreading factor, with the requested columns as floats."""
    with open(csv_path, newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        missing = [c for c in ("spreading_factor", *columns)
                   if c not in (reader.fieldnames or [])]
        if missing:
            sys.exit(f"error: {csv_path} is missing column(s): {
                     ', '.join(missing)}")
        rows = []
        for row in reader:
            parsed = {"spreading_factor": int(row["spreading_factor"])}
            for c in columns:
                if row[c] in ("", None):
                    sys.exit(f"error: {csv_path} has an empty {
                             c} for SF{parsed['spreading_factor']}")
                parsed[c] = float(row[c])
            rows.append(parsed)
    if not rows:
        sys.exit(f"error: {csv_path} has no data rows")
    return sorted(rows, key=lambda r: r["spreading_factor"])


def apply_style():
    plt.rcParams.update({
        "font.family": "serif",
        "font.size": 9,
        "axes.edgecolor": AXIS_COLOR,
        "axes.labelcolor": TEXT_COLOR,
        "xtick.color": TEXT_COLOR,
        "ytick.color": TEXT_COLOR,
        "axes.spines.top": False,
        "axes.spines.right": False,
    })


def set_sf_ticks(ax, spreading_factors):
    ax.set_xticks(spreading_factors)
    ax.set_xticklabels([f"SF{sf}" for sf in spreading_factors])


def half_up(value, places):
    """Round like SQL ROUND(): halves go away from zero (23.25 -> 23.3)."""
    step = Decimal(1).scaleb(-places)
    return str(Decimal(str(value)).quantize(step, rounding=ROUND_HALF_UP))


def save(fig, output_path, extra_artists=None):
    output_path.parent.mkdir(parents=True, exist_ok=True)
    fig.tight_layout()
    fig.savefig(output_path, bbox_inches="tight",
                bbox_extra_artists=extra_artists)
    print(f"Wrote {output_path}")
