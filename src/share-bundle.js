"use strict";

const { markdownHeadings } = require("./markdown-headings.js");

const OVERVIEW = /^(整体综述|整体概括|论文概览|摘要|overview)$/;
const DETAILS = /^(论文细节|论文详情|paper details)$/;
const PRIVATE = /随记|读后感|(?:阅读|读书|读后|读论文)(?:笔记|记录|感想)|批注|个人|私有|私人|我的|备忘|备注|内部|未公开|\b(?:personal|private|notes?|todo)\b/i;
const PAPER_SECTIONS = [[OVERVIEW, "整体综述"], [DETAILS, "论文细节"]];

function removePrivateQuotes(content) {
  // Consume a private callout and its blockquote continuations, including nested callouts.
  const result = [];
  let privateDepth = 0, separated = false;
  for (const line of content.split(/\r?\n/)) {
    const quote = line.match(/^\s*((?:>\s*)+)(.*)$/);
    const depth = quote ? (quote[1].match(/>/g) || []).length : 0;
    if (privateDepth && depth >= privateDepth && (!separated || depth > privateDepth)) continue;
    if (privateDepth && !line.trim()) { separated = true; result.push(line); continue; }
    if (privateDepth && !separated && !depth && !/^\s*(?:#{1,6}\s|[-*+]\s|`{3,}|~{3,})/.test(line)) continue;
    privateDepth = 0;
    const title = quote?.[2].match(/^\[!(.*?)\][+-]?\s*(.*)$/);
    const heading = quote?.[2].match(/^#{1,6}\s+(.+)$/);
    if ((title && (/^(?:private|personal|todo)$/i.test(title[1]) || PRIVATE.test(title[2]))) || (heading && PRIVATE.test(heading[1]))) {
      privateDepth = depth;
      separated = false;
      continue;
    }
    result.push(line);
  }
  return result.join("\n");
}

function safeBody(content, sharedNames) {
  return removePrivateQuotes(content)
    .replace(/<!--[^]*?(?:-->|$)|%%[^]*?(?:%%|$)/g, "")
    .replace(/!\[\[[^\]\r\n]+\]\]/g, "")
    .replace(/\[\[([^\]\r\n|]+)(?:\|([^\]\r\n]+))?\]\]/g, (whole, target) => {
      const name = target.split("#")[0].trim().replace(/\.md$/i, "");
      return sharedNames.has(name) ? whole : "（库内引用）";
    })
    .replace(/(!?)\[([^\]\r\n]*)\]\(([^)\r\n]*)\)/g, (whole, image, label, target) => {
      // Keep readable citation text. Strip images and local destinations, which can reveal private paths.
      if (image) return "";
      return /^https?:\/\//i.test(target) ? whole : label ? "（库内引用）" : "";
    })
    .replace(/!?(?:\[[^\]\r\n]*\])\[[^\]\r\n]*\]|^ {0,3}\[[^\]\r\n]+\]:[^\r\n]*$/gm, "")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/^.*file:\/\/[^\r\n]*$/gim, "");
}

function publicSections(text, names, acceptedSections = PAPER_SECTIONS, keepTitles = false) {
  const body = text.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "")
    .replace(/<!--[^]*?(?:-->|$)|%%[^]*?(?:%%|$)/g, "");
  const headings = markdownHeadings(body);
  const sections = new Map();
  for (let index = 0; index < headings.length; index++) {
    const heading = headings[index];
    if (heading.level !== 2 || PRIVATE.test(heading.name)) continue;
    const label = acceptedSections.find(([pattern, , field = "name"]) => pattern.test(heading[field]))?.[1];
    const key = keepTitles ? heading.name : label;
    if (!label || sections.has(key)) continue;
    let end = index + 1;
    let start = heading.contentStart;
    const pieces = [];
    while (end < headings.length && headings[end].level > heading.level) {
      const nested = headings[end];
      end++;
      if (!PRIVATE.test(nested.name)) continue;
      pieces.push(body.slice(start, nested.start));
      while (end < headings.length && headings[end].level > nested.level) end++;
      start = headings[end]?.start ?? body.length;
    }
    pieces.push(body.slice(start, headings[end]?.start ?? body.length));
    const publicText = safeBody(pieces.join(""), names).trim();
    if (publicText) sections.set(key, { heading, publicText });
  }
  return [...sections].map(([label, { heading, publicText }]) => `## ${keepTitles ? heading.title : label}\n\n${publicText}`).join("\n\n");
}

const scalar = value => "'" + String(value ?? "").replace(/[\r\n]+/g, " ").replace(/'/g, "''") + "'";
const list = value => "[" + (value || []).map(scalar).join(", ") + "]";

function sharePaperNote(text, fm, paper, direction, pdfName, names) {
  const fields = ["---", "kind: paper", "title: " + scalar(fm.title || paper.title),
    "year: " + paper.year, "slug: " + scalar(paper.slug), "direction: " + scalar(`[[${direction.basename}]]`),
    "pdf: " + scalar(pdfName), "table_summary: " + scalar(safeBody(fm.summary || "", names)),
    "tags: " + list(fm.tags), "authors: " + list(fm.authors)];
  for (const key of ["doi", "arxiv", "venue", "doc_type", "organization"])
    if (fm[key]) fields.push(key + ": " + scalar(fm[key]));
  fields.push("---", "");
  const source = pdfName ? `> [!note] 📄 原文 PDF：[[${pdfName}|打开原文]]` : "";
  return fields.join("\n") + "\n" + [source, publicSections(text, names)].filter(Boolean).join("\n\n") + "\n";
}

module.exports = { sharePaperNote, safeBody, publicSections };
