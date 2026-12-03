'use strict';

(() => {
  const COLORS = ['#57e3a3', '#ffa871', '#a88bfa', '#61b9ff', '#ff717d', '#e4cf6e', '#5fd3d8', '#f18ccc'];
  const PRESETS = { '3m': 180000, '15m': 900000, '1h': 3600000, '3h': 10800000, '24h': 86400000 };
  const PAGE_SIZE = 100;
  const DB_NAME = 'linkpulse-local';
  const STORE_NAME = 'workspace';
  let db = null;
  let dataset = null;
  let rangePreset = '3h';
  let customRange = null;
  let compareMode = 'previous';
  let customCompare = null;
  let chartMode = 'overlay';
  let selectedLinks = new Set();
  let tablePage = 0;
  let toastTimer = null;
  let chartModel = null;
  let visibleRows = [];

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => Array.from(document.querySelectorAll(selector));

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }
  function csvEscape(value) {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }
  function parseCsv(text, delimiter) {
    const first = text.split(/\r?\n/, 1)[0] || '';
    if (!delimiter) {
      const candidates = [',', '\t', ';'];
      delimiter = candidates.sort((a, b) => first.split(b).length - first.split(a).length)[0];
    }
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"' && field.length === 0) quoted = true;
      else if (c === delimiter) { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
      else field += c;
    }
    row.push(field.replace(/\r$/, ''));
    if (row.some((cell) => cell.length) || rows.length === 0) rows.push(row);
    return rows.filter((cells) => cells.some((cell) => String(cell).trim() !== ''));
  }
  function parseTimestamp(value) {
    let text = String(value ?? '').trim().replace(/^\uFEFF/, '');
    if (!text) return NaN;
    // JavaScript engines vary on SQL-style timestamps; normalize the common form.
    if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(text)) text = text.replace(/\s+/, 'T');
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  function parseRate(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return { bps: null, valid: false, bare: false };
    const match = raw.match(/^\s*([+-]?(?:\d+(?:[.,]\d+)*|[.,]\d+))\s*([kKmMgGtT]?)\s*(bits?|bytes?|[bB])?\s*(?:\/\s*s|ps)?\s*$/i);
    if (!match) return { bps: null, valid: false, bare: false };
    let numberText = match[1];
    if (numberText.includes(',') && numberText.includes('.')) numberText = numberText.replace(/,/g, '');
    else if (numberText.includes(',') && !/\d,\d{1,2}$/.test(numberText)) numberText = numberText.replace(/,/g, '');
    else numberText = numberText.replace(',', '.');
    const number = Number(numberText);
    if (!Number.isFinite(number) || number < 0) return { bps: null, valid: false, bare: false };
    const prefix = (match[2] || '').toLowerCase();
    const scale = { '': 1, k: 1e3, m: 1e6, g: 1e9, t: 1e12 }[prefix] || 1;
    const unitText = match[3] || '';
    const isBytes = /^bytes?$/i.test(unitText) || unitText === 'B';
    const bare = !match[2] && !unitText;
    return { bps: number * scale * (isBytes ? 8 : 1), valid: true, bare };
  }
  function buildDataset(csvText, sourceName) {
    const matrix = parseCsv(csvText);
    if (matrix.length < 2) throw new Error('This CSV needs a header row and at least one data row.');
    const headers = matrix[0].map((h) => String(h ?? '').replace(/^\uFEFF/, '').trim());
    const timeIndex = headers.findIndex((h) => /^(time|timestamp|date.?time|datetime|date)$/i.test(h));
    const ti = timeIndex >= 0 ? timeIndex : 0;
    const linkIndexes = headers.map((h, i) => ({ h, i })).filter(({ h, i }) => i !== ti && h !== '');
    if (!linkIndexes.length) throw new Error('No link columns found. Keep the timestamp in one column and one or more link-rate columns beside it.');
    const rows = [];
    let invalidTimes = 0, invalidRates = 0, bareRates = 0;
    for (let r = 1; r < matrix.length; r++) {
      const cells = matrix[r];
      const tRaw = cells[ti] ?? '';
      const t = parseTimestamp(tRaw);
      if (!Number.isFinite(t)) { invalidTimes++; continue; }
      const raw = linkIndexes.map(({ i }) => String(cells[i] ?? '').trim());
      const parsed = raw.map(parseRate);
      parsed.forEach((item) => { if (item.bare) bareRates++; else if (!item.valid && raw[parsed.indexOf(item)]) invalidRates++; });
      const values = parsed.map((item) => item.valid ? item.bps : null);
      const present = values.filter(Number.isFinite);
      rows.push({ t, timestamp: String(tRaw).trim(), raw, values, combined: present.length ? present.reduce((a, b) => a + b, 0) : null });
    }
    if (rows.length === 0) throw new Error('No usable timestamps were found. Check the date/time column format.');
    rows.sort((a, b) => a.t - b.t);
    const timeSamples = rows.map((row) => row.t);
    const intervals = [];
    for (let i = 1; i < timeSamples.length; i++) if (timeSamples[i] > timeSamples[i - 1]) intervals.push(timeSamples[i] - timeSamples[i - 1]);
    intervals.sort((a, b) => a - b);
    const medianInterval = intervals.length ? intervals[Math.floor(intervals.length / 2)] : null;
    const links = linkIndexes.map(({ h }, i) => ({ name: h, color: COLORS[i % COLORS.length] }));
    return {
      id: 'active', sourceName: sourceName || 'Imported CSV', links, rows,
      minTime: rows[0].t, maxTime: rows[rows.length - 1].t,
      medianInterval, invalidTimes, invalidRates, bareRates,
      importedAt: new Date().toISOString()
    };
  }
  function openDatabase() {
    if (!('indexedDB' in window)) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME, { keyPath: 'id' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
  }
  function saveWorkspace(value) {
    const serialized = JSON.stringify(value);
    try { localStorage.setItem('linkpulse-dataset', serialized); } catch (_) { /* IndexedDB remains the preferred larger store. */ }
    if (db) {
      try { const tx = db.transaction(STORE_NAME, 'readwrite'); tx.objectStore(STORE_NAME).put(value); } catch (_) { /* best effort */ }
    }
  }
  function loadWorkspace() {
    return new Promise((resolve) => {
      if (db) {
        try {
          const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get('active');
          request.onsuccess = () => resolve(request.result || readLocalFallback());
          request.onerror = () => resolve(readLocalFallback());
          return;
        } catch (_) { /* use local fallback */ }
      }
      resolve(readLocalFallback());
    });
  }
  function readLocalFallback() {
    try { const saved = localStorage.getItem('linkpulse-dataset'); return saved ? JSON.parse(saved) : null; }
    catch (_) { return null; }
  }
  function getRange() {
    if (!dataset) return { start: 0, end: 0 };
    if (rangePreset === 'all') return { start: dataset.minTime, end: dataset.maxTime };
    if (rangePreset === 'custom' && customRange) return customRange;
    const duration = PRESETS[rangePreset] || PRESETS['3h'];
    return { start: Math.max(dataset.minTime, dataset.maxTime - duration), end: dataset.maxTime };
  }
  function rowsInRange(start, end) {
    return dataset.rows.filter((row) => row.t >= start && row.t <= end);
  }
  function valueAt(row, index) {
    if (index === -1) return row.combined;
    return row.values[index];
  }
  function integrate(index, start, end) {
    const rows = dataset.rows;
    const left = Math.max(start, dataset.minTime);
    const right = Math.min(end, dataset.maxTime);
    if (right <= left) return 0;
    let bits = 0;
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1], b = rows[i];
      if (b.t <= left) continue;
      if (a.t >= right) break;
      const v0 = valueAt(a, index), v1 = valueAt(b, index);
      if (!Number.isFinite(v0) || !Number.isFinite(v1) || b.t <= a.t) continue;
      const segStart = Math.max(a.t, left), segEnd = Math.min(b.t, right);
      if (segEnd <= segStart) continue;
      const dt = b.t - a.t;
      const f0 = (segStart - a.t) / dt, f1 = (segEnd - a.t) / dt;
      const rate0 = v0 + (v1 - v0) * f0;
      const rate1 = v0 + (v1 - v0) * f1;
      bits += ((rate0 + rate1) / 2) * ((segEnd - segStart) / 1000);
    }
    return bits;
  }
  function percentile(values, p) {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!sorted.length) return 0;
    const position = (sorted.length - 1) * p;
    const lower = Math.floor(position), upper = Math.ceil(position);
    return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
  }
  function periodMetrics(start, end) {
    if (!dataset) return { usageBits: 0, avgBps: 0, peakBps: 0, p95Bps: 0, rows: [] };
    const rows = rowsInRange(start, end);
    const boundedStart = Math.max(start, dataset.minTime), boundedEnd = Math.min(end, dataset.maxTime);
    const usageBits = integrate(-1, start, end);
    const seconds = Math.max(0, (boundedEnd - boundedStart) / 1000);
    const rates = rows.map((row) => row.combined).filter(Number.isFinite);
    const observedPeak = rates.reduce((peak, rate) => Math.max(peak, rate), 0);
    return {
      usageBits,
      avgBps: seconds > 0 ? usageBits / seconds : (rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : 0),
      peakBps: observedPeak,
      p95Bps: percentile(rates, .95),
      rows
    };
  }
  function formatRate(bps, decimals = 1) {
    if (!Number.isFinite(bps) || bps <= 0) return '0 b/s';
    const units = [['Tb/s', 1e12], ['Gb/s', 1e9], ['Mb/s', 1e6], ['kb/s', 1e3], ['b/s', 1]];
    const [unit, scale] = units.find(([, value]) => bps >= value) || units[units.length - 1];
    const value = bps / scale;
    const digits = value >= 100 ? 0 : value >= 10 ? Math.min(decimals, 1) : decimals;
    return `${value.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: 0 })} ${unit}`;
  }
  function formatUsage(bits) {
    const bytes = Math.max(0, bits) / 8;
    const units = [['TB', 1e12], ['GB', 1e9], ['MB', 1e6], ['KB', 1e3], ['B', 1]];
    const [unit, scale] = units.find(([, value]) => bytes >= value) || units[units.length - 1];
    const value = bytes / scale;
    const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: value < 10 ? Math.min(2, digits) : 0 })} ${unit}`;
  }
  function localInputDate(timestamp) {
    if (!Number.isFinite(timestamp)) return '';
    const d = new Date(timestamp);
    const pad = (v) => String(v).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function parseInputDate(input) {
    const value = input?.value;
    return value ? new Date(value).getTime() : NaN;
  }
  function shortDate(timestamp) {
    return new Date(timestamp).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function preciseDate(timestamp) {
    return new Date(timestamp).toLocaleString(undefined, { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  function timeCoverageLabel(start, end) {
    const sameDay = new Date(start).toDateString() === new Date(end).toDateString();
    const opts = sameDay ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
    return `${new Date(start).toLocaleString(undefined, opts)} – ${new Date(end).toLocaleString(undefined, opts)}`;
  }
  function median(values) {
    const xs = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
    if (!xs.length) return null;
    return xs[Math.floor(xs.length / 2)];
  }
  function displayInterval(ms) {
    if (!ms) return 'unknown interval';
    const sec = ms / 1000;
    return sec >= 60 ? `~${(sec / 60).toFixed(sec >= 600 ? 0 : 1)} min intervals` : `~${Math.round(sec)} sec intervals`;
  }
  function showToast(message) {
    const el = $('#toast');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2700);
  }
  function activeRangeLabel(start, end) {
    if (rangePreset === 'all') return 'Entire dataset';
    if (rangePreset === 'custom') return 'Custom range';
    const labels = { '3m': 'Last 3 minutes', '15m': 'Last 15 minutes', '1h': 'Last hour', '3h': 'Last 3 hours', '24h': 'Last 24 hours' };
    return labels[rangePreset] || timeCoverageLabel(start, end);
  }
  function updateDatasetHeader() {
    $('#datasetName').textContent = dataset.sourceName;
    $('#datasetTopName').textContent = dataset.sourceName.replace(/\.csv$/i, '').slice(0, 28);
    $('#datasetMeta').textContent = `${dataset.rows.length.toLocaleString()} samples · ${dataset.links.length} ${dataset.links.length === 1 ? 'link' : 'links'} · ${displayInterval(dataset.medianInterval)}`;
    $('#coverageText').textContent = `${shortDate(dataset.minTime)} — ${shortDate(dataset.maxTime)}`;
    $('#linkCountSide').textContent = String(dataset.links.length);
    renderSidebarLinks();
  }
  function renderSidebarLinks() {
    const parent = $('#sidebarLinks');
    parent.replaceChildren();
    dataset.links.forEach((link, i) => {
      const button = document.createElement('button');
      button.className = 'sidebar-link';
      button.title = link.name;
      button.innerHTML = `<span class="link-color" style="--link-color:${link.color}"></span><span>${escapeHtml(link.name)}</span><span class="link-state">${selectedLinks.has(i) ? 'ON' : 'OFF'}</span>`;
      button.addEventListener('click', () => {
        if (selectedLinks.has(i)) selectedLinks.delete(i); else selectedLinks.add(i);
        renderDashboard();
      });
      parent.appendChild(button);
    });
  }
  function renderMetrics(range, rows) {
    const metrics = periodMetrics(range.start, range.end);
    $('#metricUsage').textContent = formatUsage(metrics.usageBits);
    $('#metricAverage').textContent = formatRate(metrics.avgBps);
    $('#metricPeak').textContent = formatRate(metrics.peakBps);
    $('#metricP95').textContent = formatRate(metrics.p95Bps);
    $('#filteredCount').textContent = rows.length.toLocaleString();
    $('#rangeContext').textContent = `${activeRangeLabel(range.start, range.end)} · latest sample anchored`;
    const samplePeriod = rows.length > 1 ? (rows.at(-1).t - rows[0].t) / 1000 : 0;
    $('#metricUsageUnit').textContent = samplePeriod ? `over ${Math.max(1, Math.round(samplePeriod / 60))} min` : 'estimated';
    const spark = $('#usageSpark');
    const points = rows.map((r) => r.combined).filter(Number.isFinite).slice(-45);
    if (points.length > 1) {
      const max = Math.max(...points) || 1;
      const coords = points.map((v, i) => `${(i / (points.length - 1)) * 100},${23 - (v / max) * 20}`).join(' ');
      spark.innerHTML = `<svg viewBox="0 0 100 24" preserveAspectRatio="none"><polyline points="${coords}" fill="none" stroke="#57e3a3" stroke-width="1.4" vector-effect="non-scaling-stroke"/><polyline points="0,24 ${coords} 100,24" fill="#57e3a3" opacity=".25"/></svg>`;
    } else spark.replaceChildren();
  }
  function buildSeries(rows, includeCombined = true) {
    const series = [];
    if (includeCombined) series.push({ name: 'Combined', color: '#e8eeeb', index: -1, dashed: true });
    dataset.links.forEach((link, index) => {
      if (selectedLinks.has(index)) series.push({ name: link.name, color: link.color, index, dashed: false });
    });
    return series;
  }
  function renderLegend() {
    const legend = $('#chartLegend');
    legend.replaceChildren();
    const items = [{ name: 'Combined', color: '#e8eeeb', index: -1, dashed: true }, ...dataset.links.map((link, i) => ({ ...link, index: i }))];
    items.forEach((item) => {
      const button = document.createElement('button');
      button.className = `legend-item${item.index >= 0 && !selectedLinks.has(item.index) ? ' disabled' : ''}`;
      button.innerHTML = `<span class="legend-swatch${item.index === -1 ? ' combined' : ''}" style="--legend-color:${item.color}"></span><span>${escapeHtml(item.name)}</span>`;
      button.addEventListener('click', () => {
        if (item.index === -1) { chartMode = chartMode === 'combined' ? 'overlay' : 'combined'; }
        else if (selectedLinks.has(item.index)) selectedLinks.delete(item.index); else selectedLinks.add(item.index);
        renderDashboard();
      });
      legend.appendChild(button);
    });
  }
  function niceTop(value) {
    if (!(value > 0)) return 1;
    const power = Math.pow(10, Math.floor(Math.log10(value)));
    const n = value / power;
    const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
    return step * power;
  }
  function tickRate(value) {
    if (value === 0) return '0';
    const units = [[1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k']];
    const found = units.find(([scale]) => value >= scale);
    if (!found) return String(Math.round(value));
    return `${(value / found[0]).toFixed(value / found[0] >= 10 ? 0 : 1)}${found[1]}`;
  }
  function drawCanvas(canvas, series, rows, range, isMain = false) {
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(300, rect.width || canvas.parentElement?.clientWidth || 600);
    const height = Math.max(105, rect.height || 220);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const bounds = { left: isMain ? 55 : 41, right: width - 11, top: 10, bottom: height - (isMain ? 25 : 19) };
    const plotWidth = Math.max(1, bounds.right - bounds.left), plotHeight = Math.max(1, bounds.bottom - bounds.top);
    if (!rows.length) {
      ctx.fillStyle = '#737c86'; ctx.font = '10px Inter, sans-serif'; ctx.textAlign = 'center'; ctx.fillText('No samples in this time range', width / 2, height / 2);
      return { canvas, width, height, bounds, rows, series, range };
    }
    const step = Math.max(1, Math.ceil(rows.length / Math.max(500, Math.floor(plotWidth * 2))));
    const drawRows = rows.filter((_, index) => index % step === 0 || index === rows.length - 1);
    let maxValue = 0;
    for (const row of drawRows) for (const s of series) { const v = valueAt(row, s.index); if (Number.isFinite(v)) maxValue = Math.max(maxValue, v); }
    const ceiling = niceTop(maxValue * 1.08 || 1);
    const x = (t) => bounds.left + (range.end === range.start ? 0 : ((t - range.start) / (range.end - range.start)) * plotWidth);
    const y = (v) => bounds.bottom - (v / ceiling) * plotHeight;
    ctx.font = '8px "DM Mono", monospace'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const val = ceiling * i / 4, yy = y(val);
      ctx.strokeStyle = '#20242a'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(bounds.left, Math.round(yy) + .5); ctx.lineTo(bounds.right, Math.round(yy) + .5); ctx.stroke();
      if (isMain) { ctx.fillStyle = '#69727c'; ctx.fillText(tickRate(val), bounds.left - 8, yy); }
    }
    for (let i = 0; i <= 4; i++) {
      const xx = bounds.left + plotWidth * i / 4;
      ctx.strokeStyle = '#1a1e23'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(Math.round(xx) + .5, bounds.top); ctx.lineTo(Math.round(xx) + .5, bounds.bottom); ctx.stroke();
    }
    for (const s of series) {
      ctx.strokeStyle = s.color; ctx.lineWidth = s.index === -1 ? 1.8 : 1.35; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.setLineDash(s.dashed ? [4, 4] : []); ctx.beginPath();
      let active = false;
      for (const row of drawRows) {
        const v = valueAt(row, s.index);
        if (!Number.isFinite(v)) { active = false; continue; }
        const xx = x(row.t), yy = y(v);
        if (!active) { ctx.moveTo(xx, yy); active = true; } else ctx.lineTo(xx, yy);
      }
      ctx.stroke(); ctx.setLineDash([]);
    }
    return { canvas, width, height, bounds, rows: drawRows, allRows: rows, series, range, x, y };
  }
  function setChartTooltip(model, event) {
    if (!model || !model.allRows?.length) return;
    const rect = model.canvas.getBoundingClientRect();
    const targetX = event.clientX - rect.left;
    const plot = model.bounds;
    if (targetX < plot.left || targetX > plot.right) { $('#chartTooltip').classList.add('hidden'); return; }
    const targetTime = model.range.start + ((targetX - plot.left) / (plot.right - plot.left)) * (model.range.end - model.range.start);
    let nearest = model.allRows[0];
    let best = Infinity;
    for (const row of model.allRows) { const dist = Math.abs(row.t - targetTime); if (dist < best) { best = dist; nearest = row; } }
    const x = model.x(nearest.t);
    const ctx = model.canvas.getContext('2d'), dpr = Math.min(2, window.devicePixelRatio || 1);
    ctx.save(); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.strokeStyle = '#68727c'; ctx.setLineDash([3, 4]); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x, plot.top); ctx.lineTo(x, plot.bottom); ctx.stroke(); ctx.setLineDash([]);
    for (const s of model.series) {
      const value = valueAt(nearest, s.index);
      if (!Number.isFinite(value)) continue;
      ctx.fillStyle = s.color; ctx.beginPath(); ctx.arc(x, model.y(value), 3, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
    const rowsHtml = model.series.map((s) => {
      const value = valueAt(nearest, s.index);
      if (!Number.isFinite(value)) return '';
      return `<div class="tooltip-row"><span class="tooltip-key" style="--tooltip-color:${s.color}"><i></i>${escapeHtml(s.name)}</span><span class="tooltip-value">${escapeHtml(formatRate(value))}</span></div>`;
    }).join('');
    const tooltip = $('#chartTooltip');
    tooltip.innerHTML = `<div class="tooltip-time">${escapeHtml(preciseDate(nearest.t))}</div>${rowsHtml}`;
    tooltip.classList.remove('hidden');
    const left = Math.min(Math.max(8, x + 10), model.width - 165);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${Math.max(2, Math.min(model.height - 105, event.clientY - rect.top - 38))}px`;
  }
  function renderChart(range, rows) {
    const mainArea = $('#chartArea'), canvas = $('#mainChart'), split = $('#splitCharts');
    $$('.view-button').forEach((button) => button.classList.toggle('active', button.dataset.view === chartMode));
    $('#chartTooltip').classList.add('hidden');
    if (chartMode === 'split') {
      mainArea.classList.add('hidden'); $('#chartLegend').classList.add('hidden'); split.classList.remove('hidden'); split.replaceChildren();
      const seriesDefs = [{ name: 'Combined', color: '#e8eeeb', index: -1, dashed: true }, ...dataset.links.map((l, i) => ({ ...l, index: i }))].filter((s) => s.index === -1 || selectedLinks.has(s.index));
      seriesDefs.forEach((s) => {
        const card = document.createElement('div'); card.className = 'mini-chart';
        const title = document.createElement('div'); title.className = 'mini-chart-title';
        title.innerHTML = `<span class="legend-swatch" style="--legend-color:${s.color};background:${s.color}"></span>${escapeHtml(s.name)}`;
        const c = document.createElement('canvas'); c.setAttribute('aria-label', `${s.name} throughput chart`); c.setAttribute('role', 'img');
        card.append(title, c); split.appendChild(card);
        drawCanvas(c, [s], rows, range, false);
      });
    } else {
      mainArea.classList.remove('hidden'); $('#chartLegend').classList.remove('hidden'); split.classList.add('hidden');
      const series = chartMode === 'combined' ? [{ name: 'Combined', color: '#e8eeeb', index: -1, dashed: false }] : buildSeries(rows, true);
      chartModel = drawCanvas(canvas, series, rows, range, true);
      canvas.onpointermove = (event) => {
        if (!chartModel) return;
        chartModel = drawCanvas(canvas, chartModel.series, chartModel.allRows, chartModel.range, true);
        setChartTooltip(chartModel, event);
      };
      canvas.onpointerleave = () => {
        $('#chartTooltip').classList.add('hidden');
        if (chartModel) chartModel = drawCanvas(canvas, chartModel.series, chartModel.allRows, chartModel.range, true);
      };
    }
    $('#chartStartLabel').textContent = rows.length ? shortDate(rows[0].t) : '—';
    $('#chartEndLabel').textContent = rows.length ? shortDate(rows.at(-1).t) : '—';
    $('#chartSubtitle').textContent = chartMode === 'combined' ? 'All link rates summed into one combined throughput series' : chartMode === 'split' ? 'Combined throughput alongside an individual chart for every link' : 'Per-link rates shown alongside combined throughput';
  }
  function renderLinkCards(range) {
    const container = $('#linkCards'); container.replaceChildren();
    const totalBits = integrate(-1, range.start, range.end);
    dataset.links.forEach((link, index) => {
      const bits = integrate(index, range.start, range.end);
      const rows = rowsInRange(range.start, range.end);
      const rates = rows.map((r) => r.values[index]).filter(Number.isFinite);
      const coveredSeconds = Math.max(0, (Math.min(range.end, dataset.maxTime) - Math.max(range.start, dataset.minTime)) / 1000);
      const average = coveredSeconds > 0 ? bits / coveredSeconds : (rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : 0);
      const peak = rates.reduce((highest, rate) => Math.max(highest, rate), 0);
      const p95 = percentile(rates, .95);
      const share = totalBits > 0 ? Math.max(0, Math.min(100, bits / totalBits * 100)) : 0;
      const card = document.createElement('article'); card.className = 'link-card';
      card.innerHTML = `<div class="link-card-head"><span class="link-card-color" style="--link-color:${link.color}"></span><span>${escapeHtml(link.name)}</span><span class="link-card-tag">LINK ${String(index + 1).padStart(2, '0')}</span></div><div class="link-card-usage">${escapeHtml(formatUsage(bits))}</div><div class="link-stat-grid"><div><span>AVERAGE</span><strong>${escapeHtml(formatRate(average))}</strong></div><div><span>PEAK</span><strong>${escapeHtml(formatRate(peak))}</strong></div><div><span>P95</span><strong>${escapeHtml(formatRate(p95))}</strong></div></div><div class="link-share-row"><span>${share.toFixed(1)}% of combined</span><span>estimated</span></div><div class="share-bar"><span style="width:${share}%;background:${link.color}"></span></div>`;
      container.appendChild(card);
    });
  }
  function compareDelta(a, b) {
    if (!b) return { text: 'No baseline', cls: 'neutral' };
    const pct = ((a - b) / Math.abs(b)) * 100;
    if (!Number.isFinite(pct)) return { text: '—', cls: 'neutral' };
    const sign = pct > 0 ? '+' : '';
    return { text: `${sign}${pct.toFixed(Math.abs(pct) >= 100 ? 0 : 1)}%`, cls: pct > .05 ? 'positive' : pct < -.05 ? 'negative' : 'neutral' };
  }
  function getCompareRange(range) {
    if (compareMode === 'custom' && customCompare) return customCompare;
    const duration = Math.max(1, range.end - range.start);
    if (compareMode === 'previous-day') return { start: range.start - 86400000, end: range.end - 86400000 };
    return { start: range.start - duration, end: range.start };
  }
  function renderComparison(range) {
    const bRange = getCompareRange(range);
    const a = periodMetrics(range.start, range.end), b = periodMetrics(bRange.start, bRange.end);
    $('#periodALabel').textContent = timeCoverageLabel(range.start, range.end);
    $('#periodBLabel').textContent = timeCoverageLabel(bRange.start, bRange.end);
    $('#periodBTitle').textContent = compareMode === 'previous-day' ? 'Same time previous day' : compareMode === 'custom' ? 'Custom period' : 'Previous period';
    const metrics = [
      { label: 'Data consumed', av: a.usageBits, bv: b.usageBits, fmt: formatUsage },
      { label: 'Average throughput', av: a.avgBps, bv: b.avgBps, fmt: formatRate },
      { label: 'Peak throughput', av: a.peakBps, bv: b.peakBps, fmt: formatRate },
      { label: '95th percentile', av: a.p95Bps, bv: b.p95Bps, fmt: formatRate }
    ];
    const hasA = a.rows.length > 0, hasB = b.rows.length > 0;
    $('#comparisonGrid').innerHTML = metrics.map((item) => {
      const delta = hasA && hasB ? compareDelta(item.av, item.bv) : { text: 'No data in period', cls: 'neutral' };
      return `<div class="comparison-cell"><div class="comparison-label">${item.label}</div><div class="comparison-values"><strong>${escapeHtml(hasA ? item.fmt(item.av) : 'No data')}</strong><span class="comparison-arrow">←</span><strong>${escapeHtml(hasB ? item.fmt(item.bv) : 'No data')}</strong></div><div class="comparison-delta ${delta.cls}"><span>${delta.cls === 'positive' ? '↗' : delta.cls === 'negative' ? '↘' : '·'}</span>${escapeHtml(delta.text)} <span style="color:#646c75">vs prior</span></div></div>`;
    }).join('');
  }
  function getTableRows(range) {
    const q = $('#tableSearch').value.trim().toLowerCase();
    return rowsInRange(range.start, range.end).filter((row) => !q || row.timestamp.toLowerCase().includes(q) || row.raw.some((v) => v.toLowerCase().includes(q)));
  }
  function renderTable(range) {
    const rows = getTableRows(range);
    visibleRows = rows;
    const head = $('#tableHead'), body = $('#tableBody');
    head.innerHTML = `<tr><th>Timestamp</th>${dataset.links.map((l) => `<th class="table-link-head" style="--table-color:${l.color}">${escapeHtml(l.name)} · RATE</th>`).join('')}<th>Combined</th></tr>`;
    const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    tablePage = Math.max(0, Math.min(tablePage, pageCount - 1));
    const pageRows = rows.slice().reverse().slice(tablePage * PAGE_SIZE, (tablePage + 1) * PAGE_SIZE);
    body.innerHTML = pageRows.map((row) => `<tr><td>${escapeHtml(preciseDate(row.t))}</td>${dataset.links.map((link, i) => `<td>${escapeHtml(row.raw[i] || '—')}</td>`).join('')}<td>${escapeHtml(formatRate(row.combined || 0))}</td></tr>`).join('');
    $('#emptyTable').classList.toggle('hidden', rows.length > 0);
    $('#tableCount').textContent = `${rows.length.toLocaleString()} filtered samples`;
    $('#tableSummary').textContent = `${rows.length.toLocaleString()} timestamp-level readings · newest first`;
    $('#pageLabel').textContent = `${tablePage + 1} / ${pageCount}`;
    $('#prevPage').disabled = tablePage <= 0;
    $('#nextPage').disabled = tablePage >= pageCount - 1;
  }
  function renderDashboard() {
    if (!dataset) return;
    updateDatasetHeader();
    const range = getRange();
    const rows = rowsInRange(range.start, range.end);
    renderMetrics(range, rows);
    renderLegend();
    renderChart(range, rows);
    renderLinkCards(range);
    renderComparison(range);
    renderTable(range);
  }
  function updateRangeInputs() {
    const range = getRange();
    $('#rangeStart').value = localInputDate(range.start);
    $('#rangeEnd').value = localInputDate(range.end);
  }
  function exportCsv(searchFiltered = false) {
    if (!dataset) return;
    const range = getRange();
    const rows = searchFiltered ? getTableRows(range) : rowsInRange(range.start, range.end);
    const header = ['Timestamp', ...dataset.links.flatMap((link) => [`${link.name} (original)`, `${link.name} (bits/s)`]), 'Combined (bits/s)'];
    const body = rows.map((row) => [row.timestamp, ...dataset.links.flatMap((_, i) => [row.raw[i], Number.isFinite(row.values[i]) ? row.values[i].toFixed(2) : '']), Number.isFinite(row.combined) ? row.combined.toFixed(2) : '']);
    const content = '\uFEFF' + [header, ...body].map((r) => r.map(csvEscape).join(',')).join('\r\n');
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url; anchor.download = `linkpulse-${new Date(range.start).toISOString().slice(0, 16).replace(/[:T]/g, '-')}-to-${new Date(range.end).toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
    document.body.appendChild(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Exported ${rows.length.toLocaleString()} ${searchFiltered ? 'search-matched' : 'range'} samples.`);
  }
  function handleCsvImport(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => showToast('Could not read that file. Please try another CSV.');
    reader.onload = () => {
      try {
        dataset = buildDataset(String(reader.result || ''), file.name);
        selectedLinks = new Set(dataset.links.map((_, i) => i));
        rangePreset = '3h'; customRange = null; tablePage = 0; $('#tableSearch').value = '';
        saveWorkspace(dataset);
        renderDashboard(); updateRangeInputs();
        const notes = [];
        if (dataset.invalidTimes) notes.push(`${dataset.invalidTimes} rows skipped (unreadable timestamps)`);
        if (dataset.invalidRates) notes.push(`${dataset.invalidRates} cells could not be parsed`);
        if (dataset.bareRates) notes.push(`${dataset.bareRates} values without units interpreted as b/s`);
        showToast(`Loaded ${dataset.rows.length.toLocaleString()} samples across ${dataset.links.length} links${notes.length ? ` · ${notes.join(' · ')}` : ''}.`);
      } catch (error) { showToast(error.message || 'Could not parse this CSV.'); }
    };
    reader.readAsText(file);
  }
  function setPreset(value) {
    rangePreset = value;
    if (value === 'custom') {
      $('#rangeCustom').classList.remove('hidden');
      updateRangeInputs();
    } else {
      $('#rangeCustom').classList.add('hidden');
      customRange = null;
    }
    $$('.range-pill').forEach((button) => button.classList.toggle('active', button.dataset.range === value));
    tablePage = 0;
    renderDashboard();
  }
  function onResize() {
    if (!dataset) return;
    const range = getRange();
    renderChart(range, rowsInRange(range.start, range.end));
  }
  function setupEvents() {
    $('#fileInput').addEventListener('change', (event) => { handleCsvImport(event.target.files?.[0]); event.target.value = ''; });
    const triggerImport = () => $('#fileInput').click();
    $('#importButton').addEventListener('click', triggerImport);
    $('#sidebarImport').addEventListener('click', triggerImport);
    $('#exportButton').addEventListener('click', () => exportCsv(false));
    $('#exportTableButton').addEventListener('click', () => exportCsv(true));
    $$('.range-pill').forEach((button) => button.addEventListener('click', () => setPreset(button.dataset.range)));
    $('#applyRange').addEventListener('click', () => {
      const start = parseInputDate($('#rangeStart')), end = parseInputDate($('#rangeEnd'));
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) { showToast('Choose a valid start and end time.'); return; }
      customRange = { start, end }; rangePreset = 'custom'; tablePage = 0; renderDashboard();
    });
    $('#compareMode').addEventListener('change', (event) => {
      compareMode = event.target.value;
      $('#compareCustom').classList.toggle('hidden', compareMode !== 'custom');
      const r = getRange();
      if (compareMode === 'custom') {
        const duration = Math.max(1, r.end - r.start);
        $('#compareStart').value = localInputDate(Math.max(dataset.minTime, r.start - duration));
        $('#compareEnd').value = localInputDate(Math.max(dataset.minTime, r.start));
        customCompare = { start: parseInputDate($('#compareStart')), end: parseInputDate($('#compareEnd')) };
      }
      renderComparison(r);
    });
    $('#applyCompare').addEventListener('click', () => {
      const start = parseInputDate($('#compareStart')), end = parseInputDate($('#compareEnd'));
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) { showToast('Choose a valid comparison start and end.'); return; }
      customCompare = { start, end }; renderComparison(getRange());
    });
    $('#tableSearch').addEventListener('input', () => { tablePage = 0; renderTable(getRange()); });
    $('#prevPage').addEventListener('click', () => { tablePage--; renderTable(getRange()); });
    $('#nextPage').addEventListener('click', () => { tablePage++; renderTable(getRange()); });
    $$('.view-button').forEach((button) => button.addEventListener('click', () => { chartMode = button.dataset.view; renderDashboard(); }));
    $$('.nav-item').forEach((button) => button.addEventListener('click', () => {
      document.getElementById(button.dataset.scroll)?.scrollIntoView({ behavior: 'smooth' });
      $$('.nav-item').forEach((item) => item.classList.toggle('active', item === button));
    }));
    const showHelp = () => $('#helpModal').classList.remove('hidden');
    const hideHelp = () => $('#helpModal').classList.add('hidden');
    $('#helpButton').addEventListener('click', showHelp); $('#closeHelp').addEventListener('click', hideHelp); $('#closeHelpFooter').addEventListener('click', hideHelp);
    $('#helpModal').addEventListener('click', (event) => { if (event.target === $('#helpModal')) hideHelp(); });
    window.addEventListener('resize', () => { clearTimeout(window.__lpResize); window.__lpResize = setTimeout(onResize, 100); });
  }
  async function initialize() {
    db = await openDatabase();
    const saved = await loadWorkspace();
    if (saved && Array.isArray(saved.rows) && saved.rows.length && Array.isArray(saved.links)) dataset = saved;
    else if (window.DEMO_CSV) {
      try { dataset = buildDataset(window.DEMO_CSV, 'Downloadperlink_Kopa,MTNandStarlink-data-as-joinbyfield-2026-12-0311_32_47.csv'); saveWorkspace(dataset); }
      catch (error) { showToast(error.message || 'The example CSV could not be parsed.'); }
    }
    if (!dataset) {
      dataset = { sourceName: 'No CSV loaded', rows: [], links: [], minTime: 0, maxTime: 0 };
      showToast('Import a CSV to begin analyzing your links.');
    }
    selectedLinks = new Set(dataset.links.map((_, i) => i));
    setupEvents();
    if (dataset.rows.length) { updateRangeInputs(); renderDashboard(); }
  }

  initialize();
})();
