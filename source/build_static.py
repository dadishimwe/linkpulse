#!/usr/bin/env python3
"""Assemble the browser-only dashboard for a static host without copying CSV data."""
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT / "dist"
FILES = ("index.html", "styles.css", "core.js", "app.js", "manus-routes.json")

if OUTPUT.exists():
    shutil.rmtree(OUTPUT)
OUTPUT.mkdir(parents=True)
for name in FILES:
    shutil.copy2(ROOT / name, OUTPUT / name)
print(f"Prepared {OUTPUT} with {len(FILES)} app files; no CSV/demo rows were copied.")
