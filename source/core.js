(function (root) {
  'use strict';

  const COLORS = ['#57e3a3', '#ffa871', '#a88bfa', '#61b9ff', '#ff717d', '#e4cf6e', '#5fd3d8', '#f18ccc'];

  function parseCsv(text, delimiter) {
    const input = String(text ?? '').replace(/^\uFEFF/, '');
    if (!delimiter) {
      const first = input.split(/\r?\n/, 1)[0] || '';
      const counts = [',', '\t', ';'].map((candidate) => {
        let count = 0, quoted = false;
        for (let i = 0; i < first.length; i++) {
          if (first[i] === '"' && first[i + 1] === '"' && quoted) i++;
          else if (first[i] === '"') quoted = !quoted;
          else if (first[i] === candidate && !quoted) count++;
        }
        return { candidate, count };
      }).sort((a, b) => b.count - a.count);
      delimiter = counts[0].count ? counts[0].candidate : ',';
    }
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < input.length; i++) {
      const ch = input[i];
      if (quoted) {
        if (ch === '"' && input[i + 1] === '"') { field += '"'; i++; }
        else if (ch === '"') quoted = false;
        else field += ch;
      } else if (ch === '"' && field.length === 0) quoted = true;
      else if (ch === delimiter) { row.push(field); field = ''; }
      else if (ch === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
      else field += ch;
    }
    row.push(field.replace(/\r$/, ''));
    if (row.some((cell) => cell.trim()) || rows.length === 0) rows.push(row);
    return rows.filter((cells) => cells.some((cell) => String(cell).trim() !== ''));
  }

  function parseTimestamp(value) {
    let text = String(value ?? '').trim().replace(/^\uFEFF/, '');
    if (!text) return NaN;
    if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(text)) text = text.replace(/\s+/, 'T');
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? parsed : NaN;
  }

  function parseRate(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return { bps: null, valid: false, bare: false };
    const match = raw.match(/^([+-]?(?:\d+(?:[.,]\d+)*|[.,]\d+))\s*([kKmMgGtT]?)\s*(bits?|bytes?|[bB])?\s*(?:\/\s*s|ps)?$/i);
    if (!match) return { bps: null, valid: false, bare: false };
    let digits = match[1];
    if (digits.includes(',') && digits.includes('.')) digits = digits.replace(/,/g, '');
    else if (digits.includes(',')) digits = /,\d{1,2}$/.test(digits) ? digits.replace(',', '.') : digits.replace(/,/g, '');
    const number = Number(digits);
    if (!Number.isFinite(number) || number < 0) return { bps: null, valid: false, bare: false };
    const prefix = (match[2] || '').toLowerCase();
    const scale = { '': 1, k: 1e3, m: 1e6, g: 1e9, t: 1e12 }[prefix];
    const unit = match[3] || '';
    const bytes = /^bytes?$/i.test(unit) || unit === 'B';
    return { bps: number * scale * (bytes ? 8 : 1), valid: true, bare: !match[2] && !unit };
  }

  function normalizeName(value) {
    return String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase().replace(/[^a-z0-9]+/g, '');
  }

  function buildDataset(csvText, sourceName) {
    const matrix = parseCsv(csvText);
    if (matrix.length < 2) throw new Error('This CSV needs a header row and at least one data row.');
    const headers = matrix[0].map((value) => String(value ?? '').replace(/^\uFEFF/, '').trim());
    const timeCol = headers.findIndex((name) => /^(time|timestamp|date.?time|datetime|date)$/i.test(name));
    const timeIndex = timeCol >= 0 ? timeCol : 0;
    const columns = headers.map((name, index) => ({ name, index })).filter((column) => column.index !== timeIndex && column.name);
    if (!columns.length) throw new Error('No link columns found. Keep one timestamp column and at least one link-rate column.');
    const keyCounts = {};
    columns.forEach(({ name }) => {
      const key = normalizeName(name);
      keyCounts[key] = (keyCounts[key] || 0) + 1;
    });
    const keySeen = {};
    const links = columns.map(({ name }, index) => {
      const key = normalizeName(name);
      keySeen[key] = (keySeen[key] || 0) + 1;
      const label = keyCounts[key] > 1 ? `${name} (${keySeen[key]})` : name;
      return { name: label, originalName: name, key, color: COLORS[index % COLORS.length] };
    });
    const rows = [];
    let invalidTimes = 0, invalidRates = 0, bareRates = 0;
    for (let r = 1; r < matrix.length; r++) {
      const cells = matrix[r];
      const originalTimestamp = String(cells[timeIndex] ?? '').trim();
      const t = parseTimestamp(originalTimestamp);
      if (!Number.isFinite(t)) { invalidTimes++; continue; }
      const raw = columns.map(({ index }) => String(cells[index] ?? '').trim());
      const parsed = raw.map(parseRate);
      parsed.forEach((item, i) => {
        if (item.bare) bareRates++;
        else if (!item.valid && raw[i]) invalidRates++;
      });
      const values = parsed.map((item) => item.valid ? item.bps : null);
      rows.push({ t, timestamp: originalTimestamp, raw, values, combined: sumFinite(values) });
    }
    if (!rows.length) throw new Error('No usable timestamps were found. Check the date/time column format.');
    rows.sort((a, b) => a.t - b.t);
    const uniqueTimes = [...new Set(rows.map((row) => row.t))];
    const intervals = uniqueTimes.slice(1).map((time, i) => time - uniqueTimes[i]).filter((value) => value > 0).sort((a, b) => a - b);
    return {
      id: 'dataset', sourceName: sourceName || 'Imported CSV', links, rows,
      minTime: rows[0].t, maxTime: rows[rows.length - 1].t,
      medianInterval: intervals.length ? intervals[Math.floor(intervals.length / 2)] : null,
      invalidTimes, invalidRates, bareRates, importedAt: new Date().toISOString()
    };
  }

  function sumFinite(values) {
    const present = values.filter(Number.isFinite);
    return present.length ? present.reduce((total, value) => total + value, 0) : null;
  }

  function linkMatches(download, upload) {
    const matches = [];
    const usedUpload = new Set();
    (download?.links || []).forEach((link, downloadIndex) => {
      const uploadIndex = (upload?.links || []).findIndex((other, index) => !usedUpload.has(index) && other.key === link.key);
      if (uploadIndex >= 0) usedUpload.add(uploadIndex);
      matches.push({
        id: `dl:${downloadIndex}`,
        key: link.key || normalizeName(link.name),
        name: link.name,
        downloadName: link.name,
        uploadName: uploadIndex >= 0 ? upload.links[uploadIndex].name : null,
        downloadIndex,
        uploadIndex,
        matched: uploadIndex >= 0
      });
    });
    (upload?.links || []).forEach((link, uploadIndex) => {
      if (!usedUpload.has(uploadIndex)) {
        matches.push({
          id: `ul:${uploadIndex}`,
          key: link.key || normalizeName(link.name),
          name: link.name,
          downloadName: null,
          uploadName: link.name,
          downloadIndex: -1,
          uploadIndex,
          matched: false
        });
      }
    });
    return matches.map((link, index) => ({ ...link, color: COLORS[index % COLORS.length] }));
  }

  function lowerBound(rows, time) {
    let low = 0, high = rows.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (rows[middle].t < time) low = middle + 1; else high = middle;
    }
    return low;
  }

  function groupValue(rows, start, end, index) {
    const values = [];
    for (let i = start; i < end; i++) {
      const value = index < 0 ? rows[i].combined : rows[i].values[index];
      if (Number.isFinite(value)) values.push(value);
    }
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  }

  function interpolateAt(dataset, index, time) {
    if (!dataset?.rows?.length || time < dataset.minTime || time > dataset.maxTime) return null;
    const rows = dataset.rows;
    const at = lowerBound(rows, time);
    if (at < rows.length && rows[at].t === time) {
      let end = at + 1;
      while (end < rows.length && rows[end].t === time) end++;
      return groupValue(rows, at, end, index);
    }
    if (at === 0 || at === rows.length) return null;
    const prevTime = rows[at - 1].t;
    let prevStart = at - 1;
    while (prevStart > 0 && rows[prevStart - 1].t === prevTime) prevStart--;
    const nextTime = rows[at].t;
    let nextEnd = at + 1;
    while (nextEnd < rows.length && rows[nextEnd].t === nextTime) nextEnd++;
    const v0 = groupValue(rows, prevStart, at, index);
    const v1 = groupValue(rows, at, nextEnd, index);
    if (!Number.isFinite(v0) || !Number.isFinite(v1) || nextTime <= prevTime) return null;
    const fraction = (time - prevTime) / (nextTime - prevTime);
    return v0 + (v1 - v0) * fraction;
  }

  function exactRow(dataset, time) {
    if (!dataset?.rows?.length) return null;
    const at = lowerBound(dataset.rows, time);
    if (at >= dataset.rows.length || dataset.rows[at].t !== time) return null;
    let end = at + 1;
    while (end < dataset.rows.length && dataset.rows[end].t === time) end++;
    return dataset.rows[end - 1];
  }

  function makeTimeline(download, upload, links) {
    const times = [...new Set([...(download?.rows || []).map((row) => row.t), ...(upload?.rows || []).map((row) => row.t)])].sort((a, b) => a - b);
    const hasPair = Boolean(download?.rows?.length && upload?.rows?.length);
    const commonStart = hasPair ? Math.max(download.minTime, upload.minTime) : -Infinity;
    const commonEnd = hasPair ? Math.min(download.maxTime, upload.maxTime) : Infinity;
    return times.map((t) => {
      const downLinks = links.map((link) => link.downloadIndex >= 0 ? interpolateAt(download, link.downloadIndex, t) : null);
      const upLinks = links.map((link) => link.uploadIndex >= 0 ? interpolateAt(upload, link.uploadIndex, t) : null);
      const combinedLinks = downLinks.map((value, index) => {
        const other = upLinks[index];
        if (hasPair && t >= commonStart && t <= commonEnd && links[index].matched) {
          return Number.isFinite(value) && Number.isFinite(other) ? value + other : null;
        }
        if (hasPair && links[index].matched) return null;
        return Number.isFinite(value) && Number.isFinite(other) ? value + other : Number.isFinite(value) ? value : other;
      });
      const downSource = exactRow(download, t), upSource = exactRow(upload, t);
      const combinedComplete = !hasPair || (t >= commonStart && t <= commonEnd);
      return {
        t, timestamp: downSource?.timestamp || upSource?.timestamp || new Date(t).toISOString(),
        downloadTimestamp: downSource?.timestamp || '', uploadTimestamp: upSource?.timestamp || '',
        downLinks, upLinks, combinedLinks, combinedComplete,
        downTotal: sumFinite(downLinks), upTotal: sumFinite(upLinks), combinedTotal: combinedComplete ? sumFinite(combinedLinks) : null,
        downRaw: downSource?.raw || null, upRaw: upSource?.raw || null,
        downExact: Boolean(downSource), upExact: Boolean(upSource)
      };
    });
  }

  function nativeTimeline(dataset, direction) {
    if (!dataset) return [];
    return dataset.rows.map((row) => ({
      t: row.t, timestamp: row.timestamp,
      downLinks: direction === 'download' ? row.values : row.values.map(() => null),
      upLinks: direction === 'upload' ? row.values : row.values.map(() => null),
      combinedLinks: row.values, downTotal: direction === 'download' ? row.combined : null,
      upTotal: direction === 'upload' ? row.combined : null, combinedTotal: row.combined,
      downRaw: direction === 'download' ? row.raw : null, upRaw: direction === 'upload' ? row.raw : null,
      downExact: direction === 'download', upExact: direction === 'upload'
    }));
  }

  function integrateRows(rows, accessor, start, end) {
    if (!rows || rows.length < 2 || !(end > start)) return 0;
    const left = Math.max(start, rows[0].t), right = Math.min(end, rows[rows.length - 1].t);
    if (!(right > left)) return 0;
    let bits = 0;
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1], b = rows[i];
      if (b.t <= left) continue;
      if (a.t >= right) break;
      if (b.t <= a.t) continue;
      const v0 = accessor(a), v1 = accessor(b);
      if (!Number.isFinite(v0) || !Number.isFinite(v1)) continue;
      const segmentStart = Math.max(left, a.t), segmentEnd = Math.min(right, b.t);
      if (!(segmentEnd > segmentStart)) continue;
      const duration = b.t - a.t;
      const startRate = v0 + (v1 - v0) * ((segmentStart - a.t) / duration);
      const endRate = v0 + (v1 - v0) * ((segmentEnd - a.t) / duration);
      bits += ((startRate + endRate) / 2) * ((segmentEnd - segmentStart) / 1000);
    }
    return bits;
  }

  function coverageIntervals(rows, accessor, start, end) {
    const intervals = [];
    for (let i = 1; i < (rows?.length || 0); i++) {
      const a = rows[i - 1], b = rows[i];
      if (b.t <= a.t || b.t <= start || a.t >= end) continue;
      if (!Number.isFinite(accessor(a)) || !Number.isFinite(accessor(b))) continue;
      const left = Math.max(a.t, start), right = Math.min(b.t, end);
      if (right > left) intervals.push([left, right]);
    }
    return mergeIntervals(intervals);
  }

  function mergeIntervals(intervals) {
    const sorted = intervals.filter((item) => item[1] > item[0]).sort((a, b) => a[0] - b[0]);
    const merged = [];
    sorted.forEach(([start, end]) => {
      const last = merged[merged.length - 1];
      if (last && start <= last[1]) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    });
    return merged;
  }

  function percentile(values, p) {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!sorted.length) return 0;
    const position = (sorted.length - 1) * p;
    const low = Math.floor(position), high = Math.ceil(position);
    return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
  }

  function statsForDataset(dataset, index, start, end) {
    if (!dataset?.rows?.length) return emptyStats();
    const accessor = (row) => index < 0 ? row.combined : row.values[index];
    const rows = dataset.rows.filter((row) => row.t >= start && row.t <= end);
    const usageBits = integrateRows(dataset.rows, accessor, start, end);
    const coverage = coverageIntervals(dataset.rows, accessor, start, end).reduce((sum, interval) => sum + interval[1] - interval[0], 0);
    const rates = rows.map(accessor).filter(Number.isFinite);
    return {
      usageBits, avgBps: coverage ? usageBits / (coverage / 1000) : 0,
      peakBps: rates.length ? Math.max(...rates) : 0, p95Bps: percentile(rates, .95),
      coverageSeconds: coverage / 1000, rows
    };
  }

  function statsCombined(download, upload, links, start, end) {
    const downloadStats = statsForDataset(download, -1, start, end);
    const uploadStats = statsForDataset(upload, -1, start, end);
    const timeline = makeTimeline(download, upload, links).filter((row) => row.t >= start && row.t <= end);
    const coverage = mergeIntervals([
      ...coverageIntervals(download?.rows || [], (row) => row.combined, start, end),
      ...coverageIntervals(upload?.rows || [], (row) => row.combined, start, end)
    ]).reduce((sum, interval) => sum + interval[1] - interval[0], 0);
    const rates = timeline.map((row) => row.combinedTotal).filter(Number.isFinite);
    const usageBits = downloadStats.usageBits + uploadStats.usageBits;
    return {
      usageBits, downloadBits: downloadStats.usageBits, uploadBits: uploadStats.usageBits,
      avgBps: coverage ? usageBits / (coverage / 1000) : 0,
      peakBps: rates.length ? Math.max(...rates) : 0, p95Bps: percentile(rates, .95),
      coverageSeconds: coverage / 1000, rows: timeline,
      download: downloadStats, upload: uploadStats
    };
  }

  function emptyStats() { return { usageBits: 0, avgBps: 0, peakBps: 0, p95Bps: 0, coverageSeconds: 0, rows: [] }; }

  function thresholdUsage(rows, accessor, thresholdBps, start, end) {
    if (!Number.isFinite(thresholdBps) || thresholdBps < 0) {
      return { intervals: [], volumeBits: 0, excessBits: 0, peakAboveBps: 0, peakExcessBps: 0 };
    }
    const intervals = [];
    let volumeBits = 0, excessBits = 0, peakAboveBps = 0;
    for (let i = 1; i < (rows?.length || 0); i++) {
      const a = rows[i - 1], b = rows[i];
      if (b.t <= a.t || b.t <= start || a.t >= end) continue;
      const v0 = accessor(a), v1 = accessor(b);
      if (!Number.isFinite(v0) || !Number.isFinite(v1)) continue;
      const left = Math.max(a.t, start), right = Math.min(b.t, end);
      if (!(right > left)) continue;
      const duration = b.t - a.t;
      const r0 = v0 + (v1 - v0) * ((left - a.t) / duration);
      const r1 = v0 + (v1 - v0) * ((right - a.t) / duration);
      const above0 = r0 > thresholdBps, above1 = r1 > thresholdBps;
      if (!above0 && !above1) continue;
      let intervalStart = left, intervalEnd = right, startRate = r0, endRate = r1;
      if (above0 !== above1) {
        const fraction = (thresholdBps - r0) / (r1 - r0);
        const crossing = left + fraction * (right - left);
        if (above0) { intervalEnd = crossing; endRate = thresholdBps; }
        else { intervalStart = crossing; startRate = thresholdBps; }
      }
      if (!(intervalEnd > intervalStart)) continue;
      const seconds = (intervalEnd - intervalStart) / 1000;
      const fullBits = ((startRate + endRate) / 2) * seconds;
      const excessStart = Math.max(0, startRate - thresholdBps);
      const excessEnd = Math.max(0, endRate - thresholdBps);
      const overBits = ((excessStart + excessEnd) / 2) * seconds;
      const last = intervals[intervals.length - 1];
      if (last && Math.abs(last.end - intervalStart) < 0.01) {
        last.end = intervalEnd;
        last.volumeBits += fullBits;
        last.excessBits += overBits;
      } else {
        intervals.push({ start: intervalStart, end: intervalEnd, volumeBits: fullBits, excessBits: overBits });
      }
      volumeBits += fullBits;
      excessBits += overBits;
      peakAboveBps = Math.max(peakAboveBps, r0 > thresholdBps ? r0 : 0, r1 > thresholdBps ? r1 : 0);
    }
    return {
      intervals,
      volumeBits,
      excessBits,
      peakAboveBps,
      peakExcessBps: Math.max(0, peakAboveBps - thresholdBps)
    };
  }

  const api = {
    parseCsv, parseTimestamp, parseRate, normalizeName, buildDataset, linkMatches,
    interpolateAt, exactRow, makeTimeline, nativeTimeline, integrateRows,
    coverageIntervals, statsForDataset, statsCombined, percentile, thresholdUsage, sumFinite
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LinkPulseCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
