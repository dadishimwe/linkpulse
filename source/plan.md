# LinkPulse Feature Extension Plan

## Product and implementation approach

Extend the current static, browser-only dashboard into a paired-download/upload workspace. Preserve independent source datasets and native timestamps; calculate each direction on its own timeline. For Combined and same-period Compare displays, form the sorted union of timestamps and linearly interpolate only within each source's observed coverage. Do not extrapolate beyond a direction's first/last sample. Match links using a stable normalized column key while retaining each original label and keeping one-sided links visible. Combined usage is the sum of separately integrated Download and Upload usage, so differing sampling clocks do not discard either direction. Label all integrated volumes as estimates and preserve original imported samples for inspection/export.

Persist the active workspace, named local workspace library, direction/time-range preferences, threshold target/value, theme, density, and per-link capacity settings in IndexedDB. Keep IndexedDB database/store compatibility and migrate the legacy single-dataset record into the Download slot. Keep a localStorage fallback for browsers without IndexedDB, without sending any data to a service.

Use one global Mbps capacity with selectable Download, Upload, or Both targets. Both means the same Mbps limit on combined Download and combined Upload separately — never on download+upload summed. Draw a dashed capacity line on Download, Upload, and Compare charts, find crossings by linear interpolation, and report **peak excess** (`max rate − limit`) plus **excess volume** integrating only `(rate − limit)` while above. Show breach intervals with excess volume. Keep chart/range/period metrics meaningful for selected direction, expose down/up/total usage together when both directions exist, and show per-link utilization only when the user supplies a capacity.

Support separate import controls and drop zones, independent replacement/clearing, drag-and-drop, a searchable local workspace library, short range and direction keyboard shortcuts, chart PNG export, and print layout. Dark remains the default; persist optional light and compact presentation modes. Do not add accounts, cloud sync, live polling, or change network/service requirements.

## Design

Continue the existing Vercel-inspired technical dashboard: restrained near-black surfaces, fine borders, monospace labels for measurements, muted text, and a crisp mint accent for local/privacy and primary actions. Keep the current dark palette as the default and add a warm neutral light palette through theme variables. Maintain the existing desktop sidebar and compact responsive layout; use clearly separated Download and Upload slots, an always-visible direction control, and a prominent empty state that tells the user which file can be imported next. Prefer clear data labels and small multiples over decorative graphics. Use subtle state transitions only, respect reduced motion, and preserve keyboard focus visibility.

## Project structure

- `core.js`: pure parsing, normalization, timeline interpolation, integration, threshold-breach, and statistics functions; exported for browser and Node checks.
- `app.js`: workspace/persistence, UI state, canvas rendering, local import/export, capacity settings, named library, preferences, keyboard/drop/print/PNG interactions.
- `index.html`: accessible dashboard controls, empty states, paired dataset selectors, metrics, comparison, breach timeline, and explorer.
- `styles.css`: responsive dashboard styling, dark/light palettes, density mode, and print rules.
- `build_standalone.py`: produce one offline HTML application without embedding any CSV/demo rows.
- `build_static.py` and `manus-routes.json`: assemble the browser-only static build and preserve route declaration.
- `README.md`: macOS, privacy, import, matching/interpolation, usage estimation, threshold, and local-storage documentation.
- `TODO.md`: acceptance outcomes and implementation status.
