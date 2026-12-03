'use strict';

const assert = require('node:assert/strict');
const C = require('./core.js');

const start = Date.parse('2026-01-01T00:00:00Z');
const csv = (rows) => rows.join('\n');
const download = C.buildDataset(csv([
  'Timestamp,North Link,Download-only',
  '2026-01-01T00:00:00Z,1 Mbps,100 kbps',
  '2026-01-01T00:00:10Z,3 Mbps,300 kbps'
]), 'download.csv');
const upload = C.buildDataset(csv([
  'DateTime,north-link,Upload-only',
  '2026-01-01T00:00:05Z,2 Mbps,500 kbps',
  '2026-01-01T00:00:15Z,4 Mbps,700 kbps'
]), 'upload.csv');
const duplicateSamples = C.buildDataset(csv([
  'Timestamp,Link',
  '2026-01-01T00:00:00Z,10 Mbps',
  '2026-01-01T00:00:00Z,12 Mbps',
  '2026-01-01T00:00:10Z,14 Mbps'
]), 'duplicates.csv');
assert.equal(duplicateSamples.rows.length, 3, 'all raw duplicate-timestamp samples remain in the dataset');
assert.equal(duplicateSamples.rows[0].raw[0], '10 Mbps');
assert.equal(duplicateSamples.rows[1].raw[0], '12 Mbps');

assert.equal(C.parseCsv('a,b\n"x,y","a""b"')[1][0], 'x,y');
assert.equal(C.parseRate('1.5 MB/s').bps, 12_000_000);
assert.equal(C.normalizeName('Nórth_Link'), 'northlink');
const links = C.linkMatches(download, upload);
assert.equal(links.find((link) => link.name === 'North Link').matched, true);
assert.ok(links.some((link) => link.name === 'Download-only' && !link.matched));
assert.ok(links.some((link) => link.name === 'Upload-only' && !link.matched));
assert.equal(C.interpolateAt(download, 0, start + 5000), 2_000_000);
assert.equal(C.interpolateAt(download, 0, start - 1), null);

const merged = C.makeTimeline(download, upload, links);
assert.deepEqual(merged.map((row) => row.t), [start, start + 5000, start + 10000, start + 15000]);
assert.equal(merged[0].timestamp, '2026-01-01T00:00:00Z');
assert.equal(merged[0].combinedTotal, null, 'aggregate Combined is null outside shared coverage');
assert.equal(merged[1].combinedTotal, 4_700_000, 'matched and one-sided direction values sum inside shared coverage');
assert.equal(merged[1].combinedLinks[links.findIndex((link) => link.name === 'North Link')], 4_000_000);
assert.equal(merged[0].combinedLinks[links.findIndex((link) => link.name === 'North Link')], null, 'matched link is not extrapolated outside shared coverage');
assert.equal(merged[0].combinedLinks[links.findIndex((link) => link.name === 'Download-only')], 100_000, 'unmatched links remain visible on their own coverage');
assert.equal(merged[3].combinedTotal, null);
assert.equal(merged[3].downloadTimestamp, '');
assert.equal(merged[3].uploadTimestamp, '2026-01-01T00:00:15Z');

const downloadStats = C.statsForDataset(download, -1, start, start + 10_000);
const uploadStats = C.statsForDataset(upload, -1, start + 5000, start + 15_000);
assert.equal(downloadStats.usageBits, 22_000_000);
assert.equal(uploadStats.usageBits, 36_000_000);
const combinedStats = C.statsCombined(download, upload, links, start, start + 15_000);
assert.equal(combinedStats.usageBits, 58_000_000, 'combined consumption adds each direction over its independent coverage');
assert.equal(combinedStats.rows[0].combinedTotal, null);

const thresholdRows = [
  { t: start, rate: 0 },
  { t: start + 10_000, rate: 20 },
  { t: start + 20_000, rate: 0 }
];
const threshold = C.thresholdUsage(thresholdRows, (row) => row.rate, 10, start, start + 20_000);
assert.equal(threshold.intervals.length, 1);
assert.equal(threshold.intervals[0].start, start + 5000);
assert.equal(threshold.intervals[0].end, start + 15_000);
assert.equal(threshold.volumeBits, 150, 'volume integrates full rate only for time spent above threshold');
const split = C.thresholdUsage([
  { t: start, rate: 0 }, { t: start + 5000, rate: 20 }, { t: start + 10_000, rate: null },
  { t: start + 15_000, rate: 20 }, { t: start + 20_000, rate: 0 }
], (row) => row.rate, 10, start, start + 20_000);
assert.equal(split.intervals.length, 2, 'breach intervals do not bridge missing coverage');

console.log('core tests passed');
