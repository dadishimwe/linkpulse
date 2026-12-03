# LinkPulse — Network Traffic Dashboard

LinkPulse is a local-first bandwidth dashboard for timestamped, multi-link CSV exports. It works without an account, backend, or network connection.

## Run on macOS

1. Download and unzip `LinkPulse-Mac.zip`, or download `LinkPulse.html` directly.
2. Open `LinkPulse.html` in Safari, Chrome, or another modern browser. No installation or terminal command is required.
3. Use **Import CSV** to choose a traffic export from your Mac. The attached example dataset is included in the app so the dashboard opens with a working example.

Imported datasets are parsed on-device and saved in this browser's on-device storage (IndexedDB and localStorage) for the next visit. The CSV contents are never uploaded. If you move to another browser or browser profile, import the file there again.

## CSV format

The first row should name a timestamp column (`Time`, `Timestamp`, `DateTime`, or similar) and one or more link-rate columns. Any non-time column is treated as a link. Rates may include units such as `Mb/s`, `Mbps`, `kb/s`, `Gb/s`, or `MB/s`; byte-rate units are converted to bits per second for consistent comparison. Timestamped rows are kept at their original granularity. A row with no readable timestamp is skipped. Bare numbers without units are interpreted as bits per second.

## What the dashboard shows

- Per-link, combined, and overlay throughput charts, plus side-by-side small multiples.
- Preset windows (3 minutes, 15 minutes, 1 hour, 3 hours, 24 hours, and all data) or a custom start/end range. Relative presets are anchored to the latest timestamp in the selected CSV, not the computer's current clock.
- Estimated per-link and total data consumption, average throughput, sampled peak, and 95th-percentile throughput.
- A previous-period, previous-day, or custom-period comparison.
- A searchable timestamp-level table and CSV export with original readings and normalized bits/s columns; the explorer's export button applies the active search filter.

Data consumption is an estimate. Link rates are integrated between neighboring samples using the trapezoidal rule; no finer-grained traffic counters can be inferred from a rate-only export. Original rows and values remain available in the explorer.

## Source files

`index.html`, `styles.css`, `app.js`, and `sample.csv` are the readable project source. Run `python3 build_standalone.py` to regenerate the self-contained `LinkPulse.html`, or `python3 build_static.py` to assemble a static-host output in `dist/`.
