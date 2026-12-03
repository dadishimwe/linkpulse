# LinkPulse ToDo

- [x] **Import local multi-link CSV data.** Import timestamped CSV files with one or more link columns; parse speed values with units while preserving every sample’s original timestamp-level granularity. Keep imported data and analysis in the browser; do not upload CSV contents to a server. Support the supplied `Time`, `KTRN`, `MTN`, and `STARLINK` layout and comparable CSV files with other link columns.

- [x] **Explore time ranges and visualize throughput.** Filter data by custom start and end times or quick presets such as the last 3 minutes, 3 hours, or 24 hours. Visualize throughput over time for each link, all links combined, or links side by side, with readable units and a consistent time axis.

- [x] **Measure estimated data consumption.** Show estimated data consumed per link and across all links for the selected period. Calculate usage from the available timestamped rate samples and make the estimate basis clear to the user.

- [x] **Summarize link and combined throughput.** Summarize combined and per-link throughput, including average, peak, and percentile rates for the selected time range.

- [x] **Compare two selected time periods.** Compare two selected time periods using matching traffic and usage metrics. Allow choosing the comparison period through custom start/end times or quick presets and show the difference clearly.

- [x] **Inspect and export detailed samples.** Inspect timestamp-level samples in a data table and export the filtered data.

- [x] **Deliver a privacy-first Vercel-inspired interface.** Provide a polished responsive dashboard that can run locally in a browser on macOS; support offline opening of the delivered standalone app file. Keep imported data and analysis local in the browser and do not upload CSV contents.