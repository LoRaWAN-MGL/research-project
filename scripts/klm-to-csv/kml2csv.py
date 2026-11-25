#!/usr/bin/env python3
"""Convert a KML <gx:Track> (e.g. a balloon flight) to CSV and print a summary.

Usage:
    python kml_to_csv.py [-i INPUT.kml] [-o OUTPUT.csv]

Defaults, relative to this script's folder:
    input:  ../raw-data/balloon-flight/FlightAware_SKOLL03___20261028.kml
    output: ../refined-data/balloon-coordinates.csv
The output folder is created if it doesn't exist.
"""

import argparse
import csv
import sys
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path

KML = "{http://www.opengis.net/kml/2.2}"
GX = "{http://www.google.com/kml/ext/2.2}"

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_INPUT = (
    SCRIPT_DIR / ".." / ".." / "raw-data" / "balloon-flight" /
    "FlightAware_SKOLL03___20261028.kml"
).resolve()
DEFAULT_OUTPUT = (SCRIPT_DIR / ".." / ".." / "refined-data" / "flight-coordinates" /
                  "balloon-coordinates.csv").resolve()


def parse_time(text):
    """Parse an ISO 8601 timestamp, accepting a trailing 'Z' for UTC."""
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def read_track_points(kml_path):
    """Return a list of (timestamp, lat, lon, alt) text values from every gx:Track in the file."""
    root = ET.parse(kml_path).getroot()
    tracks = root.findall(f".//{GX}Track")
    if not tracks:
        sys.exit(f"error: no <gx:Track> found in {kml_path}")

    points = []
    for n, track in enumerate(tracks, start=1):
        whens = [(e.text or "").strip() for e in track.findall(f"{KML}when")]
        coords = [(e.text or "").split() for e in track.findall(f"{GX}coord")]

        if len(whens) != len(coords):
            sys.exit(
                f"error: track {n} has {len(whens)} <when> but {
                    len(coords)} <gx:coord> elements"
            )

        for i, (when, coord) in enumerate(zip(whens, coords), start=1):
            if not when or len(coord) < 2:
                sys.exit(f"error: track {n}, point {
                         i} is empty or malformed: {when!r} {coord!r}")
            lon, lat = coord[0], coord[1]
            alt = coord[2] if len(coord) > 2 else None
            try:
                for value in (lon, lat, alt):
                    if value is not None:
                        float(value)
            except ValueError:
                sys.exit(f"error: track {n}, point {
                         i} has a non-numeric coordinate: {coord!r}")
            points.append((when, lat, lon, alt))

    if not points:
        sys.exit(f"error: the track(s) in {kml_path} contain no points")
    return points


def write_csv(points, csv_path):
    csv_path.parent.mkdir(parents=True, exist_ok=True)
    with open(csv_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["timestamp_utc", "latitude",
                        "longitude", "altitude_m"])
        for when, lat, lon, alt in points:
            writer.writerow([when, lat, lon, "" if alt is None else alt])


def print_summary(points, csv_path):
    times = [parse_time(p[0]) for p in points]
    print(f"Wrote {len(points)} rows to {csv_path}")
    print(f"Time span: {points[0][0]} -> {points[-1][0]}")

    with_alt = [(float(p[3]), p[0]) for p in points if p[3] is not None]
    if with_alt:
        max_alt, max_alt_time = max(with_alt, key=lambda a: a[0])
        print(f"Max altitude: {max_alt:g} m at {max_alt_time}")
        print(f"First altitude: {with_alt[0][0]:g} m, last altitude: {
              with_alt[-1][0]:g} m")
    else:
        print("No altitude data in track")

    gaps = [((b - a).total_seconds(), points[i][0])
            for i, (a, b) in enumerate(zip(times, times[1:]))]
    backwards = sum(1 for seconds, _ in gaps if seconds <= 0)
    print(f"Non-increasing timestamps: {backwards}")
    if gaps:
        print("Largest gaps:")
        for seconds, start in sorted(gaps, reverse=True)[:3]:
            print(f"  {seconds:g} s after {start}")


def main():
    parser = argparse.ArgumentParser(
        description="Convert a KML gx:Track to CSV.")
    parser.add_argument(
        "-i", "--input", type=Path, default=DEFAULT_INPUT,
        help=f"KML file to read (default: {DEFAULT_INPUT})",
    )
    parser.add_argument(
        "-o", "--output", type=Path, default=DEFAULT_OUTPUT,
        help=f"CSV file to write (default: {DEFAULT_OUTPUT})",
    )
    args = parser.parse_args()

    if not args.input.is_file():
        sys.exit(f"error: input file not found: {args.input}")

    points = read_track_points(args.input)
    write_csv(points, args.output)
    print_summary(points, args.output)


if __name__ == "__main__":
    main()
