"use strict";

const { execFile } = require("child_process");
const { promisify } = require("util");
const { platform, tmpdir } = require("os");
const { readFile, unlink } = require("fs").promises;
const { join } = require("path");
const { randomUUID } = require("crypto");

const runFile = promisify(execFile);
const LABEL = String.raw`(table|tab\.?|figure|fig\.?|equation|eq\.?|section|sec\.?|表|图|公式|小节|章节)\s*\(?\s*(\d+(?:\.\d+)*(?:[a-z](?![a-z]))?)\s*\)?`;
const NUMBER_CELL = /^[-+−]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?%?[*†‡]*$/i;
const PDF_QUERY_STOPWORDS = new Set(["the", "and", "for", "from", "has", "this", "that", "what", "with", "were", "into", "have", "when", "which"]);
const normal = text => String(text || "").normalize("NFKC").toLowerCase();
const executables = platform() === "darwin" ? ["/opt/homebrew/bin/pdftotext", "/usr/local/bin/pdftotext", "pdftotext"] : ["pdftotext"];
const ppmExecutables = platform() === "darwin" ? ["/opt/homebrew/bin/pdftoppm", "/usr/local/bin/pdftoppm", "pdftoppm"] : ["pdftoppm"];
const pdfCache = new WeakMap();
const _pageImageCache = new Map();
const PAGE_IMAGE_CACHE_MAX = 6;
const STANDARD_HEADING_RE = /^(?:Abstract|Introduction|Related Work|Background|Preliminaries|Method(?:ology)?|Approach|Experiments?|Evaluation|Results?|Ablation(?: Study| Studies)?|Discussion|Limitations?|Conclusions?|References|Appendix)\s*$/i;
const NUMBERED_HEADING_RE = /^\s*(\d+(?:\.\d+){0,2}|[A-Z]\.\d+)\.?\s+([A-Z\p{Script=Han}][^\n]{2,80})$/u;
const CAPTION_FIG_RE = /(?:^| {3,})((?:Figure|Fig\.?|图)\s*(\d+[a-z]?))\b[:.\s-]*(.{0,72})/i;
const CAPTION_TBL_RE = /(?:^| {3,})((?:Table|Tab\.?|表)\s*(\d+[a-z]?))\b[:.\s-]*(.{0,72})/i;
const labelKind = kind => /^(?:tab|表)/i.test(kind) ? "table" : /^(?:fig|图)/i.test(kind) ? "figure" : /^(?:eq|公式)/i.test(kind) ? "equation" : "section";

function buildPdfOutline(pages) {
  const sections = [];
  const figures = [];
  const tables = [];
  const seenSections = new Set();
  const seenFigures = new Set();
  const seenTables = new Set();
  for (let i = 0; i < pages.length; i++) {
    const page = i + 1;
    for (const rawLine of String(pages[i] || "").split(/\r?\n/)) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      if (figures.length < 24) {
        const fig = rawLine.match(CAPTION_FIG_RE);
        if (fig) {
          const key = fig[2].toLowerCase();
          if (!seenFigures.has(key)) {
            seenFigures.add(key);
            figures.push({ label: fig[1].replace(/\s+/g, " ").trim(), page, caption: fig[3].trim() });
          }
        }
      }
      if (tables.length < 24) {
        const tbl = rawLine.match(CAPTION_TBL_RE);
        if (tbl) {
          const key = tbl[2].toLowerCase();
          if (!seenTables.has(key)) {
            seenTables.add(key);
            tables.push({ label: tbl[1].replace(/\s+/g, " ").trim(), page, caption: tbl[3].trim() });
          }
        }
      }
      if (sections.length < 36 && trimmed.length <= 96 && !/[.;,]\s*$/.test(trimmed)) {
        const num = rawLine.match(NUMBERED_HEADING_RE);
        if (num && /^(?:\d+(?:\.\d+){0,2}|[A-Z]\.\d+)\.?\s+[A-Za-z\p{Script=Han}]/u.test(trimmed)) {
          const title = `${num[1]} ${num[2].trim()}`.replace(/\s+/g, " ");
          if (!DATA_ROW_CHECK(num[2]) && !seenSections.has(normal(title))) {
            seenSections.add(normal(title));
            sections.push({ title, page });
          }
        } else if (STANDARD_HEADING_RE.test(trimmed)) {
          const title = trimmed.replace(/\s+/g, " ");
          if (!seenSections.has(normal(title))) {
            seenSections.add(normal(title));
            sections.push({ title, page });
          }
        }
      }
    }
  }
  return { pageCount: pages.length, sections, figures, tables };
}

