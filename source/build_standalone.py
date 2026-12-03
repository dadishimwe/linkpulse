#!/usr/bin/env python3
"""Bundle the local dashboard and example CSV into one offline HTML file."""
from pathlib import Path
import json

ROOT = Path(__file__).resolve().parent
html = (ROOT / "index.html").read_text(encoding="utf-8")
css = (ROOT / "styles.css").read_text(encoding="utf-8")
js = (ROOT / "app.js").read_text(encoding="utf-8")
csv = (ROOT / "sample.csv").read_text(encoding="utf-8")
html = html.replace('<link rel="stylesheet" href="styles.css">', f'<style>\n{css}\n</style>')
html = html.replace('  <script src="demo-data.js" defer></script>\n  <script src="app.js" defer></script>', '')
safe_csv = json.dumps(csv, ensure_ascii=False).replace('<', '\\u003c').replace('>', '\\u003e').replace('&', '\\u0026')
inline_scripts = f'  <script>window.DEMO_CSV = {safe_csv};</script>\n  <script>\n{js}\n  </script>\n'
html = html.replace('</body>', inline_scripts + '</body>')
out = ROOT / "LinkPulse.html"
out.write_text(html, encoding="utf-8")
print(f"Built {out} ({out.stat().st_size:,} bytes)")
