"""Inject data/coast_min.json and data/flight.json into src/page.html and write index.html."""
import pathlib
root = pathlib.Path(__file__).resolve().parent.parent
html = (root / "src" / "page.html").read_text(encoding="utf-8")
html = html.replace("__COAST__", (root / "data" / "coast_min.json").read_text()).replace("__FLIGHT__", (root / "data" / "flight.json").read_text())
(root / "index.html").write_text(html, encoding="utf-8")
print("wrote", root / "index.html")