function DATA_ROW_CHECK(text) {
  return /^\d+(?:\.\d+)?%?(?:\s+\d+(?:\.\d+)?%?)*$/.test(String(text || "").trim());
}

function cachePageImage(key, value) {
  if (_pageImageCache.size >= PAGE_IMAGE_CACHE_MAX && !_pageImageCache.has(key)) {
    _pageImageCache.delete(_pageImageCache.keys().next().value);
  }
  _pageImageCache.set(key, value);
  return value;
}

async function renderPdfPageImage(vault, pdfPath, page, { captureDomCanvas, maxBytes = 1500000 } = {}) {
  const file = vault.getAbstractFileByPath(pdfPath);
  if (!file || file.extension !== "pdf" || !Number.isSafeInteger(page) || page < 1) {
    throw new Error("无法确定要渲染的 PDF 页面。");
  }
  const cacheKey = `${file.path}:${file.stat?.mtime ?? ""}:${file.stat?.size ?? ""}:${page}`;
  if (_pageImageCache.has(cacheKey)) return _pageImageCache.get(cacheKey);

  // Fast path: capture rendered canvas directly from an open Obsidian PDF leaf.
  if (typeof captureDomCanvas === "function") {
    try {
      const dataUrl = await captureDomCanvas(file.path, page);
      if (typeof dataUrl === "string" && /^data:image\/(jpeg|png);base64,/i.test(dataUrl)) {
        const mimeType = dataUrl.match(/^data:(image\/(?:jpeg|png));base64,/i)[1].toLowerCase();
        const approxBytes = Math.floor((dataUrl.length - dataUrl.indexOf(",") - 1) * 0.75);
        if (approxBytes > 0 && approxBytes <= maxBytes) {
          return cachePageImage(cacheKey, { dataUrl, mimeType, page, source: "canvas" });
        }
      }
    } catch (_) { /* Fall back to pdftoppm. */ }
  }

  // Fallback: render via Poppler pdftoppm CLI.
  const absolute = vault.adapter?.getFullPath?.(file.path);
  if (absolute) {
    for (const dpi of [144, 100]) {
      const prefix = join(tmpdir(), `pnx-pdf-${randomUUID()}`);
      const jpgPath = `${prefix}.jpg`;
      const pngPath = `${prefix}.png`;
      try {
        for (const format of ["-jpeg", "-png"]) {
          const outPath = format === "-jpeg" ? jpgPath : pngPath;
          const mimeType = format === "-jpeg" ? "image/jpeg" : "image/png";
          let rendered = false;
          for (const executable of ppmExecutables) {
            try {
              await runFile(executable, [format, "-r", String(dpi), "-f", String(page), "-l", String(page), "-singlefile", absolute, prefix],
                { timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true });
              rendered = true;
              break;
            } catch (error) {
              if (error.code === "ENOENT") continue;
              break;
            }
          }
          if (!rendered) continue;
          const buf = await readFile(outPath);
          if (buf.byteLength > 0 && buf.byteLength <= maxBytes) {
            const dataUrl = `data:${mimeType};base64,${buf.toString("base64")}`;
            return cachePageImage(cacheKey, { dataUrl, mimeType, page, source: "pdftoppm" });
          }
          break;
        }
      } catch (_) { /* Try lower DPI or report error below. */ }
      finally {
        await unlink(jpgPath).catch(() => {});
        await unlink(pngPath).catch(() => {});
      }
    }
  }
  throw new Error("当前环境无法渲染 PDF 页面图像（可打开 PDF 页面或安装 Poppler），请改用文字摘录。");
}

function references(text) {
  return [...text.matchAll(new RegExp(LABEL, "gi"))].map(match => ({ kind: labelKind(match[1]), number: match[2].toLowerCase(),
    label: match[0].trim(), col: match.index }));
}

async function extractPdfPage(vault, pdf, page) {
  const file = vault.getAbstractFileByPath(pdf);
  const absolute = file?.extension === "pdf" && vault.adapter?.getFullPath?.(file.path);
  if (!absolute || !Number.isSafeInteger(page) || page < 1) throw new Error("无法确定当前 PDF 页。也可以选中文字后添加为参考资料。");
  for (const executable of executables) {
    let stdout;
    try {
      ({ stdout } = await runFile(executable, ["-f", String(page), "-l", String(page), "-layout", "-nopgbrk", absolute, "-"],
        { timeout: 9000, maxBuffer: 1024 * 1024, windowsHide: true }));
    } catch (error) {
      if (error.code === "ENOENT") continue;
      throw new Error("无法提取这一页的文字，可手动选中或添加摘录。");
    }
    if (!stdout.trim()) throw new Error("这一页没有可读取的文字，可手动选中或添加摘录。");
    return stdout.trimEnd();
  }
  throw new Error("未找到 pdftotext。可安装 Poppler，或手动添加选中的文字。");
}

