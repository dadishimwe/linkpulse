# LinkPulse — Network Traffic Dashboard

LinkPulse is a local-first bandwidth dashboard for timestamped, multi-link traffic exports. It runs in a modern browser on macOS without an account, backend, tracking, cloud sync, or live polling. Imported CSV contents are processed on-device and are never uploaded.

## Run on macOS

1. Download and unzip `LinkPulse-Mac.zip`, or download `LinkPulse.html` directly.
2. Open `LinkPulse.html` in Safari, Chrome, or another modern browser. No installation or terminal command is required.
3. Import a Download CSV and, optionally, a separate Upload CSV. Each slot can be replaced or cleared independently, or receive a file by drag-and-drop.
4. Choose a direction view, time range, or threshold. Save a named workspace to keep the file pair and preferences available in this browser.

The standalone HTML ships without CSV/demo rows. Dataset pairs and named workspace snapshots are saved in this browser's IndexedDB when available. A localStorage fallback is used where IndexedDB is unavailable. Moving to another browser/profile/device requires importing the source files again.

## CSV format

The first row should name a timestamp column (`Time`, `Timestamp`, `DateTime`, `Date`, or similar) and one or more link-rate columns. If no recognized timestamp name is present, the first column is used for time. CSV, tab-separated, and semicolon-separated files are supported. Rates may include units such as `Mb/s`, `Mbps`, `kb/s`, `Gb/s`, `MB/s`, or `bytes/s`; byte-rate values are converted to bits per second. Bare numbers are interpreted as bits per second. Unreadable timestamps are skipped; unparseable rate cells remain blank. Original source rows and timestamps remain available in the explorer and CSV export.

Download and Upload files retain independent timestamps and sampling intervals. Link names are matched case-insensitively after removing spaces and punctuation; one-sided/unmatched links remain visible. Combined and Compare charts use the union of observed timestamps and linear interpolation only between samples inside each file's observed coverage; values are not extrapolated beyond coverage. Export columns mark whether a direction has an exact source row and identify values as estimates where appropriate.

## Analytics

- Download, Upload, Combined, and same-period Download-vs-Upload views, with per-link overlays, total, and small-multiple charts.
- Preset windows (3 minutes, 15 minutes, 1 hour, 3 hours, 24 hours, and all data) or custom start/end times. Relative presets are anchored to the latest loaded timestamp.
- Estimated Download, Upload, and total data consumption; time-weighted average, sampled peak, and 95th-percentile rates; per-link share and optional capacity utilization.
- A persistent Mbps capacity threshold targeting Download, Upload, or **Both** (the same limit on combined Download and combined Upload separately — not download+upload summed). Charts show a dashed capacity line; metrics report peak excess (`max rate − limit`) and **excess volume** integrating only `(rate − limit)` while above the limit.
- Previous-period, previous-day, or custom-period comparisons; searchable timestamp explorer; range CSV export; chart PNG; and print layout.

Data consumption is an estimate: rate samples are integrated between neighboring timestamps with the trapezoidal rule. No finer-grained traffic counters can be inferred from rate-only exports. Combined usage adds Download and Upload volumes integrated on their respective timelines.

## Local workspace and controls

Named workspaces, theme, compact density, threshold settings, time range, and per-link capacity values are stored locally in this browser. Dark mode is the default; use the top-bar controls for light mode and compact density. Keyboard shortcuts: `D` Download, `U` Upload, `C` Combined, `X` Compare; `1` 3m, `2` 15m, `3` 1h, `4` 3h, `5` 24h, `6` All; `?` opens help and `Esc` closes it. Shortcuts are ignored while typing in editable controls.

## Source and builds

The readable source and build scripts are in `source/`. From the repository root, run `cd source && python3 build_standalone.py` to regenerate both `source/LinkPulse.html` and the Mac-ready root `LinkPulse.html` without embedding CSV rows. Run `cd source && python3 build_static.py` to assemble a static-host output in `source/dist/`. Neither build script copies CSV/demo data into its output.
