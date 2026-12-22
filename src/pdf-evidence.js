"use strict";

function pdfEvidence(markdown) {
  const references = [];
  const seen = new Set();
  const body = markdown.replace(/<!--[\s\S]*?-->|%%[\s\S]*?%%/g, "");
  let fence;
  for (const line of body.split(/\r?\n/u)) {
    const delimiter = /^ {0,3}(`{3,}|~{3,})(.*)$/u.exec(line);
    if (fence) {
      if (delimiter && delimiter[1][0] === fence[0] && delimiter[1].length >= fence.length && !delimiter[2].trim()) fence = null;
      continue;
    }
    if (delimiter) { fence = delimiter[1]; continue; }
    const prose = line.replace(/(`+).*?\1/gu, "");
    for (const match of prose.matchAll(/(?<!\\)\[\[([^#|\]\[]+\.pdf#page=([1-9]\d*)(?:&[^|\]\[]*)?)(?:\|([^\]\[]+))?\]\]/giu)) {
      const [, target, page, alias] = match;
      const label = alias?.trim() || `原文第 ${page} 页`;
      const key = `${target}|${label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      references.push({ target, page, label });
    }
  }
  return references;
}

module.exports = { pdfEvidence };
