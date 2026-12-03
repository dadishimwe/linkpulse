#!/usr/bin/env python3
"""Bundle the local dashboard into one offline HTML file without embedding CSV data."""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent
html = (ROOT / "index.html").read_text(encoding="utf-8")
css = (ROOT / "styles.css").read_text(encoding="utf-8")
core = (ROOT / "core.js").read_text(encoding="utf-8")
app = (ROOT / "app.js").read_text(encoding="utf-8")

html = html.replace('<link rel="stylesheet" href="styles.css">', f'<style>\n{css}\n</style>')
html = re.sub(r'\s*<script src="core\.js" defer></script>\s*<script src="app\.js" defer></script>', '', html)
core = re.sub(r"</script", r"<\\/script", core, flags=re.IGNORECASE)
app = re.sub(r"</script", r"<\\/script", app, flags=re.IGNORECASE)
inline_scripts = f'\n<script>\n{core}\n</script>\n<script>\n{app}\n</script>\n'
html = html.replace('</body>', inline_scripts + '</body>')

source_out = ROOT / "LinkPulse.html"
root_out = ROOT.parent / "LinkPulse.html"
source_out.write_text(html, encoding="utf-8")
root_out.write_text(html, encoding="utf-8")
print(f"Built {source_out} and {root_out} ({root_out.stat().st_size:,} bytes); no CSV/demo rows were embedded.")
