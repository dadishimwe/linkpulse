'use strict';

(() => {
  const C = window.LinkPulseCore;
  if (!C) throw new Error('LinkPulse core did not load.');
  const PRESETS = { '3m': 180000, '15m': 900000, '1h': 3600000, '3h': 10800000, '24h': 86400000 };
  const PAGE_SIZE = 60;
  const DB_NAME = 'linkpulse-local';
  const STORE_NAME = 'workspace';
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => Array.from(document.querySelectorAll(selector));
  const state = {
    download: null, upload: null, currentName: 'Current workspace', library: [],
    direction: 'download', chartView: 'overlay', rangePreset: '3h', customRange: null,
    compareMode: 'previous', customCompare: null, thresholdMbps: 50, thresholdTarget: 'both',
    capacities: {}, theme: 'dark', compact: false, selectedLinks: new Set(), tablePage: 0
  };
  let db = null, toastTimer = null, saveTimer = null, chartModel = null;

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }
  function csvEscape(value) {
    const text = String(value ?? '');
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }
  function formatRate(bps, decimals = 1) {
    if (!Number.isFinite(bps) || bps <= 0) return '0 b/s';
    const units = [['Tb/s', 1e12], ['Gb/s', 1e9], ['Mb/s', 1e6], ['kb/s', 1e3], ['b/s', 1]];
    const [unit, scale] = units.find(([, value]) => bps >= value) || units.at(-1);
    const value = bps / scale;
    const digits = value >= 100 ? 0 : value >= 10 ? Math.min(decimals, 1) : decimals;
    return `${value.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: 0 })} ${unit}`;
  }
  function formatUsage(bits) {
    const bytes = Math.max(0, Number(bits) || 0) / 8;
    const units = [['TB', 1e12], ['GB', 1e9], ['MB', 1e6], ['KB', 1e3], ['B', 1]];
    const [unit, scale] = units.find(([, value]) => bytes >= value) || units.at(-1);
    const value = bytes / scale;
    return `${value.toLocaleString(undefined, { maximumFractionDigits: value < 10 ? 2 : value < 100 ? 1 : 0 })} ${unit}`;
  }
  function localInputDate(timestamp) {
    if (!Number.isFinite(timestamp)) return '';
    const d = new Date(timestamp), p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  function parseInputDate(input) { return input?.value ? new Date(input.value).getTime() : NaN; }
  function prettyDate(timestamp, withSeconds = false) {
    if (!Number.isFinite(timestamp)) return '—';
    return new Date(timestamp).toLocaleString(undefined, withSeconds
      ? { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }
      : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function shortDuration(milliseconds) {
    const seconds = Math.max(0, Math.round(milliseconds / 1000));
    if (seconds < 60) return `${seconds}s`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
    return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
  }
  function displayInterval(milliseconds) {
    if (!milliseconds) return 'unknown interval';
    const seconds = milliseconds / 1000;
    return seconds >= 60 ? `~${(seconds / 60).toFixed(seconds >= 600 ? 0 : 1)} min intervals` : `~${Math.round(seconds)} sec intervals`;
  }
  function showToast(message) {
    const element = $('#toast');
    element.textContent = message;
    element.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => element.classList.remove('show'), 3200);
  }
  function workspaceLinks() { return C.linkMatches(state.download, state.upload); }
  function linkIdentity(link) { return link?.id || link?.key; }
  function migrateCapacities(links) {
    const next = {};
    const keyOwners = new Map();
    links.forEach((link) => {
      const list = keyOwners.get(link.key) || [];
      list.push(link);
      keyOwners.set(link.key, list);
    });
    links.forEach((link) => {
      const id = linkIdentity(link);
      if (Number.isFinite(Number(state.capacities[id])) && Number(state.capacities[id]) > 0) {
        next[id] = Number(state.capacities[id]);
        return;
      }
      const legacy = Number(state.capacities[link.key]);
      if (Number.isFinite(legacy) && legacy > 0 && (keyOwners.get(link.key) || []).length === 1) next[id] = legacy;
    });
    state.capacities = next;
  }
  function syncSelectedLinks(links) {
    const validIds = new Set(links.map(linkIdentity));
    state.selectedLinks = new Set([...state.selectedLinks].filter((id) => validIds.has(id)));
    if (!state.selectedLinks.size && links.length) links.forEach((link) => state.selectedLinks.add(linkIdentity(link)));
  }
  function toggleLinkVisibility(link) {
    const id = linkIdentity(link);
    if (!id) return;
    if (state.selectedLinks.has(id) && state.selectedLinks.size === 1) {
      showToast('Keep at least one link visible.');
      return false;
    }
    if (state.selectedLinks.has(id)) state.selectedLinks.delete(id);
    else state.selectedLinks.add(id);
    return true;
  }
  function hasData() { return Boolean(state.download || state.upload); }
  function activeBounds() {
    const datasets = [state.download, state.upload].filter((item) => item?.rows?.length);
    if (!datasets.length) return { start: 0, end: 0 };
    return { start: Math.min(...datasets.map((item) => item.minTime)), end: Math.max(...datasets.map((item) => item.maxTime)) };
  }
  function getRange() {
    const bounds = activeBounds();
    if (!hasData()) return { start: 0, end: 0 };
    if (state.rangePreset === 'all') return bounds;
    if (state.rangePreset === 'custom' && state.customRange) return state.customRange;
    const duration = PRESETS[state.rangePreset] || PRESETS['3h'];
    return { start: Math.max(bounds.start, bounds.end - duration), end: bounds.end };
  }
  function activeRangeLabel(range) {
    if (state.rangePreset === 'all') return 'Entire available period';
    if (state.rangePreset === 'custom') return 'Custom range';
    const labels = { '3m': 'Last 3 minutes', '15m': 'Last 15 minutes', '1h': 'Last hour', '3h': 'Last 3 hours', '24h': 'Last 24 hours' };
    return `${labels[state.rangePreset] || 'Selected range'} · latest sample anchored`;
  }
  function safeDataset(dataset) { return dataset && Array.isArray(dataset.rows) && Array.isArray(dataset.links) ? dataset : null; }
  function normalizeSaved(saved) {
    if (!saved || typeof saved !== 'object') return null;
    if (saved.download || saved.upload || Array.isArray(saved.library)) {
      return {
        download: safeDataset(saved.download), upload: safeDataset(saved.upload), library: Array.isArray(saved.library) ? saved.library : [],
        currentName: saved.currentName || 'Current workspace', prefs: saved.prefs || saved
      };
    }
    if (Array.isArray(saved.rows) && Array.isArray(saved.links)) {
      return { download: safeDataset(saved), upload: null, library: [], currentName: 'Recovered workspace', prefs: {} };
    }
    return null;
  }
  function openDatabase() {
    if (!('indexedDB' in window)) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        const request = indexedDB.open(DB_NAME, 2);
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME, { keyPath: 'id' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
  }
  function readLocalFallback() {
    try {
      const value = localStorage.getItem('linkpulse-workspace') || localStorage.getItem('linkpulse-dataset');
      return value ? normalizeSaved(JSON.parse(value)) : null;
    } catch (_) { return null; }
  }
  function loadWorkspace() {
    return new Promise((resolve) => {
      if (db) {
        try {
          const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get('active');
          request.onsuccess = () => resolve(normalizeSaved(request.result) || readLocalFallback());
          request.onerror = () => resolve(readLocalFallback());
          return;
        } catch (_) { /* Use local fallback. */ }
      }
      resolve(readLocalFallback());
    });
  }
  function currentSnapshot() {
    return {
      id: 'active', download: state.download, upload: state.upload, currentName: state.currentName,
      library: state.library, prefs: {
        direction: state.direction, chartView: state.chartView, rangePreset: state.rangePreset, customRange: state.customRange,
        compareMode: state.compareMode, customCompare: state.customCompare, thresholdMbps: state.thresholdMbps,
        thresholdTarget: state.thresholdTarget, capacities: state.capacities, theme: state.theme, compact: state.compact,
        selectedLinks: [...state.selectedLinks]
      }, updatedAt: new Date().toISOString()
    };
  }
  function persistNow() {
    const value = currentSnapshot();
    let localSaved = false;
    try { localStorage.setItem('linkpulse-workspace', JSON.stringify(value)); localSaved = true; } catch (_) { /* IndexedDB may still have room. */ }
    if (db) {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(value);
        tx.onerror = () => { if (!localSaved) showToast('Browser storage is full; this workspace may not persist.'); };
      } catch (_) { if (!localSaved) showToast('Browser storage is unavailable; this workspace may not persist.'); }
    }
  }
  function queueSave() { clearTimeout(saveTimer); saveTimer = setTimeout(persistNow, 180); }
  function restore(snapshot) {
    state.download = safeDataset(snapshot?.download);
    state.upload = safeDataset(snapshot?.upload);
    state.library = Array.isArray(snapshot?.library) ? snapshot.library : [];
    state.currentName = snapshot?.currentName || 'Current workspace';
    const prefs = snapshot?.prefs || {};
    if (['download', 'upload', 'combined', 'compare'].includes(prefs.direction)) state.direction = prefs.direction;
    if (['overlay', 'combined', 'split'].includes(prefs.chartView)) state.chartView = prefs.chartView;
    if (['3m', '15m', '1h', '3h', '24h', 'all', 'custom'].includes(prefs.rangePreset)) state.rangePreset = prefs.rangePreset;
    if (prefs.customRange?.start < prefs.customRange?.end) state.customRange = prefs.customRange;
    if (['previous', 'previous-day', 'custom'].includes(prefs.compareMode)) state.compareMode = prefs.compareMode;
    if (prefs.customCompare?.start < prefs.customCompare?.end) state.customCompare = prefs.customCompare;
    if (Number.isFinite(Number(prefs.thresholdMbps)) && Number(prefs.thresholdMbps) >= 0) state.thresholdMbps = Number(prefs.thresholdMbps);
    if (prefs.thresholdTarget === 'combined') state.thresholdTarget = 'both';
    else if (['download', 'upload', 'both'].includes(prefs.thresholdTarget)) state.thresholdTarget = prefs.thresholdTarget;
    if (prefs.capacities && typeof prefs.capacities === 'object') state.capacities = prefs.capacities;
    if (prefs.theme === 'light' || prefs.theme === 'dark') state.theme = prefs.theme;
    state.compact = Boolean(prefs.compact);
    state.selectedLinks = new Set(Array.isArray(prefs.selectedLinks) ? prefs.selectedLinks : []);
  }
  function syncPreferences() {
    document.documentElement.dataset.theme = state.theme;
    document.body.classList.toggle('compact', state.compact);
    $('#themeToggle').textContent = state.theme === 'dark' ? 'Light mode' : 'Dark mode';
    $('#compactToggle').setAttribute('aria-pressed', String(state.compact));
    $('#compactToggle').textContent = state.compact ? 'Comfortable' : 'Compact';
    $('#currentWorkspaceName').textContent = state.currentName;
  }

  function datasetMeta(dataset) {
    if (!dataset) return 'No file loaded';
    const coverage = `${prettyDate(dataset.minTime)} – ${prettyDate(dataset.maxTime)}`;
    return `${dataset.rows.length.toLocaleString()} samples · ${dataset.links.length} links · ${displayInterval(dataset.medianInterval)} · ${coverage}`;
  }
  function updateDatasetHeader(links) {
    $('#downloadFilename').textContent = state.download?.sourceName || 'No Download CSV selected';
    $('#downloadMeta').textContent = datasetMeta(state.download);
    $('#downloadSlotStatus').textContent = state.download ? 'LOADED' : 'EMPTY';
    $('#uploadFilename').textContent = state.upload?.sourceName || 'No Upload CSV selected';
    $('#uploadMeta').textContent = datasetMeta(state.upload);
    $('#uploadSlotStatus').textContent = state.upload ? 'LOADED' : 'OPTIONAL';
    const matched = links.filter((link) => link.matched).length;
    $('#matchStatus').textContent = state.download && state.upload
      ? `${matched}/${links.length} link names aligned · ${links.length - matched} unmatched remain visible`
      : state.download || state.upload ? 'Import the other direction to match link names' : 'Import either direction to begin';
    $('#datasetTopName').textContent = state.currentName.slice(0, 24);
    $('#workspaceLibraryName').value = state.currentName === 'Current workspace' ? '' : state.currentName;
    $('#workspaceSelect').innerHTML = '<option value="">Saved workspaces…</option>' + state.library.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join('');
    $('#workspaceSelect').disabled = state.library.length === 0;
    $('#loadWorkspaceButton').disabled = state.library.length === 0;
    $('#deleteWorkspaceButton').disabled = state.library.length === 0;
    $('#downloadClear').disabled = !state.download;
    $('#uploadClear').disabled = !state.upload;
    $('#linkCountSide').textContent = String(links.length);
    $('#activeCoverage').textContent = state.download || state.upload ? `${prettyDate(activeBounds().start)} — ${prettyDate(activeBounds().end)}` : 'No coverage yet';
    const unmatchedCount = links.filter((link) => !link.matched).length;
    $('#matchPill').textContent = state.download && state.upload ? `${matched} matched · ${unmatchedCount} unmatched` : 'Pair directions';
    $('#emptyStateBanner').classList.toggle('hidden', Boolean(state.download && state.upload));
    if (!hasData()) {
      $('#emptyStateTitle').textContent = 'Start with a Download or Upload CSV';
      $('#emptyStateText').textContent = 'Choose either file to begin. LinkPulse reads and stores your data only in this browser.';
    } else if (!state.download || !state.upload) {
      const missing = state.download ? 'Upload' : 'Download';
      const article = /^[aeiou]/i.test(missing) ? 'an' : 'a';
      $('#emptyStateTitle').textContent = `Add ${article} ${missing} CSV to unlock paired views`;
      $('#emptyStateText').textContent = 'The available direction remains fully analyzable. Combined and same-period comparison views will appear when both directions are loaded.';
    }
    $('#missingDirectionNote').classList.toggle('hidden', Boolean(state.download && state.upload));
    $('#missingDirectionNote').textContent = !hasData() ? 'Choose a CSV above to populate charts and metrics.' : `Import the ${state.download ? 'Upload' : 'Download'} CSV when available; one-direction metrics remain active.`;
    renderSidebarLinks(links);
  }
  function renderSidebarLinks(links) {
    const parent = $('#sidebarLinks');
    parent.replaceChildren();
    syncSelectedLinks(links);
    migrateCapacities(links);
    links.forEach((link) => {
      const id = linkIdentity(link);
      const active = state.selectedLinks.has(id);
      const button = document.createElement('button');
      button.className = `sidebar-link${active ? '' : ' is-off'}`;
      button.title = `${link.name}${link.matched ? '' : ' · only in one direction'}`;
      button.innerHTML = `<span class="link-color" style="--link-color:${link.color}"></span><span>${escapeHtml(link.name)}</span><span class="link-state">${active ? 'ON' : 'OFF'}</span>`;
      button.addEventListener('click', () => {
        if (!toggleLinkVisibility(link)) return;
        state.tablePage = 0; persistNow(); renderDashboard();
      });
      parent.appendChild(button);
    });
  }

  function rangeSourceRows(direction) {
    const dataset = direction === 'download' ? state.download : state.upload;
    const links = workspaceLinks();
    if (!dataset) return [];
    return dataset.rows.map((source) => {
      const downLinks = links.map((link) => direction === 'download' && link.downloadIndex >= 0 ? source.values[link.downloadIndex] : null);
      const upLinks = links.map((link) => direction === 'upload' && link.uploadIndex >= 0 ? source.values[link.uploadIndex] : null);
      const combinedLinks = downLinks.map((value, index) => Number.isFinite(value) && Number.isFinite(upLinks[index]) ? value + upLinks[index] : Number.isFinite(value) ? value : upLinks[index]);
      return {
        t: source.t, timestamp: source.timestamp, downLinks, upLinks, combinedLinks,
        downTotal: direction === 'download' ? source.combined : null, upTotal: direction === 'upload' ? source.combined : null,
        combinedTotal: source.combined, downRaw: direction === 'download' ? source.raw : null,
        upRaw: direction === 'upload' ? source.raw : null, downExact: direction === 'download', upExact: direction === 'upload'
      };
    });
  }
  function commonRows() { return C.makeTimeline(state.download, state.upload, workspaceLinks()); }
  function rowsForDirection(direction) {
    if (direction === 'download') return rangeSourceRows('download');
    if (direction === 'upload') return rangeSourceRows('upload');
    return commonRows();
  }
  function rowsInRange(rows, range) { return rows.filter((row) => row.t >= range.start && row.t <= range.end); }
  function rowsForThreshold(target) {
    if (target === 'upload') return rangeSourceRows('upload');
    return rangeSourceRows('download');
  }
  function statsForDirection(direction, range) {
    if (direction === 'download') return C.statsForDataset(state.download, -1, range.start, range.end);
    if (direction === 'upload') return C.statsForDataset(state.upload, -1, range.start, range.end);
    return C.statsCombined(state.download, state.upload, workspaceLinks(), range.start, range.end);
  }
  function statsForView(range) {
    return state.direction === 'compare' ? statsForDirection('combined', range) : statsForDirection(state.direction, range);
  }
  function seriesForView() {
    const allLinks = workspaceLinks();
    const links = allLinks.filter((link) => state.selectedLinks.has(linkIdentity(link)));
    const total = (name, field, color, dashed = false) => ({ name, field, color, dashed, linkId: null, get: (row) => row[field] });
    const linkSeries = (link, index, property, labelPrefix = '') => ({
      name: labelPrefix ? `${labelPrefix} ${link.name}` : link.name,
      color: link.color,
      dashed: false,
      linkId: linkIdentity(link),
      get: (row) => row[property]?.[index]
    });
    if (state.direction === 'download') return [total('Download total', 'downTotal', '#f1f4f2', true), ...links.map((link) => linkSeries(link, allLinks.findIndex((item) => linkIdentity(item) === linkIdentity(link)), 'downLinks'))];
    if (state.direction === 'upload') return [total('Upload total', 'upTotal', '#f1f4f2', true), ...links.map((link) => linkSeries(link, allLinks.findIndex((item) => linkIdentity(item) === linkIdentity(link)), 'upLinks'))];
    if (state.direction === 'combined') return [total('Combined total', 'combinedTotal', '#f1f4f2', true), ...links.map((link) => linkSeries(link, allLinks.findIndex((item) => linkIdentity(item) === linkIdentity(link)), 'combinedLinks'))];
    return [total('Download total', 'downTotal', '#61b9ff'), total('Upload total', 'upTotal', '#ffa871')];
  }
  function seriesForSingle(series) { return [{ ...series, dashed: false }]; }
  function chartThresholdVisible() {
    if (state.thresholdTarget === 'both') return state.direction === 'download' || state.direction === 'upload' || state.direction === 'compare';
    return state.direction === state.thresholdTarget || (state.direction === 'compare' && (state.thresholdTarget === 'download' || state.thresholdTarget === 'upload'));
  }
  function thresholdLabel(target = state.thresholdTarget) {
    if (target === 'both') return `↓${state.thresholdMbps} + ↑${state.thresholdMbps} Mbps`;
    if (target === 'download') return `${state.thresholdMbps} Mbps download`;
    if (target === 'upload') return `${state.thresholdMbps} Mbps upload`;
    return `${state.thresholdMbps} Mbps`;
  }
  function thresholdChartNote() {
    if (state.direction === 'combined') {
      return `Threshold is per direction (${thresholdLabel()}), not download+upload summed. Switch to Download, Upload, or Compare to see the dashed capacity line.`;
    }
    if (chartThresholdVisible()) {
      if (state.thresholdTarget === 'both' && state.direction === 'compare') {
        return `Dashed line: ${state.thresholdMbps} Mbps capacity on Download total and Upload total separately (not their sum).`;
      }
      if (state.thresholdTarget === 'both') {
        return `Dashed line: ${state.thresholdMbps} Mbps ${state.direction} capacity (same limit also applies to the other direction).`;
      }
      return `Dashed line: ${thresholdLabel()}`;
    }
    return `Threshold target is ${thresholdLabel()}; switch to that direction or Compare to see its line.`;
  }
  function drawCanvas(canvas, series, rows, range, main = false, threshold = null) {
    const rect = canvas.getBoundingClientRect();
    const width = Math.max(320, rect.width || canvas.parentElement?.clientWidth || 700);
    const height = Math.max(120, rect.height || 240);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, width, height);
    const css = getComputedStyle(document.documentElement);
    const grid = css.getPropertyValue('--chart-grid').trim() || '#252a31';
    const muted = css.getPropertyValue('--muted').trim() || '#8b929c';
    const bounds = { left: main ? 58 : 44, right: width - 12, top: 12, bottom: height - (main ? 28 : 20) };
    const plotWidth = Math.max(1, bounds.right - bounds.left), plotHeight = Math.max(1, bounds.bottom - bounds.top);
    if (!rows.length) {
      ctx.fillStyle = muted; ctx.font = '12px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('Import a CSV to see sampled throughput', width / 2, height / 2);
      return { canvas, width, height, bounds, rows, allRows: rows, series, range, x: () => 0, y: () => 0 };
    }
    const step = Math.max(1, Math.ceil(rows.length / Math.max(600, Math.floor(plotWidth * 2))));
    const drawRows = rows.filter((_, index) => index % step === 0 || index === rows.length - 1);
    let maxValue = threshold || 0;
    for (const row of drawRows) for (const item of series) { const value = item.get(row); if (Number.isFinite(value)) maxValue = Math.max(maxValue, value); }
    const ceiling = niceTop(maxValue * 1.08 || 1);
    const x = (time) => bounds.left + (range.end === range.start ? 0 : (time - range.start) / (range.end - range.start) * plotWidth);
    const y = (value) => bounds.bottom - (value / ceiling) * plotHeight;
    ctx.font = '9px ui-monospace, SFMono-Regular, Menlo, monospace'; ctx.textBaseline = 'middle';
    for (let i = 0; i <= 4; i++) {
      const value = ceiling * i / 4, yy = y(value);
      ctx.strokeStyle = grid; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(bounds.left, Math.round(yy) + .5); ctx.lineTo(bounds.right, Math.round(yy) + .5); ctx.stroke();
      if (main) { ctx.fillStyle = muted; ctx.textAlign = 'right'; ctx.fillText(tickRate(value), bounds.left - 8, yy); }
    }
    for (let i = 0; i <= 4; i++) {
      const xx = bounds.left + plotWidth * i / 4;
      ctx.strokeStyle = grid; ctx.beginPath(); ctx.moveTo(Math.round(xx) + .5, bounds.top); ctx.lineTo(Math.round(xx) + .5, bounds.bottom); ctx.stroke();
    }
    for (const item of series) {
      ctx.strokeStyle = item.color; ctx.lineWidth = item.dashed ? 1.8 : 1.4; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.setLineDash(item.dashed ? [5, 4] : []); ctx.beginPath();
      let active = false;
      for (const row of drawRows) {
        const value = item.get(row);
        if (!Number.isFinite(value)) { active = false; continue; }
        if (!active) { ctx.moveTo(x(row.t), y(value)); active = true; } else ctx.lineTo(x(row.t), y(value));
      }
      ctx.stroke(); ctx.setLineDash([]);
    }
    if (Number.isFinite(threshold) && threshold >= 0 && threshold <= ceiling) {
      const yy = y(threshold);
      ctx.strokeStyle = '#ffbc70'; ctx.lineWidth = 1.2; ctx.setLineDash([6, 5]); ctx.beginPath(); ctx.moveTo(bounds.left, yy); ctx.lineTo(bounds.right, yy); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = '#ffbc70'; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom'; ctx.fillText(`Threshold ${formatRate(threshold)}`, bounds.right, yy - 3);
    }
    return { canvas, width, height, bounds, rows: drawRows, allRows: rows, series, range, x, y };
  }
  function niceTop(value) {
    if (!(value > 0)) return 1;
    const power = Math.pow(10, Math.floor(Math.log10(value))), normalized = value / power;
    const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10;
    return step * power;
  }
  function tickRate(value) {
    if (value === 0) return '0';
    const units = [[1e12, 'T'], [1e9, 'G'], [1e6, 'M'], [1e3, 'k']];
    const found = units.find(([scale]) => value >= scale);
    return found ? `${(value / found[0]).toFixed(value / found[0] >= 10 ? 0 : 1)}${found[1]}` : String(Math.round(value));
  }
  function renderLegend(series) {
    const legend = $('#chartLegend'); legend.replaceChildren();
    const totals = state.direction === 'compare' ? 2 : 1;
    series.forEach((item, index) => {
      const isLink = Boolean(item.linkId);
      const button = document.createElement('button');
      button.className = `legend-item${isLink && !state.selectedLinks.has(item.linkId) ? ' disabled' : ''}`;
      button.innerHTML = `<span class="legend-swatch" style="--legend-color:${item.color}"></span><span>${escapeHtml(item.name)}</span>`;
      button.addEventListener('click', () => {
        if (!isLink || index < totals) return;
        const link = workspaceLinks().find((value) => linkIdentity(value) === item.linkId);
        if (!link || !toggleLinkVisibility(link)) return;
        queueSave(); renderDashboard();
      });
      legend.appendChild(button);
    });
  }
  function renderChart(range) {
    const rows = rowsInRange(rowsForDirection(state.direction === 'compare' ? 'compare' : state.direction), range);
    const mainArea = $('#chartArea'), split = $('#splitCharts'), series = seriesForView();
    $$('.view-button').forEach((button) => button.classList.toggle('active', button.dataset.view === state.chartView));
    $('#chartTooltip').classList.add('hidden');
    if (state.chartView === 'split') {
      mainArea.classList.add('hidden'); $('#chartLegend').classList.add('hidden'); split.classList.remove('hidden'); split.replaceChildren();
      series.forEach((item) => {
        const card = document.createElement('article'); card.className = 'mini-chart';
        const title = document.createElement('div'); title.className = 'mini-chart-title'; title.innerHTML = `<span class="legend-swatch" style="--legend-color:${item.color}"></span>${escapeHtml(item.name)}`;
        const canvas = document.createElement('canvas'); canvas.setAttribute('aria-label', `${item.name} throughput chart`); canvas.setAttribute('role', 'img');
        card.append(title, canvas); split.appendChild(card);
        drawCanvas(canvas, seriesForSingle(item), rows, range, false, chartThresholdVisible() ? state.thresholdMbps * 1e6 : null);
      });
    } else {
      mainArea.classList.remove('hidden'); $('#chartLegend').classList.remove('hidden'); split.classList.add('hidden');
      const shown = state.chartView === 'combined' && state.direction !== 'compare' ? series.slice(0, 1) : series;
      renderLegend(shown);
      chartModel = drawCanvas($('#mainChart'), shown, rows, range, true, chartThresholdVisible() ? state.thresholdMbps * 1e6 : null);
      $('#mainChart').onpointermove = handleChartPointer;
      $('#mainChart').onpointerleave = () => { $('#chartTooltip').classList.add('hidden'); chartModel = drawCanvas($('#mainChart'), shown, rows, range, true, chartThresholdVisible() ? state.thresholdMbps * 1e6 : null); };
    }
    $('#chartStartLabel').textContent = rows.length ? prettyDate(rows[0].t) : '—';
    $('#chartEndLabel').textContent = rows.length ? prettyDate(rows.at(-1).t) : '—';
    const subtitles = {
      download: 'Download link samples on their original timestamps', upload: 'Upload link samples on their original timestamps',
      combined: 'Download and Upload rates summed by normalized link name; mismatched clocks are interpolated within observed coverage',
      compare: 'Download and Upload aggregate rates compared over the same selected time range'
    };
    $('#chartSubtitle').textContent = subtitles[state.direction];
    $('#thresholdChartNote').textContent = thresholdChartNote();
  }
  function handleChartPointer(event) {
    if (!chartModel?.allRows?.length) return;
    const rect = chartModel.canvas.getBoundingClientRect(), px = event.clientX - rect.left;
    if (px < chartModel.bounds.left || px > chartModel.bounds.right) { $('#chartTooltip').classList.add('hidden'); return; }
    const time = chartModel.range.start + (px - chartModel.bounds.left) / (chartModel.bounds.right - chartModel.bounds.left) * (chartModel.range.end - chartModel.range.start);
    let row = chartModel.allRows[0], distance = Infinity;
    chartModel.allRows.forEach((candidate) => { const current = Math.abs(candidate.t - time); if (current < distance) { distance = current; row = candidate; } });
    const rowsHtml = chartModel.series.map((item) => {
      const value = item.get(row);
      return Number.isFinite(value) ? `<div class="tooltip-row"><span class="tooltip-key"><i style="--tooltip-color:${item.color}"></i>${escapeHtml(item.name)}</span><span class="tooltip-value">${escapeHtml(formatRate(value))}</span></div>` : '';
    }).join('');
    const tooltip = $('#chartTooltip'); tooltip.innerHTML = `<div class="tooltip-time">${escapeHtml(prettyDate(row.t, true))}</div>${rowsHtml}`; tooltip.classList.remove('hidden');
    const left = Math.min(Math.max(8, chartModel.x(row.t) + 10), chartModel.width - 180);
    tooltip.style.left = `${left}px`; tooltip.style.top = `${Math.max(4, Math.min(chartModel.height - 105, event.clientY - rect.top - 34))}px`;
  }

  function renderMetrics(range) {
    const metrics = statsForView(range), rows = rowsInRange(rowsForDirection(state.direction === 'compare' ? 'compare' : state.direction), range);
    const labels = {
      download: ['DOWNLOAD CONSUMED', 'Download average', 'Download peak', 'Download p95'],
      upload: ['UPLOAD CONSUMED', 'Upload average', 'Upload peak', 'Upload p95'],
      combined: ['TOTAL CONSUMED', 'Combined average', 'Combined peak', 'Combined p95'],
      compare: ['TOTAL CONSUMED', 'Combined average', 'Combined peak', 'Combined p95']
    }[state.direction];
    $('#metricUsageLabel').textContent = labels[0]; $('#metricAverageLabel').textContent = labels[1].toUpperCase();
    $('#metricPeakLabel').textContent = labels[2].toUpperCase(); $('#metricP95Label').textContent = labels[3].toUpperCase();
    $('#metricUsage').textContent = formatUsage(metrics.usageBits); $('#metricAverage').textContent = formatRate(metrics.avgBps);
    $('#metricPeak').textContent = formatRate(metrics.peakBps); $('#metricP95').textContent = formatRate(metrics.p95Bps);
    $('#metricUsageUnit').textContent = metrics.coverageSeconds ? `over ${shortDuration(metrics.coverageSeconds * 1000)}` : 'estimated';
    $('#filteredCount').textContent = rows.length.toLocaleString(); $('#rangeContext').textContent = activeRangeLabel(range);
    $('#directionMode').value = state.direction;
    $$('.direction-button').forEach((button) => button.classList.toggle('active', button.dataset.direction === state.direction));
    $$('.range-pill').forEach((button) => button.classList.toggle('active', button.dataset.range === state.rangePreset));
    $('#rangeCustom').classList.toggle('hidden', state.rangePreset !== 'custom');
    const spark = $('#usageSpark'), values = rows.map((row) => state.direction === 'upload' ? row.upTotal : state.direction === 'download' ? row.downTotal : row.combinedTotal).filter(Number.isFinite).slice(-50);
    if (values.length > 1) {
      const max = Math.max(...values) || 1, coords = values.map((value, index) => `${index / (values.length - 1) * 100},${23 - value / max * 20}`).join(' ');
      spark.innerHTML = `<svg viewBox="0 0 100 24" preserveAspectRatio="none"><polyline points="${coords}" fill="none" stroke="#57e3a3" stroke-width="1.4" vector-effect="non-scaling-stroke"/><polyline points="0,24 ${coords} 100,24" fill="#57e3a3" opacity=".2"/></svg>`;
    } else spark.replaceChildren();
    renderDirectionalTotals(range);
  }
  function renderDirectionalTotals(range) {
    const hasDown = Boolean(state.download), hasUp = Boolean(state.upload);
    $('#directionTotals').classList.toggle('hidden', !hasData());
    const down = statsForDirection('download', range), up = statsForDirection('upload', range), combined = statsForDirection('combined', range);
    $('#downloadConsumedValue').textContent = hasDown ? formatUsage(down.usageBits) : 'Not loaded';
    $('#uploadConsumedValue').textContent = hasUp ? formatUsage(up.usageBits) : 'Not loaded';
    $('#totalConsumedValue').textContent = formatUsage(combined.usageBits);
    const share = down.usageBits > 0 ? up.usageBits / down.usageBits * 100 : up.usageBits > 0 ? Infinity : 0;
    $('#asymmetryValue').textContent = !hasUp ? '—' : Number.isFinite(share) ? `${share.toFixed(1)}%` : '∞';
    $('#downloadConsumedCard').classList.toggle('is-empty', !hasDown); $('#uploadConsumedCard').classList.toggle('is-empty', !hasUp);
    $('#asymmetryContext').textContent = hasUp && hasDown ? 'Upload ÷ Download usage' : 'Load both directions';
  }
  function renderSamePeriod(range) {
    const grid = $('#samePeriodGrid'), empty = $('#samePeriodEmpty');
    if (!state.download || !state.upload) {
      grid.replaceChildren(); empty.classList.remove('hidden'); return;
    }
    empty.classList.add('hidden');
    const down = statsForDirection('download', range), up = statsForDirection('upload', range);
    const share = down.usageBits + up.usageBits ? up.usageBits / (down.usageBits + up.usageBits) * 100 : 0;
    const items = [
      { label: 'Data consumed', down: formatUsage(down.usageBits), up: formatUsage(up.usageBits), note: `${formatUsage(down.usageBits + up.usageBits)} total` },
      { label: 'Time-weighted average', down: formatRate(down.avgBps), up: formatRate(up.avgBps), note: 'Download / Upload' },
      { label: 'Sampled peak', down: formatRate(down.peakBps), up: formatRate(up.peakBps), note: 'Download / Upload' },
      { label: '95th percentile', down: formatRate(down.p95Bps), up: formatRate(up.p95Bps), note: 'Download / Upload' },
      { label: 'Traffic share', down: `${(100 - share).toFixed(1)}%`, up: `${share.toFixed(1)}%`, note: 'Download share / Upload share' }
    ];
    grid.innerHTML = items.map((item) => `<div class="same-period-cell"><span>${escapeHtml(item.label)}</span><strong>↓ ${escapeHtml(item.down)}</strong><strong>↑ ${escapeHtml(item.up)}</strong><small>${escapeHtml(item.note)}</small></div>`).join('');
  }
  function getCompareRange(range) {
    const duration = Math.max(1, range.end - range.start);
    if (state.compareMode === 'custom' && state.customCompare) return state.customCompare;
    if (state.compareMode === 'previous-day') return { start: range.start - 86400000, end: range.end - 86400000 };
    return { start: range.start - duration, end: range.start };
  }
  function compareDelta(current, baseline) {
    if (!baseline) return { text: 'No baseline', cls: 'neutral' };
    const pct = ((current - baseline) / Math.abs(baseline)) * 100;
    if (!Number.isFinite(pct)) return { text: '—', cls: 'neutral' };
    return { text: `${pct > 0 ? '+' : ''}${pct.toFixed(Math.abs(pct) >= 100 ? 0 : 1)}%`, cls: pct > .05 ? 'positive' : pct < -.05 ? 'negative' : 'neutral' };
  }
  function renderPeriodComparison(range) {
    const other = getCompareRange(range), first = statsForDirection(state.direction === 'upload' ? 'upload' : state.direction === 'download' ? 'download' : 'combined', range);
    const second = statsForDirection(state.direction === 'upload' ? 'upload' : state.direction === 'download' ? 'download' : 'combined', other);
    $('#periodALabel').textContent = `${prettyDate(range.start)} – ${prettyDate(range.end)}`;
    $('#periodBLabel').textContent = `${prettyDate(other.start)} – ${prettyDate(other.end)}`;
    $('#periodBTitle').textContent = state.compareMode === 'previous-day' ? 'Same time previous day' : state.compareMode === 'custom' ? 'Custom period' : 'Previous period';
    const data = [
      { label: 'Data consumed', a: first.usageBits, b: second.usageBits, fmt: formatUsage },
      { label: 'Average throughput', a: first.avgBps, b: second.avgBps, fmt: formatRate },
      { label: 'Sampled peak', a: first.peakBps, b: second.peakBps, fmt: formatRate },
      { label: '95th percentile', a: first.p95Bps, b: second.p95Bps, fmt: formatRate }
    ];
    const hasA = first.coverageSeconds > 0, hasB = second.coverageSeconds > 0;
    $('#comparisonGrid').innerHTML = data.map((item) => {
      const delta = hasA && hasB ? compareDelta(item.a, item.b) : { text: 'No data in period', cls: 'neutral' };
      return `<div class="comparison-cell"><div class="comparison-label">${escapeHtml(item.label)}</div><div class="comparison-values"><strong>${hasA ? escapeHtml(item.fmt(item.a)) : 'No data'}</strong><span class="comparison-arrow">vs</span><strong>${hasB ? escapeHtml(item.fmt(item.b)) : 'No data'}</strong></div><div class="comparison-delta ${delta.cls}">${escapeHtml(delta.text)}</div></div>`;
    }).join('');
  }

  function renderLinkCards(range) {
    const container = $('#linkCards'), links = workspaceLinks(); container.replaceChildren();
    $('#linkBreakdownCaption').textContent = `Per-link download, upload and total · ${activeRangeLabel(range)}`;
    if (!links.length) { container.innerHTML = '<div class="empty-card">Import a CSV to see per-link usage and utilization.</div>'; return; }
    const totals = statsForDirection('combined', range);
    const union = C.makeTimeline(state.download, state.upload, links);
    links.forEach((link, index) => {
      const down = link.downloadIndex >= 0 ? C.statsForDataset(state.download, link.downloadIndex, range.start, range.end) : null;
      const up = link.uploadIndex >= 0 ? C.statsForDataset(state.upload, link.uploadIndex, range.start, range.end) : null;
      const downBits = down?.usageBits || 0, upBits = up?.usageBits || 0, bits = downBits + upBits;
      const rates = union.filter((row) => row.t >= range.start && row.t <= range.end).map((row) => row.combinedLinks[index]).filter(Number.isFinite);
      const intervals = C.coverageIntervals(state.download?.rows || [], (row) => link.downloadIndex >= 0 ? row.values[link.downloadIndex] : null, range.start, range.end)
        .concat(C.coverageIntervals(state.upload?.rows || [], (row) => link.uploadIndex >= 0 ? row.values[link.uploadIndex] : null, range.start, range.end));
      const merged = [];
      intervals.sort((a, b) => a[0] - b[0]).forEach(([start, end]) => {
        const last = merged[merged.length - 1];
        if (last && start <= last[1]) last[1] = Math.max(last[1], end); else merged.push([start, end]);
      });
      const totalCovered = merged.reduce((sum, interval) => sum + interval[1] - interval[0], 0) / 1000;
      const peak = rates.length ? Math.max(...rates) : 0, p95 = C.percentile(rates, .95), avg = totalCovered ? bits / totalCovered : 0;
      const share = totals.usageBits ? Math.max(0, Math.min(100, bits / totals.usageBits * 100)) : 0;
      const id = linkIdentity(link);
      const cap = Number(state.capacities[id]) || 0, utilization = cap > 0 ? peak / (cap * 1e6) * 100 : null;
      const unmatched = !link.matched ? '<span class="link-card-tag unmatched-tag">ONE-SIDED</span>' : '<span class="link-card-tag">MATCHED</span>';
      const card = document.createElement('article'); card.className = 'link-card';
      card.innerHTML = `<div class="link-card-head"><span class="link-card-color" style="--link-color:${link.color}"></span><span class="link-card-name">${escapeHtml(link.name)}</span>${unmatched}</div>
        <div class="link-card-usage">${escapeHtml(formatUsage(bits))}<span> total</span></div>
        <div class="direction-usage"><span>↓ ${escapeHtml(link.downloadIndex >= 0 ? formatUsage(downBits) : '—')}</span><span>↑ ${escapeHtml(link.uploadIndex >= 0 ? formatUsage(upBits) : '—')}</span></div>
        <div class="link-stat-grid"><div><span>AVG</span><strong>${escapeHtml(formatRate(avg))}</strong></div><div><span>PEAK</span><strong>${escapeHtml(formatRate(peak))}</strong></div><div><span>P95</span><strong>${escapeHtml(formatRate(p95))}</strong></div></div>
        <div class="link-share-row"><span>${share.toFixed(1)}% of total usage</span><span>${utilization === null ? 'capacity unset' : `${utilization.toFixed(1)}% utilized`}</span></div><div class="share-bar"><span style="width:${share}%;--link-color:${link.color}"></span></div>
        <label class="capacity-control">Capacity <span><input type="number" min="0" step="0.1" inputmode="decimal" data-capacity="${escapeHtml(id)}" value="${cap || ''}" placeholder="Mbps"><small>Mbps</small></span></label>`;
      container.appendChild(card);
    });
  }

  function thresholdAccessor(target) {
    return target === 'upload' ? (row) => row.upTotal : (row) => row.downTotal;
  }
  function directionThreshold(direction, range) {
    const loaded = direction === 'download' ? Boolean(state.download) : Boolean(state.upload);
    const stats = statsForDirection(direction, range);
    const result = C.thresholdUsage(rowsForThreshold(direction), thresholdAccessor(direction), state.thresholdMbps * 1e6, range.start, range.end);
    return { loaded, stats, result, direction };
  }
  function renderThreshold(range) {
    $('#thresholdInput').value = String(state.thresholdMbps);
    $('#thresholdTarget').value = state.thresholdTarget === 'combined' ? 'both' : state.thresholdTarget;
    const summary = $('#thresholdSummary');
    const list = $('#breachList');
    const targets = state.thresholdTarget === 'both'
      ? ['download', 'upload']
      : [state.thresholdTarget === 'upload' ? 'upload' : 'download'];
    const reports = targets.map((direction) => directionThreshold(direction, range));
    const anyLoaded = reports.some((item) => item.loaded);
    const totalExcess = reports.reduce((sum, item) => sum + (item.loaded ? item.result.excessBits : 0), 0);
    const totalIntervals = reports.reduce((sum, item) => sum + (item.loaded ? item.result.intervals.length : 0), 0);
    const arrow = (direction) => (direction === 'upload' ? '↑' : '↓');

    summary.dataset.mode = state.thresholdTarget === 'both' ? 'both' : 'single';
    if (state.thresholdTarget === 'both') {
      const down = reports[0], up = reports[1];
      summary.innerHTML = `
        <div><span>↓ Range peak</span><strong>${down.loaded ? escapeHtml(formatRate(down.stats.peakBps)) : 'Not loaded'}</strong></div>
        <div><span>↓ Peak excess</span><strong>${down.loaded && down.result.peakExcessBps ? escapeHtml(formatRate(down.result.peakExcessBps)) : '—'}</strong><small>above ${state.thresholdMbps} Mbps download</small></div>
        <div><span>↓ Excess volume</span><strong>${down.loaded ? escapeHtml(formatUsage(down.result.excessBits)) : '—'}</strong><small>beyond ${state.thresholdMbps} Mbps download</small></div>
        <div><span>↑ Range peak</span><strong>${up.loaded ? escapeHtml(formatRate(up.stats.peakBps)) : 'Not loaded'}</strong></div>
        <div><span>↑ Peak excess</span><strong>${up.loaded && up.result.peakExcessBps ? escapeHtml(formatRate(up.result.peakExcessBps)) : '—'}</strong><small>above ${state.thresholdMbps} Mbps upload</small></div>
        <div><span>↑ Excess volume</span><strong>${up.loaded ? escapeHtml(formatUsage(up.result.excessBits)) : '—'}</strong><small>beyond ${state.thresholdMbps} Mbps upload</small></div>
        <div><span>Total excess volume</span><strong>${anyLoaded ? escapeHtml(formatUsage(totalExcess)) : '—'}</strong><small>↓+↑ beyond capacity</small></div>
        <div><span>${totalIntervals} ${totalIntervals === 1 ? 'interval' : 'intervals'}</span><small id="thresholdTargetCaption">${escapeHtml(thresholdLabel())} · excess only (rate − limit)</small></div>`;
    } else {
      const report = reports[0];
      summary.innerHTML = `
        <div><span>Range peak</span><strong>${report.loaded ? escapeHtml(formatRate(report.stats.peakBps)) : 'Not loaded'}</strong></div>
        <div><span>Peak excess</span><strong>${report.loaded && report.result.peakExcessBps ? escapeHtml(formatRate(report.result.peakExcessBps)) : '—'}</strong><small>max rate − ${state.thresholdMbps} Mbps</small></div>
        <div><span>Excess volume</span><strong>${report.loaded ? escapeHtml(formatUsage(report.result.excessBits)) : '—'}</strong><small>beyond the ${state.thresholdMbps} Mbps ${report.direction} capacity</small></div>
        <div><span id="breachCount">${report.loaded ? report.result.intervals.length : 0} ${report.loaded && report.result.intervals.length === 1 ? 'interval' : 'intervals'}</span><small id="thresholdTargetCaption">${escapeHtml(thresholdLabel())} · excess only (rate − limit)</small></div>`;
    }

    const rows = [];
    reports.forEach((report) => {
      if (!report.loaded) {
        rows.push(`<li class="breach-empty">Load ${report.direction} data to evaluate the ${state.thresholdMbps} Mbps ${report.direction} capacity.</li>`);
        return;
      }
      report.result.intervals.forEach((item) => {
        rows.push(`<li><time>${arrow(report.direction)} ${escapeHtml(prettyDate(item.start))} → ${escapeHtml(prettyDate(item.end))}</time><span>${escapeHtml(shortDuration(item.end - item.start))}</span><strong>${escapeHtml(formatUsage(item.excessBits))}</strong></li>`);
      });
    });
    if (!rows.length) list.innerHTML = '<li class="breach-empty">No above-threshold interval in this range.</li>';
    else if (rows.every((row) => row.includes('breach-empty')) && !anyLoaded) list.innerHTML = rows.join('');
    else {
      const breachRows = rows.filter((row) => !row.includes('breach-empty'));
      list.innerHTML = breachRows.length ? breachRows.join('') : '<li class="breach-empty">No above-threshold interval in this range.</li>';
    }

    $('#thresholdMethod').textContent = state.thresholdTarget === 'both'
      ? `A ${state.thresholdMbps} Mbps limit is applied to combined Download and combined Upload separately (not to download+upload summed). Peak excess is max(rate) − limit. Excess volume integrates only (rate − limit) while above — the traffic a ${state.thresholdMbps}/${state.thresholdMbps} Mbps capacity would not cover.`
      : `Peak excess is max(${state.thresholdTarget} rate) − ${state.thresholdMbps} Mbps. Excess volume integrates only (rate − limit) while above the limit — the traffic that capacity would not cover.`;
    renderThresholdChart(range);
  }

  function renderThresholdChart(range) {
    const canvas = $('#thresholdChart');
    const legend = $('#thresholdChartLegend');
    const note = $('#thresholdChartLocalNote');
    const caption = $('#thresholdChartCaption');
    const threshold = state.thresholdMbps * 1e6;
    const series = [];
    if (state.thresholdTarget !== 'upload' && state.download) {
      series.push({ name: 'Download total', color: '#61b9ff', dashed: false, get: (row) => row.downTotal });
    }
    if (state.thresholdTarget !== 'download' && state.upload) {
      series.push({ name: 'Upload total', color: '#ffa871', dashed: false, get: (row) => row.upTotal });
    }
    const rows = state.thresholdTarget === 'both'
      ? rowsInRange(commonRows(), range)
      : rowsInRange(rowsForThreshold(state.thresholdTarget === 'upload' ? 'upload' : 'download'), range);
    legend.replaceChildren();
    series.forEach((item) => {
      const button = document.createElement('div');
      button.className = 'legend-item';
      button.innerHTML = `<span class="legend-swatch" style="--legend-color:${item.color}"></span><span>${escapeHtml(item.name)}</span>`;
      legend.appendChild(button);
    });
    const limitChip = document.createElement('div');
    limitChip.className = 'legend-item';
    limitChip.innerHTML = `<span class="legend-swatch" style="--legend-color:#ffbc70;border-top:1px dashed #ffbc70;height:0;background:transparent;width:14px"></span><span>Capacity ${escapeHtml(String(state.thresholdMbps))} Mbps</span>`;
    legend.appendChild(limitChip);
    drawCanvas(canvas, series, rows, range, true, series.length ? threshold : null);
    if (!series.length) {
      caption.textContent = 'Import Download and/or Upload data to plot capacity against throughput';
      note.textContent = 'The dashed capacity line appears once a matching direction is loaded.';
      return;
    }
    if (state.thresholdTarget === 'both') {
      caption.textContent = `Same ${state.thresholdMbps} Mbps limit on Download total and Upload total (not their sum)`;
      note.textContent = `Anywhere either line sits above the dashed ${state.thresholdMbps} Mbps mark is excess for that direction — peak excess and excess GB/TB are summarized above.`;
    } else {
      const label = state.thresholdTarget === 'upload' ? 'Upload' : 'Download';
      caption.textContent = `${state.thresholdMbps} Mbps capacity on ${label} total`;
      note.textContent = `Wherever ${label} total rises above the dashed line is excess beyond a ${state.thresholdMbps} Mbps ${label.toLowerCase()} capacity.`;
    }
  }

  function explorerRows(range, searchFiltered = true) {
    const q = searchFiltered ? $('#tableSearch').value.trim().toLocaleLowerCase() : '';
    const links = workspaceLinks(), downByTime = new Map(), upByTime = new Map();
    for (const [dataset, map] of [[state.download, downByTime], [state.upload, upByTime]]) {
      for (const source of dataset?.rows || []) {
        if (!map.has(source.t)) map.set(source.t, []);
        map.get(source.t).push(source);
      }
    }
    const samples = [];
    for (const merged of commonRows()) {
      const downSources = downByTime.get(merged.t) || [], upSources = upByTime.get(merged.t) || [];
      const slots = Math.max(1, downSources.length, upSources.length);
      for (let slot = 0; slot < slots; slot++) {
        const downSource = downSources[slot] || null, upSource = upSources[slot] || null;
        const row = { ...merged };
        if (downSource) {
          row.downLinks = links.map((link) => link.downloadIndex >= 0 ? downSource.values[link.downloadIndex] : null);
          row.downRaw = downSource.raw; row.downTotal = downSource.combined;
          row.downloadTimestamp = downSource.timestamp; row.downExact = true;
        }
        if (upSource) {
          row.upLinks = links.map((link) => link.uploadIndex >= 0 ? upSource.values[link.uploadIndex] : null);
          row.upRaw = upSource.raw; row.upTotal = upSource.combined;
          row.uploadTimestamp = upSource.timestamp; row.upExact = true;
        }
        row.combinedLinks = row.downLinks.map((value, index) => {
          const other = row.upLinks[index];
          if (state.download && state.upload && links[index].matched && !merged.combinedComplete) return null;
          return Number.isFinite(value) && Number.isFinite(other) ? value + other : Number.isFinite(value) ? value : other;
        });
        if (row.combinedComplete) row.combinedTotal = C.sumFinite(row.combinedLinks);
        row.timestamp = downSource?.timestamp || upSource?.timestamp || merged.timestamp;
        samples.push(row);
      }
    }
    return samples.filter((row) => row.t >= range.start && row.t <= range.end).filter((row) => {
      if (!q) return true;
      const values = [new Date(row.t).toLocaleString(), row.timestamp, ...(row.downRaw || []), ...(row.upRaw || []), ...row.downLinks, ...row.upLinks, ...row.combinedLinks];
      return values.some((value) => String(value ?? '').toLocaleLowerCase().includes(q));
    });
  }
  function renderTable(range) {
    const links = workspaceLinks(), rows = explorerRows(range), reversed = rows.slice().reverse();
    const head = $('#tableHead'), body = $('#tableBody');
    head.innerHTML = `<tr><th>Timestamp</th><th>Download total (bps)</th><th>Upload total (bps)</th><th>Combined total (bps)</th>${links.map((link) => `<th class="table-link-head" style="--table-color:${link.color}">${escapeHtml(link.name)} ↓ raw / bps</th><th class="table-link-head" style="--table-color:${link.color}">${escapeHtml(link.name)} ↑ raw / bps</th><th class="table-link-head" style="--table-color:${link.color}">${escapeHtml(link.name)} total bps</th>`).join('')}</tr>`;
    const pageCount = Math.max(1, Math.ceil(reversed.length / PAGE_SIZE)); state.tablePage = Math.max(0, Math.min(state.tablePage, pageCount - 1));
    const page = reversed.slice(state.tablePage * PAGE_SIZE, (state.tablePage + 1) * PAGE_SIZE);
    body.innerHTML = page.map((row) => `<tr><td>${escapeHtml(prettyDate(row.t, true))}</td><td>${escapeHtml(finiteText(row.downTotal))}</td><td>${escapeHtml(finiteText(row.upTotal))}</td><td>${escapeHtml(finiteText(row.combinedTotal))}</td>${links.map((link, index) => {
      const downRaw = row.downRaw && link.downloadIndex >= 0 ? row.downRaw[link.downloadIndex] : '';
      const upRaw = row.upRaw && link.uploadIndex >= 0 ? row.upRaw[link.uploadIndex] : '';
      return `<td>${escapeHtml(downRaw || (Number.isFinite(row.downLinks[index]) ? 'estimated' : '—'))}<br><small>${escapeHtml(finiteText(row.downLinks[index]))}</small></td><td>${escapeHtml(upRaw || (Number.isFinite(row.upLinks[index]) ? 'estimated' : '—'))}<br><small>${escapeHtml(finiteText(row.upLinks[index]))}</small></td><td>${escapeHtml(finiteText(row.combinedLinks[index]))}</td>`;
    }).join('')}</tr>`).join('');
    $('#emptyTable').classList.toggle('hidden', rows.length > 0);
    $('#tableCount').textContent = `${rows.length.toLocaleString()} samples`;
    $('#tableSummary').textContent = 'Every original source sample is retained, including duplicate timestamps; opposite-direction estimates are interpolated only within coverage.';
    $('#pageLabel').textContent = `${state.tablePage + 1} / ${pageCount}`;
    $('#prevPage').disabled = state.tablePage <= 0; $('#nextPage').disabled = state.tablePage >= pageCount - 1;
  }
  function finiteText(value) { return Number.isFinite(value) ? value.toFixed(2) : '—'; }
  function exportCsv(searchFiltered) {
    if (!hasData()) { showToast('Import a CSV before exporting.'); return; }
    const range = getRange(), rows = explorerRows(range, searchFiltered), links = workspaceLinks();
    const header = ['Timestamp', 'Download original timestamp', 'Upload original timestamp', 'Download exact source row', 'Upload exact source row', 'Download total (bps; estimate between samples)', 'Upload total (bps; estimate between samples)', 'Combined total (bps; estimate between samples)'];
    links.forEach((link) => header.push(`${link.name} Download raw`, `${link.name} Download bps estimate`, `${link.name} Upload raw`, `${link.name} Upload bps estimate`, `${link.name} Combined bps estimate`));
    const body = rows.map((row) => {
      const values = [new Date(row.t).toISOString(), row.downloadTimestamp || '', row.uploadTimestamp || '', row.downExact ? 'yes' : 'no', row.upExact ? 'yes' : 'no', finiteText(row.downTotal), finiteText(row.upTotal), finiteText(row.combinedTotal)];
      links.forEach((link, index) => {
        values.push(row.downRaw && link.downloadIndex >= 0 ? row.downRaw[link.downloadIndex] : '', finiteText(row.downLinks[index]), row.upRaw && link.uploadIndex >= 0 ? row.upRaw[link.uploadIndex] : '', finiteText(row.upLinks[index]), finiteText(row.combinedLinks[index]));
      });
      return values;
    });
    const content = '\uFEFF' + [header, ...body].map((row) => row.map(csvEscape).join(',')).join('\r\n');
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8' }), url = URL.createObjectURL(blob), anchor = document.createElement('a');
    anchor.href = url; anchor.download = `linkpulse-${state.direction}-${new Date(range.start).toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
    document.body.appendChild(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`Exported ${rows.length.toLocaleString()} ${searchFiltered ? 'search-matched' : 'range'} timestamps.`);
  }
  function exportPng() {
    if (!hasData()) { showToast('Import a CSV before exporting a chart.'); return; }
    const range = getRange(), rows = rowsInRange(rowsForDirection(state.direction === 'compare' ? 'compare' : state.direction), range), series = state.chartView === 'combined' && state.direction !== 'compare' ? seriesForView().slice(0, 1) : seriesForView();
    const canvas = document.createElement('canvas'); canvas.style.cssText = 'position:fixed;left:-10000px;top:0;width:1400px;height:560px'; document.body.appendChild(canvas);
    const threshold = chartThresholdVisible() ? state.thresholdMbps * 1e6 : null;
    drawCanvas(canvas, series, rows, range, true, threshold);
    canvas.toBlob((blob) => {
      if (!blob) { canvas.remove(); showToast('Chart image could not be created.'); return; }
      const url = URL.createObjectURL(blob), anchor = document.createElement('a');
      anchor.href = url; anchor.download = `linkpulse-${state.direction}-chart.png`; document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000); canvas.remove(); showToast('Chart PNG exported.');
    }, 'image/png');
  }

  function updateRangeInputs() {
    const range = getRange();
    $('#rangeStart').value = localInputDate(range.start); $('#rangeEnd').value = localInputDate(range.end);
  }
  function renderDashboard() {
    const links = workspaceLinks();
    updateDatasetHeader(links); syncPreferences();
    const range = getRange();
    renderMetrics(range); renderSamePeriod(range); renderChart(range); renderLinkCards(range); renderPeriodComparison(range); renderThreshold(range); renderTable(range);
    $('#compareMode').value = state.compareMode;
    $('#compareCustom').classList.toggle('hidden', state.compareMode !== 'custom');
    $('#compareStart').value = state.customCompare ? localInputDate(state.customCompare.start) : '';
    $('#compareEnd').value = state.customCompare ? localInputDate(state.customCompare.end) : '';
    $('#chartModeGroup').classList.toggle('hidden', state.direction === 'compare');
    $('#uploadEmptyChip').classList.toggle('hidden', Boolean(state.upload));
    if (!state.customRange) updateRangeInputs();
    syncSelectedLinks(links);
  }

  function importFile(file, direction) {
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => showToast('Could not read that file. Please try another CSV.');
    reader.onload = () => {
      try {
        const dataset = C.buildDataset(String(reader.result || ''), file.name);
        const oldIds = new Set(workspaceLinks().map(linkIdentity));
        const hadData = hasData();
        state[direction] = dataset;
        workspaceLinks().forEach((link) => {
          const id = linkIdentity(link);
          if (!oldIds.has(id)) state.selectedLinks.add(id);
        });
        syncSelectedLinks(workspaceLinks());
        if (!hadData) { state.rangePreset = '3h'; state.customRange = null; }
        state.tablePage = 0; $('#tableSearch').value = '';
        persistNow(); renderDashboard();
        const notes = [];
        if (dataset.invalidTimes) notes.push(`${dataset.invalidTimes} unreadable timestamps skipped`);
        if (dataset.invalidRates) notes.push(`${dataset.invalidRates} unparsed rate cells`);
        if (dataset.bareRates) notes.push(`${dataset.bareRates} bare values treated as b/s`);
        showToast(`Loaded ${direction} · ${dataset.rows.length.toLocaleString()} samples across ${dataset.links.length} links${notes.length ? ` · ${notes.join(' · ')}` : ''}.`);
      } catch (error) { showToast(error.message || 'Could not parse this CSV.'); }
    };
    reader.readAsText(file);
  }
  function setDirection(value) {
    if (!['download', 'upload', 'combined', 'compare'].includes(value)) return;
    state.direction = value; state.tablePage = 0; persistNow(); renderDashboard();
  }
  function setRange(value) {
    state.rangePreset = value;
    if (value === 'custom') { state.customRange = getRange(); $('#rangeCustom').classList.remove('hidden'); updateRangeInputs(); }
    else { state.customRange = null; $('#rangeCustom').classList.add('hidden'); }
    state.tablePage = 0; persistNow(); renderDashboard();
  }
  function clearSlot(direction) {
    if (!state[direction]) return;
    state[direction] = null;
    if (!state.download && !state.upload) state.currentName = 'Current workspace';
    state.tablePage = 0; persistNow(); renderDashboard(); showToast(`${direction[0].toUpperCase()}${direction.slice(1)} dataset cleared from this browser workspace.`);
  }
  function applyThreshold() {
    const value = Number($('#thresholdInput').value);
    if (!Number.isFinite(value) || value < 0 || value > 1000000) { showToast('Enter a threshold from 0 to 1,000,000 Mbps.'); return; }
    let target = $('#thresholdTarget').value;
    if (target === 'combined') target = 'both';
    if (!['download', 'upload', 'both'].includes(target)) { showToast('Choose Download, Upload, or Both directions.'); return; }
    state.thresholdMbps = value; state.thresholdTarget = target; persistNow(); renderDashboard();
  }
  function saveNamedWorkspace() {
    const name = $('#workspaceLibraryName').value.trim();
    if (!name) { $('#workspaceLibraryName').focus(); showToast('Enter a name for this local workspace.'); return; }
    const id = (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`);
    const record = { id, name, download: state.download, upload: state.upload, prefs: currentSnapshot().prefs, updatedAt: new Date().toISOString() };
    const existing = state.library.findIndex((item) => item.name.toLocaleLowerCase() === name.toLocaleLowerCase());
    if (existing >= 0) { record.id = state.library[existing].id; state.library[existing] = record; }
    else state.library.unshift(record);
    state.currentName = name; persistNow(); renderDashboard(); $('#workspaceSelect').value = record.id;
    showToast(`Saved “${name}” locally in this browser.`);
  }
  function loadNamedWorkspace() {
    const item = state.library.find((record) => record.id === $('#workspaceSelect').value);
    if (!item) { showToast('Choose a saved workspace first.'); return; }
    state.download = safeDataset(item.download); state.upload = safeDataset(item.upload); state.currentName = item.name;
    if (item.prefs) restore({ ...item, library: state.library, currentName: item.name });
    state.tablePage = 0; persistNow(); renderDashboard(); showToast(`Loaded “${item.name}” from this browser.`);
  }
  function deleteNamedWorkspace() {
    const id = $('#workspaceSelect').value;
    if (!id) { showToast('Choose a saved workspace first.'); return; }
    const removed = state.library.find((item) => item.id === id);
    state.library = state.library.filter((item) => item.id !== id);
    persistNow(); renderDashboard(); showToast(`Deleted “${removed?.name || 'workspace'}” from this browser.`);
  }
  function handleDrop(event, direction) {
    event.preventDefault(); event.currentTarget.classList.remove('drag-over');
    const file = event.dataTransfer?.files?.[0];
    if (file) importFile(file, direction);
    else showToast('Drop a CSV or TSV file here.');
  }

  function setupEvents() {
    $('#downloadInput').addEventListener('change', (event) => { importFile(event.target.files?.[0], 'download'); event.target.value = ''; });
    $('#uploadInput').addEventListener('change', (event) => { importFile(event.target.files?.[0], 'upload'); event.target.value = ''; });
    $('#downloadImport').addEventListener('click', () => $('#downloadInput').click());
    $('#uploadImport').addEventListener('click', () => $('#uploadInput').click());
    $('#downloadClear').addEventListener('click', () => clearSlot('download'));
    $('#uploadClear').addEventListener('click', () => clearSlot('upload'));
    $('#exportButton').addEventListener('click', () => exportCsv(false));
    $('#exportTableButton').addEventListener('click', () => exportCsv(true));
    $('#exportPngButton').addEventListener('click', exportPng); $('#printButton').addEventListener('click', () => window.print());
    $$('.drop-zone').forEach((zone) => {
      const direction = zone.dataset.dropDirection;
      zone.addEventListener('dragover', (event) => { event.preventDefault(); zone.classList.add('drag-over'); });
      zone.addEventListener('dragleave', (event) => { if (!zone.contains(event.relatedTarget)) zone.classList.remove('drag-over'); });
      zone.addEventListener('drop', (event) => handleDrop(event, direction));
    });
    $$('.direction-button').forEach((button) => button.addEventListener('click', () => setDirection(button.dataset.direction)));
    $('#directionMode').addEventListener('change', (event) => setDirection(event.target.value));
    $$('.range-pill').forEach((button) => button.addEventListener('click', () => setRange(button.dataset.range)));
    $('#applyRange').addEventListener('click', () => {
      const start = parseInputDate($('#rangeStart')), end = parseInputDate($('#rangeEnd'));
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) { showToast('Choose a valid start and end time.'); return; }
      state.customRange = { start, end }; state.rangePreset = 'custom'; state.tablePage = 0; persistNow(); renderDashboard();
    });
    $$('.view-button').forEach((button) => button.addEventListener('click', () => { state.chartView = button.dataset.view; persistNow(); renderDashboard(); }));
    $('#compareMode').addEventListener('change', (event) => {
      state.compareMode = event.target.value;
      if (state.compareMode === 'custom') {
        const range = getRange(), duration = Math.max(1, range.end - range.start);
        state.customCompare = { start: range.start - duration, end: range.start };
      }
      persistNow(); renderDashboard();
    });
    $('#applyCompare').addEventListener('click', () => {
      const start = parseInputDate($('#compareStart')), end = parseInputDate($('#compareEnd'));
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) { showToast('Choose a valid comparison start and end.'); return; }
      state.customCompare = { start, end }; state.compareMode = 'custom'; persistNow(); renderDashboard();
    });
    $('#thresholdApply').addEventListener('click', applyThreshold);
    $('#thresholdTarget').addEventListener('change', applyThreshold);
    $('#thresholdInput').addEventListener('keydown', (event) => { if (event.key === 'Enter') applyThreshold(); });
    $('#tableSearch').addEventListener('input', () => { state.tablePage = 0; renderTable(getRange()); });
    $('#prevPage').addEventListener('click', () => { state.tablePage--; renderTable(getRange()); });
    $('#nextPage').addEventListener('click', () => { state.tablePage++; renderTable(getRange()); });
    $('#linkCards').addEventListener('change', (event) => {
      const input = event.target.closest('[data-capacity]'); if (!input) return;
      const key = input.dataset.capacity, value = Number(input.value);
      if (!input.value || !Number.isFinite(value) || value <= 0) delete state.capacities[key]; else state.capacities[key] = value;
      persistNow(); renderLinkCards(getRange());
    });
    $('#saveWorkspaceButton').addEventListener('click', saveNamedWorkspace);
    $('#loadWorkspaceButton').addEventListener('click', loadNamedWorkspace);
    $('#deleteWorkspaceButton').addEventListener('click', deleteNamedWorkspace);
    $('#workspaceSelect').addEventListener('change', (event) => { $('#loadWorkspaceButton').disabled = !event.target.value; $('#deleteWorkspaceButton').disabled = !event.target.value; });
    $('#themeToggle').addEventListener('click', () => { state.theme = state.theme === 'dark' ? 'light' : 'dark'; persistNow(); syncPreferences(); renderDashboard(); });
    $('#compactToggle').addEventListener('click', () => { state.compact = !state.compact; persistNow(); syncPreferences(); });
    $$('.nav-item').forEach((button) => button.addEventListener('click', () => {
      document.getElementById(button.dataset.scroll)?.scrollIntoView({ behavior: 'smooth' });
      $$('.nav-item').forEach((item) => item.classList.toggle('active', item === button));
    }));
    const showHelp = () => $('#helpModal').classList.remove('hidden'), hideHelp = () => $('#helpModal').classList.add('hidden');
    $('#helpButton').addEventListener('click', showHelp); $('#closeHelp').addEventListener('click', hideHelp); $('#closeHelpFooter').addEventListener('click', hideHelp);
    $('#helpModal').addEventListener('click', (event) => { if (event.target === $('#helpModal')) hideHelp(); });
    window.addEventListener('keydown', (event) => {
      const target = event.target;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      if (event.key === 'Escape') { hideHelp(); return; }
      if (event.key === '?' || (event.shiftKey && event.key === '/')) { showHelp(); event.preventDefault(); return; }
      const key = event.key.toLowerCase();
      const directions = { d: 'download', u: 'upload', c: 'combined', x: 'compare' };
      if (directions[key]) { setDirection(directions[key]); return; }
      const ranges = { '1': '3m', '2': '15m', '3': '1h', '4': '3h', '5': '24h', '6': 'all' };
      if (ranges[key]) setRange(ranges[key]);
    });
    window.addEventListener('resize', () => {
      clearTimeout(window.__lpResize);
      window.__lpResize = setTimeout(() => {
        const range = getRange();
        renderChart(range);
        renderThresholdChart(range);
      }, 120);
    });
  }

  async function initialize() {
    db = await openDatabase();
    const restored = await loadWorkspace();
    if (restored) { restore(restored); persistNow(); }
    const links = workspaceLinks();
    syncSelectedLinks(links);
    migrateCapacities(links);
    setupEvents(); renderDashboard();
    if (!hasData()) showToast('Import a Download or Upload CSV to begin.');
  }

  initialize();
})();
