"use strict";

function markdownHeadings(body, offset = 0) {
  const headings = [];
  let fence = null;
  let previous = null;
  for (const line of body.matchAll(/[^\n]*(?:\n|$)/g)) {
    if (!line[0]) continue;
    const value = line[0].replace(/\r?\n$/, "");
    if (fence) {
      const close = value.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      previous = null;
      continue;
    }
    const opening = value.match(/^ {0,3}(`{3,}|~{3,})/);
    if (opening) { fence = opening[1]; previous = null; continue; }
    const heading = value.match(/^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*$/);
    const underline = value.match(/^ {0,3}(=+|-+)[ \t]*$/);
    const setext = !heading && underline && previous;
    if (!heading && !setext) {
      previous = /^ {0,3}[^\s#>|*+~`=-]/.test(value) ? { title: value.trim(), index: line.index } : null;
      continue;
    }
    const title = heading ? heading[2].replace(/[ \t]+#+[ \t]*$/, "") : previous.title;
    const name = title.replace(/\*\*|__/g, "").replace(/^(?:\d+[.、．)]|[一二三四五六七八九十]+[、.．])[ \t]*/, "").trim().toLowerCase();
    headings.push({ name, title, level: heading ? heading[1].length : underline[1][0] === "=" ? 1 : 2,
      start: offset + (heading ? line.index : previous.index), contentStart: offset + line.index + line[0].length });
    previous = null;
  }
  return headings;
}

module.exports = { markdownHeadings };
