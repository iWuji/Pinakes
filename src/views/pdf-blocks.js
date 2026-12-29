"use strict";

// Work in rendered pixels until the last step: both the gaps and the type
// size change with zoom. Ignore PDF.js wrappers, rotated margin labels and
// empty layout spans, which do not represent horizontal text.
function textRows(layer, box) {
  const fragments = [];
  for (const span of layer.querySelectorAll("span")) {
    const text = span.textContent;
    if (!text?.trim() || span.childElementCount || /rotate\(/.test(span.style?.transform)) continue;
    const rect = span.getBoundingClientRect();
    const x = Math.max(0, rect.left - box.left), y = Math.max(0, rect.top - box.top);
    const right = Math.min(box.width, rect.left - box.left + rect.width);
    const bottom = Math.min(box.height, rect.top - box.top + rect.height);
    if (right > x && bottom > y) fragments.push({ x, y, right, bottom, text, size: bottom - y });
  }
  const rows = [];
  const center = item => (item.y + item.bottom) / 2;
  for (const part of fragments.sort((a, b) => center(a) - center(b))) {
    const row = rows.at(-1);
    if (row && center(part) - center(row[0]) < .44 * Math.max(part.size, row[0].size)) row.push(part);
    else rows.push([part]);
  }
  // Keep both columns independent, even if the PDF lists their spans interleaved.
  const lines = [];
  for (const row of rows) {
    let line;
    for (const part of row.sort((a, b) => a.x - b.x)) {
      const gap = line && part.x - line.right;
      if (!line || gap > line.size * .85) {
        if (line) line.limit = part.x;
        line = { ...part, limit: box.width };
        lines.push(line);
      } else {
        const smallCap = part.size < line.size * .95 && /\b[A-Z]$/.test(line.text) && /^[A-Z]{2}/.test(part.text);
        if (gap > line.size * .11 && !smallCap && !(part.size < line.size * .82 && gap < line.size * .5)) line.text += " ";
        line.text += part.text;
        line.right = Math.max(line.right, part.right);
        line.bottom = Math.max(line.bottom, part.bottom);
        line.y = Math.min(line.y, part.y);
        line.size = Math.max(line.size, part.size);
      }
    }
  }
  return lines;
}

function isProse(text) {
  if (/^(?:(?:fig(?:ure)?\.?|table|algorithm|图|表)\s*\d+\s*[:.：]|arxiv:|https?:\/\/)|\S+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text)) return false;
  if (/^(?:preprint$|[∗*]\s*Corresponding author|\d+\s+[A-Z].*(?:University|Institute|Laboratory|Academy|Administration)\b)/i.test(text)) return false;
  if (/^(?:\p{Lu}\p{L}+ ){1,3}\p{Lu}\p{L}+[\d∗*, ]+$/u.test(text)) return false;
  const letters = text.match(/\p{L}/gu)?.length || 0;
  return (letters >= 4 || /\p{Script=Han}{2,}/u.test(text)) && (letters > 30 || letters > text.replace(/\s/g, "").length * .55) &&
    (!/[=∑∫∏∇∈≤≥→≈]/u.test(text) || letters > 40) && !/(?:\d+\.\d+\s+){2}/.test(text);
}

const heading = /^(?:\d+(?:\.\d+)*\.?\s+\p{Lu}|abstract$|references$|introduction$|conclusions?$|摘要$|引言$|参考文献$)/iu;

function continues(group, line) {
  const last = group.lines.at(-1);
  const size = group.size;
  const step = line.y - last.y;
  if (step < size * .65 || step > size * 1.55 || Math.abs(line.size - size) > size * .15) return false;
  if (line.right > group.limit || group.right > line.limit) return false;
  if (heading.test(line.text) || heading.test(last.text)) return false;
  if (Math.abs(line.x - last.x) > size * .65) {
    // The first line of a paragraph can be indented.
    if (group.lines.length !== 1 || line.x >= last.x || last.x - line.x > size * 2.2) return false;
  }
  return last.right >= group.right - size * 1.6 || !/[.!?。！？]$/.test(last.text);
}

function extractBlocks(layer) {
  const box = layer.getBoundingClientRect();
  if (!(box.width && box.height)) return [];
  const groups = [];
  for (const line of textRows(layer, box)) {
    line.text = line.text.trim().replace(/\s+/g, " ");
    if (!isProse(line.text)) continue;
    const group = groups.findLast(item => continues(item, line));
    if (!group) {
      groups.push({ ...line, lines: [line] });
      continue;
    }
    const join = /[a-z][-\u00ad]$/.test(group.text) && /^[a-z]/.test(line.text);
    const space = /\p{Script=Han}$/u.test(group.text) && /^\p{Script=Han}/u.test(line.text) ? "" : " ";
    group.text = (join ? group.text.slice(0, -1) : group.text + space) + line.text;
    group.lines.push(line);
    group.x = Math.min(group.x, line.x);
    group.right = Math.max(group.right, line.right);
    group.bottom = line.bottom;
    group.limit = Math.min(group.limit, line.limit);
  }
  const relative = r => ({
    x: r.x / box.width, y: r.y / box.height,
    w: (r.right - r.x) / box.width, h: (r.bottom - r.y) / box.height,
  });
  return groups.map(g => ({
    text: g.text, ...relative(g), rects: g.lines.map(relative), font: g.size / box.height,
  }));
}

module.exports = { extractBlocks };
