# LinkPulse ToDo

- [x] **Import and inspect a local multi-link CSV.** Import timestamped CSV files with one or more link columns; parse speed values with units while preserving every original timestamp-level sample. Keep imported data and analysis in this browser; do not upload CSV contents to a server. Support timestamp headers such as `Time`, `Timestamp`, `DateTime`, or `Date`, and comparable CSV files with other link columns. A row with an unreadable timestamp is skipped; bare numbers without units are interpreted as bits per second.

- [x] **Maintain independent Download and Upload datasets.** Provide separate Download CSV and Upload CSV imports so either file can be replaced or cleared independently. Show each filename, time coverage, sample count, and sampling interval. Keep each direction's original timestamps and rows independently available, and retain unmatched links rather than requiring identical schemas.

- [x] **Provide Download, Upload, Combined, and Compare views.** Make the same time-range presets and custom range available in all direction views. Match link columns by normalized name while preserving original labels; show unmatched links. Combined and same-period comparisons use the union of both timelines and linear interpolation within each dataset's observed coverage only; do not extrapolate. The Download-vs-Upload view shows the two aggregate direction series and comparable per-link direction statistics.

- [x] **Clarify data consumption and direction metrics.** For the selected range, show Download consumed, Upload consumed, and Total consumed where data exists, with explicit direction labels. Provide per-link download/upload/total usage, average throughput, sampled peak and 95th-percentile rates; show upload/download asymmetry. Integrate rates between adjacent observations with the trapezoidal rule, make the result's estimated nature clear, and retain raw samples in the explorer and exports.

- [x] **Compare Download and Upload over the same selected period.** Report Download and Upload usage, average throughput, sampled peak, 95th percentile, total usage, and upload share/asymmetry for the same start/end range. Preserve the existing comparison of a selected time period against the previous period, previous day, or a custom time period.

- [x] **Configure and inspect a global Mbps threshold.** Let the user set one threshold in Mbps and select Download, Upload, or Combined as its target; persist the setting locally. Draw a dashed threshold on the applicable chart and report the selected series' range peak, peak above threshold, and estimated volume while the rate exceeded the threshold. Count full rate only during above-threshold portions, finding crossings by interpolation; label this method explicitly. List each breach's start, end, duration and estimated full-rate volume.

- [x] **Show per-link capacity utilization.** Allow a local maximum-capacity value in Mbps for each link; display peak utilization against that capacity without inventing a capacity when none is entered.

- [x] **Save and manage named local workspaces.** Keep the active paired datasets and a user-managed named dataset library on the device. Save, load, and delete named workspaces locally. Migrate legacy single-dataset saved state into the Download slot; do not introduce accounts, cloud sync, or server storage.

- [x] **Support drag-and-drop imports.** Provide separate, labeled drop zones for Download and Upload CSVs; keep the corresponding file picker available, and replace only the slot receiving the dropped file.

- [x] **Provide usable empty, theme, density and keyboard states.** Dark mode remains the default; provide a persistent light-mode toggle and compact-density toggle. Explain how to add the missing direction when only one dataset is present. Support keyboard shortcuts for direction modes, range presets, and help while ignoring keystrokes inside editable fields.

- [x] **Export charts, printable reports and direction-aware samples.** Download the selected chart as PNG and provide a clean print view. The searchable sample explorer and CSV export expose timestamp, Download, Upload, and Combined values when both directions are available, while preserving original source rows and marking interpolated values as estimates; export respects the active time range and search filter.

- [x] **Explore ranges and visualize throughput.** Filter by custom start/end times or quick presets such as the last 3 minutes, 3 hours, and 24 hours. Visualize per-link, combined, overlay, and side-by-side throughput with readable units and a consistent time axis.

- [x] **Measure estimated consumption and summarize throughput.** Estimate per-link and total data consumed for a selected period. Summarize average, sampled peak, and percentile throughput and make the calculation basis clear.

- [x] **Compare selected time periods.** Compare matching traffic and usage metrics across the selected period and a previous-period, previous-day, or custom baseline.

- [x] **Deliver a responsive local-first interface.** Provide a polished, Vercel-inspired dashboard that works in a browser on macOS and can open offline as a standalone app. Keep imported analysis on-device and do not upload CSV contents.