async function indexPdf(vault, descriptor) {
  const file = vault.getAbstractFileByPath(descriptor.path);
  const absolute = file?.extension === "pdf" && vault.adapter?.getFullPath?.(file.path);
  if (!absolute) throw new Error("找不到已授权的 PDF。");
  const signature = () => `${file.path}:${file.stat?.mtime}:${file.stat?.size}`;
  const version = signature();
  const cached = pdfCache.get(vault);
  let pages = file.stat && cached?.version === version ? cached.pages : null;
  let outline = pages ? cached.outline : null;
  if (!pages) {
    for (const executable of executables) {
      let stdout;
      try {
        ({ stdout } = await runFile(executable, ["-layout", "-enc", "UTF-8", absolute, "-"],
          { timeout: 30000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }));
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw new Error("无法提取关联 PDF 的全文，可继续使用笔记和选中的摘录。");
      }
      pages = stdout.replace(/\f$/, "").split("\f").map(body => body.trimEnd());
      break;
    }
    if (!pages) throw new Error("未找到 pdftotext，无法读取 PDF 全文。");
    if (!pages.some(page => page.trim())) throw new Error("这份 PDF 没有可读取的文字，可继续使用笔记或选中文字。");
    if (signature() !== version || vault.getAbstractFileByPath(descriptor.path) !== file)
      throw new Error("PDF 在读取期间发生变化，请重新授权。");
    outline = buildPdfOutline(pages);
    if (file.stat) pdfCache.set(vault, { version, pages, outline });
  }
  if (!outline) outline = buildPdfOutline(pages);
  return { ...descriptor, pageCount: pages.length, outline, read: page => pages[page - 1],
    search(query) {
      const phrase = normal(query).trim();
      const terms = [...new Set(phrase.match(/[\p{L}\p{N}][\p{L}\p{N}.-]*/gu) || [])]
        .filter(word => word.length > 1 && !PDF_QUERY_STOPWORDS.has(word));
      if (!phrase) throw new Error("请输入原文中的检索关键词。");
      const matches = pages.flatMap((body, index) => {
        const text = normal(body.replace(/\s+/g, " "));
        const score = 8 * Number(text.includes(phrase)) + terms.reduce((sum, word) =>
          sum + (text.includes(word) ? Math.min(word.length, 12) : 0), 0);
        return score ? [{ page: index + 1, score }] : [];
      });
      return matches.sort((a, b) => b.score - a.score || a.page - b.page).slice(0, 8).map(item => item.page);
    },
  };
}

function dataRow(text) {
  return text.trim().split(/\s{2,}/).filter(cell => NUMBER_CELL.test(cell)).length >= 2;
}

