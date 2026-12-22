'use strict';

const timestamp = /^\[(\d+):([0-5]\d)(?:[.:](\d{1,3}))?\]/;

function parseLrc(rawLrc) {
  const offset = Number(/^\s*\[offset:\s*([+-]?\d+)\s*\]/im.exec(rawLrc)?.[1]) || 0;
  const entries = new Map();
  for (let line of rawLrc.split(/\r\n|\r|\n/)) {
    line = line.trim();
    const starts = [];
    for (let match; (match = timestamp.exec(line));) {
      const [, minutes, seconds, fraction = ''] = match;
      const time = 60000 * Number(minutes) + 1000 * Number(seconds) + Number(fraction.padEnd(3, '0')) - offset;
      if (Number.isSafeInteger(time)) starts.push(time);
      line = line.slice(match[0].length).trimStart();
    }
    for (const start of starts) {
      if (!entries.get(start)) entries.set(start, line);
    }
  }
  // 有时间戳的空行可在间奏时清空当前歌词。
  const lines = [...entries].sort(([a], [b]) => a - b).map(([start, text]) => ({start, text}));
  return lines.some(line => line.text) ? lines : [];
}

function lineAt(lines, seconds) {
  const time = Math.round(seconds * 1000);
  let lo = 0, hi = lines.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (lines[mid].start <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

module.exports = {parseLrc, lineAt};
