"use strict";

const { yamlValue } = require("./frontmatter.js");

let _zlib = null;
try { _zlib = require("zlib"); } catch (e) { /* 非桌面环境 */ }

function decodePdfString(raw) {
  if (!raw) return "";
  let s = String(raw);
  if (s.startsWith("(") && s.endsWith(")")) s = s.slice(1, -1);
  if (s.startsWith("þÿ")) {
    let out = "";
    for (let i = 2; i + 1 < s.length; i += 2) {
      out += String.fromCharCode((s.charCodeAt(i) << 8) | s.charCodeAt(i + 1));
    }
    return out.replace(/\u0000/g, "");
  }
  const hex = s.match(/^<([0-9A-Fa-f\s]+)>$/);
  if (hex) {
    const bytes = hex[1].replace(/\s+/g, "");
    let out = "";
    for (let i = 0; i + 4 <= bytes.length; i += 4) {
      out += String.fromCharCode(parseInt(bytes.slice(i, i + 4), 16));
    }
    return out.replace(/^﻿/, "");
  }
  return s
    .replace(/\\([nrtbf()\\])/g, (_m, c) => ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" }[c]))
    .replace(/\\([0-7]{1,3})/g, (_m, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function readPdfMetaStrings(buf) {
  const bytes = new Uint8Array(buf);
  const toLatin = (u8) => {
    let out = "";
    for (let i = 0; i < u8.length; i += 0x8000) {
      out += String.fromCharCode.apply(null, u8.subarray(i, Math.min(i + 0x8000, u8.length)));
    }
    return out;
  };
  const headStr = toLatin(bytes.subarray(0, Math.min(bytes.length, 2 * 1024 * 1024)));
  const tailStr = bytes.length > 2 * 1024 * 1024
    ? toLatin(bytes.subarray(Math.max(0, bytes.length - 512 * 1024)))
    : "";
  const sources = tailStr ? [headStr, tailStr] : [headStr];

  const valueAt = (hay, pos) => {
    let i = pos;
    while (i < hay.length && /\s/.test(hay[i])) i++;
    if (hay[i] === "(") {
      let out = "", depth = 1, j = i + 1;
      const limit = Math.min(hay.length, j + 4000);
      for (; j < limit; j++) {
        const c = hay[j];
        if (c === "\\") { out += hay[j + 1] || ""; j++; continue; }
        if (c === "(") { depth++; out += c; continue; }
        if (c === ")") { depth--; if (!depth) break; out += c; continue; }
        out += c;
      }
      return decodePdfString("(" + out + ")");
    }
    if (hay[i] === "<") {
      const j = hay.indexOf(">", i + 1);
      if (j > i && j - i < 4000) return decodePdfString(hay.slice(i, j + 1));
    }
    return "";
  };

  const grabInfo = (key) => {
    for (const hay of sources) {
      let i = hay.indexOf("/" + key);
      while (i >= 0) {
        const v = valueAt(hay, i + key.length + 1);
        if (v.trim()) return v.trim();
        i = hay.indexOf("/" + key, i + 1);
      }
    }
    return "";
  };

  const meta = { title: grabInfo("Title"), author: grabInfo("Author"), arxivId: "" };
  for (const hay of sources) {
    const date = hay.match(/<prism:(?:publicationDate|coverDate)>\s*((?:19|20)\d{2})(?=[-<])/i);
    if (date) { meta.year = date[1]; break; }
  }

  if (!meta.title || !meta.author) {
    for (const hay of sources) {
      const tag = hay.indexOf("<dc:title>");
      if (!meta.title && tag >= 0) {
        const li = hay.indexOf("<rdf:li", tag);
        const gt = li >= 0 ? hay.indexOf(">", li) : -1;
        const close = gt >= 0 ? hay.indexOf("</rdf:li>", gt) : -1;
        if (gt > 0 && close > gt) meta.title = decodePdfString(hay.slice(gt + 1, Math.min(close, gt + 2000))).trim();
      }
      if (!meta.author) {
        const ctag = hay.indexOf("<dc:creator>");
        if (ctag >= 0) {
          const names = [];
          let cur = ctag;
          for (let k = 0; k < 8; k++) {
            const li = hay.indexOf("<rdf:li", cur);
            if (li < 0) break;
            const gt = hay.indexOf(">", li);
            const close = gt >= 0 ? hay.indexOf("</rdf:li>", gt) : -1;
            if (gt < 0 || close < 0 || close > gt + 500) break;
            const v = decodePdfString(hay.slice(gt + 1, close)).trim();
            if (v) names.push(v);
            cur = close + 8;
          }
          if (names.length) meta.author = names.slice(0, 6).join(", ");
        }
      }
    }
  }

  for (const hay of sources) {
    const arx = hay.match(/arXiv[:\s]*(\d{4}\.\d{4,5})(?:v\d+)?/i);
    if (arx) { meta.arxivId = arx[1]; break; }
  }
  return meta;
}

function extractPdfText(buf) {
  if (!_zlib) return "";
  const full = Buffer.from(buf);
  const slice = full.length > 6 * 1024 * 1024 ? full.subarray(0, 6 * 1024 * 1024) : full;
  const latin = slice.toString("latin1");
  const pieces = [];
  const deadline = Date.now() + 150;
  let pos = 0, taken = 0;

  while (taken < 20 && Date.now() < deadline) {
    const m = latin.indexOf("stream", pos);
    if (m < 0) break;
    let start = m + 6;
    if (latin[start] === "\r") start++;
    if (latin[start] === "\n") start++;
    const end = latin.indexOf("endstream", start);
    if (end < 0) break;
    pos = end + 9;
    const dict = latin.slice(Math.max(0, m - 600), m);
    if (dict.indexOf("/Image") >= 0 || dict.indexOf("/DCTDecode") >= 0 ||
        dict.indexOf("/JPXDecode") >= 0 || dict.indexOf("/FontFile") >= 0) continue;
    const chunk = slice.subarray(start, end);
    if (chunk.length > 512 * 1024) continue;
    let data = null;
    try { data = _zlib.inflateSync(chunk); } catch (e) {
      try { data = _zlib.inflateRawSync(chunk); } catch (e2) { data = null; }
    }
    if (!data) continue;
    taken++;
    const content = data.toString("latin1");
    let i = 0;
    while (i < content.length && pieces.length < 4000) {
      const open = content.indexOf("(", i);
      if (open < 0) break;
      let out = "", depth = 1, j = open + 1;
      const limit = Math.min(content.length, j + 2000);
      for (; j < limit; j++) {
        const c = content[j];
        if (c === "\\") { out += content[j + 1] || ""; j++; continue; }
        if (c === "(") { depth++; out += c; continue; }
        if (c === ")") { depth--; if (!depth) break; out += c; continue; }
        out += c;
      }
      if (out.trim()) pieces.push(out);
      i = j + 1;
    }
    if (pieces.join("").length > 20000) break;
  }
  return pieces.join(" ").replace(/[ \t]+/g, " ").trim();
}

function parsePaperText(text) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  const res = { title: "", authors: "", abstract: "" };
  const abs = clean.search(/\babstract\b/i);
  const headRaw = abs > 0 ? clean.slice(0, abs) : clean.slice(0, 900);
  const head = headRaw
    .replace(/arXiv:\S+/gi, " ")
    .replace(/\b\d{1,2}\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s*\d{4}\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const authorRe = /(@|university|institute|laborator|inc\.|ltd\.|corp\.|research|school of|college|academy|department|dept\.|google|meta |microsoft|amazon|tencent|baidu|alibaba)/i;
  const sentences = head.split(/(?<=[.!?])\s+/).filter(Boolean);
  const titleParts = [];
  for (const s of sentences) {
    if (authorRe.test(s)) break;
    if (/\b(?:we|this paper|in this work)\b/i.test(s) && titleParts.length) break;
    titleParts.push(s);
    if (titleParts.join(" ").length > 240) break;
  }
  res.title = (titleParts.join(" ") || head.slice(0, 180)).replace(/[.,;:]\s*$/, "").trim();
  if (res.title && head.startsWith(res.title)) {
    res.authors = head.slice(res.title.length).replace(/^[\s,;:]+/, "").slice(0, 220).trim();
  }
  if (abs > 0) {
    const tail = clean.slice(abs).replace(/^abstract\b[\s:.–-]*/i, "");
    const intro = tail.search(/\b(?:1\s+)?introduction\b/i);
    res.abstract = (intro > 0 ? tail.slice(0, intro) : tail.slice(0, 1200)).trim();
  }
  return res;
}

function extractPaperInfo(arrayBuffer) {
  const meta = readPdfMetaStrings(arrayBuffer);
  const text = extractPdfText(arrayBuffer);
  const parsed = parsePaperText(text);
  const arxivId = meta.arxivId || (text.match(/arXiv[:\s]*((?:\d{4}\.\d{4,5})(?:v\d+)?)/i) || [])[1] || "";
  return {
    title: meta.title || parsed.title,
    authors: meta.author || parsed.authors,
    abstract: parsed.abstract,
    arxivId,
    year: meta.year || "",
    text,
  };
}

function guessFromPdf(filename) {
  const base = String(filename || "").replace(/\.pdf$/i, "").trim();
  const yearMatch = base.match(/(?:^|[^0-9])((?:19|20)\d{2})(?:[^0-9]|$)/);
  const year = yearMatch ? yearMatch[1] : String(new Date().getFullYear());
  const title = base
    .replace(/^【\d{4}】/, "")
    .replace(/\b(?:arxiv|abs)[:\s-]*\d{4}\.\d{4,5}(v\d+)?/gi, "")
    .replace(/[【】\[\]()（）]/g, " ")
    .replace(/\s+/g, " ")
    .trim() || base;
  const slug = base
    .toLowerCase()
    .replace(/^【\d{4}】/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90)
    .replace(/-+$/, "");
  return { year, title, slug: slug || "untitled" };
}

function buildPaperNote({ dirName, year, slug, title, tags, summary, authors, pdfName, abstract, doi, arxiv }) {
  const folderName = `【${year}】${slug}`;
  const tagList = (tags || []).map((t) => String(t).trim()).filter(Boolean);
  const authorList = (authors || []).map((a) => String(a).trim()).filter(Boolean);
  const fm = [
    "---",
    "reading: 未读",
    `direction: "[[【索引】${dirName}]]"`,
    `title: "【${year}】${yamlValue(title || slug)}"`,
    `slug: "${slug}"`,
    `year: ${year}`,
    `pdf: "${pdfName || ""}"`,
    `tags: [${tagList.join(", ")}]`,
    `table_summary: "${yamlValue(summary)}"`,
    `authors: [${authorList.map((a) => `"${yamlValue(a)}"`).join(", ")}]`,
    'venue: ""',
    ...(doi ? [`doi: ${JSON.stringify(doi)}`] : []),
    ...(arxiv ? [`arxiv: ${JSON.stringify(arxiv)}`] : []),
    "---",
    "",
  ];
  const body = [
    pdfName
      ? `> [!note] 📄 原文 PDF：[[${pdfName}|在侧栏打开原文]]`
      : "> [!note] 📄 原文 PDF：(还没有 PDF,拖进本文件夹后补上 pdf 字段)",
    "",
    ...(abstract ? ["> [!abstract] 原摘要", ...abstract.split(/\n+/).map((l) => "> " + l), ""] : []),
    "## 整体综述",
    "",
    "<!-- 简要解释问题、关键方法与主要结论。未读原文时留空。 -->",
    "",
    "## 论文细节",
    "",
    "### 论文信息",
    `- 标题：${title || slug}`,
    `- 年份：${year}`,
    pdfName ? `- 原文：[${pdfName}](${pdfName})` : "- 原文：待补",
    "",
    "<!-- 方法、公式、实验与原文依据写在这里，用三级标题组织。 -->",
    "",
    "## 阅读随记",
    "",
    "<!-- 留给自己的理解、疑问和启发；没有个人记录时保持空白。 -->",
    "",
    "## 路径",
    `- [返回方向页](../【索引】${dirName}.md)`,
    "",
  ];
  return { folderName, text: fm.join("\n") + body.join("\n") };
}

module.exports = {
  decodePdfString, readPdfMetaStrings, extractPdfText,
  parsePaperText, extractPaperInfo, guessFromPdf, buildPaperNote,
};