function tableColumn(lines, start, col) {
  if (col < 40) return 0;
  const first = Math.max(40, col - 27);
  const votes = new Map();
  for (const line of lines.slice(start + 1, start + 20)) {
    for (const gap of line.matchAll(/(?:^ {3,}| {5,})(?=\S)/g)) {
      const end = gap.index + gap[0].length;
      if (end >= first && end <= col + 4 && dataRow(line.slice(end))) votes.set(end, (votes.get(end) || 0) + 1);
    }
  }
  const best = [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  return best?.[1] >= 2 ? best[0] : 0;
}

function extractTable(lines, index, ref, max, question) {
  const col = tableColumn(lines, index, ref.col);
  const caption = lines[index].slice(ref.col).trim();
  const heads = [{ index, text: caption }];
  const rows = [];
  let separated = 0;
  for (let i = index + 1; i < Math.min(index + 52, lines.length); i++) {
    const line = lines[i];
    // A prose line in the other column can overlap the table on the page.
    const aligned = !col || /^\s*$/.test(line) || /^\s*$/.test(line.slice(col - 3, col));
    const text = aligned ? line.slice(col).trimEnd() : "";
    if (dataRow(text)) {
      rows.push({ index: i, text });
      separated = 0;
    } else if (!rows.length) {
      if (text.trim() && !/^\s*[-=─━]+\s*$/.test(text)) heads.push({ index: i, text });
      if (i - index > 7 || references(text).some(item => item.kind === "table")) return null;
    } else if (++separated > 1 || (text.trim() && !/^\s*[-=─━]+\s*$/.test(text))) break;
  }
  if (!rows.length || heads.some(row => row.text.length > max)) return null;
  let used = heads.reduce((sum, row) => sum + row.text.length + 1, 0);
  const wanted = [...question.matchAll(/[（(]\s*(\d+)\s*[)）]/g)].map(match => match[1]);
  const query = normal(question);
  const ranked = [...rows].sort((a, b) => {
    const score = row => {
      const tag = row.text.trim().split(/\s{2,}/, 1)[0];
      return 2 * Number(wanted.includes(tag.match(/^\((\d+)\)/)?.[1])) + Number(tag.length >= 3 && query.includes(normal(tag)));
    };
    return score(b) - score(a) || a.index - b.index;
  });
  const taken = ranked.filter(row => {
    if (used + row.text.length > max) return false;
    used += row.text.length + 1;
    return true;
  }).sort((a, b) => a.index - b.index);
  if (!taken.length) return null;
  return { body: [...heads, ...taken].map(row => row.text).join("\n").trim(), truncated: true, matched: true,
    incompleteTarget: taken.length < rows.length || undefined,
    locator: { label: ref.label, anchor: ref.label, startLine: index + 1, endLine: taken.at(-1).index + 1 } };
}

function selectPdfExcerpt(text, question, limit = 3500, { terms = [], startLine } = {}) {
  const lines = text.split(/\r?\n/).map(line => line.trimEnd());
  const desired = references(normal(question));
  const literal = normal(question).trim();
  const tablePosition = [];
  let best = { line: 0, score: 0, ref: null, literalAt: -1 };
  for (const [index, raw] of lines.entries()) {
    const line = normal(raw);
    let ref = references(raw).find(item => desired.some(want => want.kind === item.kind && want.number === item.number));
    const numberedEquation = raw.match(/ {2,}(\([\d.]+\))\s*$/);
    const header = raw.match(/^\s*(\d+(?:\.\d+)+)\s+\p{L}/u);
    if (!ref && numberedEquation && desired.some(want => want.kind === "equation" && want.number === numberedEquation[1].slice(1, -1)))
      ref = { kind: "equation", label: numberedEquation[1], col: numberedEquation.index + numberedEquation[0].indexOf("(") };
    if (!ref && header && desired.some(want => want.kind === "section" && want.number === header[1]))
      ref = { kind: "section", label: header[1], col: raw.indexOf(header[1]) };
    const before = ref && raw.slice(0, ref.col);
    const caption = ref && (!before.trim() || / {3,}$/.test(before));
    if (caption && ref.kind === "table") tablePosition.push({ index, ref });
    const matches = terms.filter(term => line.includes(term));
    const literalAt = literal ? line.indexOf(literal) : -1;
    const score = (caption ? 120 : ref ? 45 : 0) + (literalAt >= 0 ? 60 : 0) + Math.min(30, matches.reduce((sum, term) => sum + term.length, 0));
    if (score > best.score) best = { line: index, score, ref, literalAt };
  }
  if (!startLine) for (const { index, ref } of tablePosition) {
    const table = extractTable(lines, index, ref, limit, question);
    if (table) return table;
  }
  const from = startLine ? startLine - 1 : Math.max(0, best.line - (best.ref ? ["equation", "figure"].includes(best.ref.kind) ? 3 : 0 : 2));
  if (from >= lines.length) throw new Error("该行号超出已授权页面的文字范围。");
  const selected = [];
  let remaining = limit;
  for (const line of lines.slice(from)) {
    if (line.length > remaining) break;
    selected.push(line);
    remaining -= line.length + 1;
  }
  // Some generators expose the page as a single long line. Keep a bounded text excerpt in that case.
  const includesMatch = best.line < from + selected.length;
  const single = !startLine && best.score && !includesMatch ? best.line : from;
  const startAt = Math.max(0, single === best.line ? best.literalAt - Math.floor(limit / 4) : 0);
  const useSingle = !selected.length || (!startLine && best.score && !includesMatch);
  const body = useSingle ? lines[single].slice(startAt, startAt + limit).trim() : selected.join("\n").trim();
  const end = useSingle ? single + 1 : from + selected.length;
  const first = useSingle ? single : from;
  const anchor = best.ref && best.line >= first && best.line < end ? best.ref.label : undefined;
  return { body, matched: best.score > 0, truncated: first > 0 || end < lines.length || (useSingle && body.length < lines[single].length) || undefined,
    locator: { label: anchor, anchor, startLine: first + 1, endLine: end, nextLine: end < lines.length ? end + 1 : undefined } };
}

module.exports = { extractPdfPage, indexPdf, selectPdfExcerpt, buildPdfOutline, renderPdfPageImage };
