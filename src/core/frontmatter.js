"use strict";

const { REL_KEYS, IMPORTANCE_MIN, IMPORTANCE_MAX, STAGE_FIELD, SUB_DIRS_FIELD } = require("./constants.js");
const { markdownHeadings } = require("../markdown-headings.js");
const { editConflict } = require("../paper-drafts.js");

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const FIELD_RE = /^([\w-]+):/;
const ANCHOR_FIELDS = [
  "title", "slug", "year", "pdf", "tags", "table_summary", "status",
  "authors", "paper_title", "organization", "arxiv", "doi", "venue",
];

function yamlValue(value) {
  return String(value == null ? "" : value)
    .replace(/\\/g, "")
    .replace(/"/g, "'")
    .replace(/\r?\n/g, " ")
    .trim();
}

function extractWikilinks(value) {
  const out = [];
  const re = /\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g;
  let m;
  while ((m = re.exec(value))) out.push(m[1].trim());
  return out;
}

function bodyNoteLinks(text, selfBasename) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const out = [];
  for (const m of body.matchAll(/\]\((?:<([^>]*?\.md)(?:[#?][^>]*)?>|([^)\s]*?\.md)(?:[#?][^)]*)?)\)/g)) {
    const raw = m[1] !== undefined ? m[1] : m[2];
    const base = raw.split("/").pop().replace(/\.md$/, "");
    if (base && base !== selfBasename) out.push(base);
  }
  for (const m of body.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)) {
    const base = m[1].trim();
    if (!base || base === selfBasename || /\.pdf$/i.test(base)) continue;
    out.push(base);
  }
  return [...new Set(out)];
}

function sectionNoteLinks(text, headings) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  const out = [];
  for (const h of headings) {
    const re = new RegExp("^" + h + "[ \\t]*$", "m");
    const m = re.exec(body);
    if (!m) continue;
    const rest = body.slice(m.index + m[0].length);
    const next = rest.search(/^##[ \t]/m);
    for (const link of extractWikilinks(next < 0 ? rest : rest.slice(0, next))) {
      if (!out.includes(link)) out.push(link);
    }
  }
  return out;
}

function parseInlineList(value) {
  const inner = value.trim().replace(/^\[/, "").replace(/\]$/, "");
  return inner.split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
}

function grabField(fm, key) {
  const lines = fm.split(/\r?\n/);
  const re = new RegExp("^" + key + ":[ \\t]*(.*)$");
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (!m) continue;
    const parts = [m[1].trim()];
    for (let j = i + 1; j < lines.length; j++) {
      if (!/^[ \t-]/.test(lines[j])) break;
      parts.push(lines[j].replace(/^[ \t]*-[ \t]*/, "").trim());
    }
    return parts.filter(Boolean).join(", ");
  }
  return "";
}

function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const out = {};
  if (!m) return out;
  const fm = m[1];
  const grab = (key) => grabField(fm, key);
  const unquote = (s) => {
    if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
      return s.slice(1, -1).replace(/''/g, "'");
    }
    if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1);
    return s;
  };
  const t = grab("title");
  if (t) out.title = unquote(t);
  const ts = grab("table_summary") || grab("summary");
  if (ts) out.summary = unquote(ts);
  const rd = grab("reading");
  if (rd) out.reading = unquote(rd);
  const yr = grab("year");
  if (yr) out.year = unquote(yr);
  for (const key of ["pdf", "slug", "research_status", "doi", "arxiv", "organization", "doc_type"]) {
    const value = grab(key);
    if (value) out[key] = unquote(value);
  }
  const vn = grab("venue");
  if (vn) out.venue = unquote(vn);
  const im = grab("importance");
  if (im) {
    const n = parseInt(unquote(im), 10);
    if (Number.isFinite(n) && n >= IMPORTANCE_MIN && n <= IMPORTANCE_MAX) out.importance = n;
  }
  const au = grab("authors");
  if (au) out.authors = parseInlineList(au);
  const tg = grab("tags");
  if (tg) {
    const inner = tg.startsWith("[") && tg.endsWith("]") ? tg.slice(1, -1) : tg;
    out.tags = inner.split(",").map((s) => unquote(s.trim())).filter(Boolean);
  }
  for (const key of REL_KEYS) {
    const v = grab(key);
    if (v) out[key] = v;
  }
  const archived = grab("archived");
  if (/^(true|false)$/i.test(archived || "")) out.archived = archived.toLowerCase() === "true";
  const stg = grab(STAGE_FIELD);
  if (stg) out[STAGE_FIELD] = unquote(stg);
  const sd = grab(SUB_DIRS_FIELD);
  if (sd) out[SUB_DIRS_FIELD] = sd;
  const dn = grab("direction");
  if (dn) out.direction = unquote(dn);
  const kd = grab("kind");
  if (kd) out.kind = unquote(kd);
  const dp = grab("depth");
  if (dp) out.depth = unquote(dp);
  const lc = grab("locator");
  if (lc) out.locator = unquote(lc);
  const pr = grab("parent");
  if (pr) out.parent = unquote(pr);
  return out;
}

function splitFrontmatter(text) {
  const m = text.match(FM_RE);
  if (!m) return null;
  return { head: text.slice(0, m.index), block: m[1], tail: text.slice(m.index + m[0].length) };
}

function groupFields(block) {
  const groups = [];
  for (const line of block.split("\n")) {
    const name = FIELD_RE.exec(line);
    // A top-level key outside this parser's vocabulary (e.g. 中文 or a.b)
    // never belongs to the preceding field. Preserve it and its children.
    const boundary = /^\S/.test(line) && !/^-(?:\s|$)/.test(line);
    if (boundary || !groups.length) groups.push({ name: name ? name[1] : null, lines: [line] });
    else groups[groups.length - 1].lines.push(line);
  }
  return groups;
}

function renderRelField(field, targets) {
  return field + ": [" + targets.map((t) => `"[[${t}]]"`).join(", ") + "]";
}

function patchRelation(text, op) {
  const parts = splitFrontmatter(text);
  if (!parts) throw new Error("frontmatter 缺失");
  const field = (op.add && op.add.field) || (op.remove && op.remove.field) || (op.retarget && op.retarget.field);
  const groups = groupFields(parts.block);
  const gi = groups.findIndex((g) => g.name === field);
  const targetsOf = (g) =>
    extractWikilinks(g.lines.map((l) => l.replace(/^[ \t]*-[ \t]*/, "")).join(","));
  const quoteBasename = (b) => b.replace(/"/g, "");

  if (op.add) {
    const target = quoteBasename(op.add.target);
    if (gi >= 0) {
      const targets = targetsOf(groups[gi]);
      if (targets.includes(target)) throw new Error(`已有 ${field} → ${target}`);
      groups[gi].lines = [renderRelField(field, [...targets, target])];
    } else {
      const anchor = groups.reduce((acc, g, i) => (ANCHOR_FIELDS.includes(g.name) ? i : acc), -1);
      groups.splice(anchor + 1, 0, { name: field, lines: [renderRelField(field, [target])] });
    }
  } else if (op.remove) {
    if (gi < 0) throw new Error(`没有 ${field} 字段`);
    const target = quoteBasename(op.remove.target);
    const targets = targetsOf(groups[gi]);
    if (!targets.includes(target)) throw new Error(`${field} 里没有 ${target}`);
    const rest = targets.filter((t) => t !== target);
    if (rest.length) groups[gi].lines = [renderRelField(field, rest)];
    else groups.splice(gi, 1);
  } else if (op.retarget) {
    if (gi < 0) throw new Error(`没有 ${field} 字段`);
    const from = quoteBasename(op.retarget.from);
    const to = quoteBasename(op.retarget.to);
    const targets = targetsOf(groups[gi]);
    const i = targets.indexOf(from);
    if (i < 0) throw new Error(`${field} 里没有 ${from}`);
    if (targets.includes(to)) throw new Error(`${field} 已有 ${to}`);
    targets[i] = to;
    groups[gi].lines = [renderRelField(field, targets)];
  } else {
    throw new Error("op 必须是 add / remove / retarget 之一");
  }

  return parts.head + "---\n" + groups.map((g) => g.lines.join("\n")).join("\n") + "\n---\n" + parts.tail;
}

function readRelation(text, field) {
  const parts = splitFrontmatter(text);
  if (!parts) return [];
  for (const g of groupFields(parts.block)) {
    if (g.name === field) return extractWikilinks(g.lines[0].slice(g.lines[0].indexOf(":") + 1).trim())
      .concat(g.lines.slice(1).flatMap((l) => extractWikilinks(l.replace(/^-\s*/, ""))));
  }
  return [];
}

function patchScalarField(text, field, value) {
  const parts = splitFrontmatter(text);
  if (!parts) throw new Error("frontmatter 缺失");
  const groups = groupFields(parts.block);
  const gi = groups.findIndex((g) => g.name === field);
  const isEmpty = value === null || value === undefined || value === "";
  if (isEmpty) {
    if (gi >= 0) groups.splice(gi, 1);
  } else {
    const line = field + ": " + value;
    if (gi >= 0) groups[gi].lines = [line];
    else {
      const anchor = groups.reduce((acc, g, i) => (ANCHOR_FIELDS.includes(g.name) ? i : acc), -1);
      groups.splice(anchor + 1, 0, { name: field, lines: [line] });
    }
  }
  return parts.head + "---\n" + groups.map((g) => g.lines.join("\n")).join("\n") + "\n---\n" + parts.tail;
}

function tagsOfGroup(g) {
  const text = g.lines.map((l) => l.replace(/^[ \t]*-[ \t]*/, "")).join(",");
  return parseInlineList(text.slice(text.indexOf(":") + 1));
}

function patchTags(text, op) {
  const parts = splitFrontmatter(text);
  if (!parts) throw new Error("frontmatter 缺失");
  const groups = groupFields(parts.block);
  const gi = groups.findIndex((g) => g.name === "tags");
  let tags = gi >= 0 ? tagsOfGroup(groups[gi]) : [];
  if (op.add) {
    if (tags.includes(op.add)) throw new Error("已经有标签 " + op.add);
    tags.push(op.add);
  } else if (op.remove) {
    if (!tags.includes(op.remove)) throw new Error("没有标签 " + op.remove);
    tags = tags.filter((t) => t !== op.remove);
  } else {
    throw new Error("op 必须是 add / remove");
  }
  const line = "tags: [" + tags.join(", ") + "]";
  if (gi >= 0) groups[gi].lines = [line];
  else {
    const anchor = groups.reduce((acc, g, i) => (ANCHOR_FIELDS.includes(g.name) ? i : acc), -1);
    groups.splice(anchor + 1, 0, { name: "tags", lines: [line] });
  }
  return parts.head + "---\n" + groups.map((g) => g.lines.join("\n")).join("\n") + "\n---\n" + parts.tail;
}

function readTags(text) {
  const parts = splitFrontmatter(text);
  if (!parts) return [];
  const g = groupFields(parts.block).find((x) => x.name === "tags");
  return g ? tagsOfGroup(g) : [];
}

function browseNoteSnapshot(text, research = false) {
  const parts = splitFrontmatter(text);
  const body = parts ? parts.tail : text;
  const offset = text.length - body.length;
  const headings = markdownHeadings(body, offset);
  for (const heading of headings) {
    const { name, level } = heading;
    heading.key = research ? (level === 2 && /^(我的批注|批注)$/.test(name) ? "notes"
      : level === 2 && /^(概览|整体综述|摘要|overview)$/.test(name) ? "overview" : null)
      : /^(整体综述|整体概括|论文概览|overview)$/.test(name) ? "overview"
      : /^(阅读随记|个人理解|notes?|笔记|个人笔记|我的笔记|阅读笔记|我的批注(?:与\s*open debates)?)$/.test(name) ? "notes" : null;
  }
  for (const section of headings) {
    const next = headings.find((h) => h.start > section.start && ((!research && h.key) || h.level <= section.level));
    section.end = next ? next.start : text.length;
    section.content = text.slice(section.contentStart, section.end);
  }
  const result = { legacyDetailedNotes: false, details: "" };
  if (!research) {
    const details = headings.find((h) => h.level === 2 && /^(论文细节|论文详情|paper details)$/.test(h.name));
    result.details = details?.content || "";
  }
  for (const key of ["overview", "notes"]) {
    let matches = headings.filter((h) => h.key === key);
    if (key === "notes") {
      const personal = matches.filter((h) => /^(阅读随记|个人理解)$/.test(h.name));
      if (personal.length) matches = personal;
      else {
        matches = matches.filter((h) => {
          const detailed = /^(notes?|笔记|阅读笔记)$/.test(h.name) && headings.some((sub) =>
            sub.start > h.start && sub.start < h.end && sub.level > h.level &&
            /^(?:论文信息|背景(?:与动机)?|问题设定|问题与动机|方法(?:与实验设计)?|核心方法(?:与创新)?|核心机制|训练(?:与推理|目标)?|实验(?:与结论|关键结果|结果|设计)?|公式|problem setting|methods?|experiments?|training|results)(?:\s|$|[：:])/.test(sub.name));
          if (detailed) result.legacyDetailedNotes = true;
          return !detailed;
        });
      }
    }
    const section = matches[0];
    if (section) section.ambiguous = matches.length > 1;
    result[key] = section ? section.content : "";
    result[key + "Section"] = section || null;
  }
  return result;
}

function hasReadableSection(content) {
  return !!String(content || "").replace(/<!--[\s\S]*?-->/g, "").trim();
}

function patchBrowseNote(text, base, draft, research = false) {
  const latest = browseNoteSnapshot(text, research);
  const changes = [];
  const appended = [];
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  for (const key of ["overview", "notes"]) {
    if (draft[key] === base[key]) continue;
    const label = research ? "我的批注" : key === "overview" ? "整体综述" : "阅读随记";
    const section = latest[key + "Section"];
    if ((base[key + "Section"] && base[key + "Section"].ambiguous) || (section && section.ambiguous))
      throw editConflict(`找到多个“${label}”章节，请打开完整笔记确认要修改哪一处。`);
    if (!!section !== !!base[key + "Section"] || (latest[key] !== base[key] && latest[key] !== draft[key]))
      throw editConflict(`${label}已在其他地方修改，当前草稿已保留。`);
    const content = draft[key].replace(/\r?\n/g, eol).replace(/(?:\r?\n)*$/, "");
    if (section) changes.push({ start: section.contentStart, end: section.end, value: eol + content + eol + eol });
    else if (content.trim()) {
      const navigation = research ? -1 : text.search(/^##[ \t]+路径[ \t]*\r?$/m);
      if (navigation >= 0) changes.push({ start: navigation, end: navigation, value: "## " + label + eol + eol + content + eol + eol });
      else appended.push("## " + label + eol + eol + content + eol);
    }
  }
  for (const change of changes.sort((a, b) => b.start - a.start))
    text = text.slice(0, change.start) + change.value + text.slice(change.end);
  if (appended.length) text += (text.endsWith(eol + eol) ? "" : text.endsWith(eol) ? eol : eol + eol) + appended.join(eol);
  return text;
}

function patchPdfReference(text, pdfName, expectedPdf, restoreCallout) {
  const parts = splitFrontmatter(text);
  if (!parts) throw new Error("笔记缺少属性区，请先检查笔记格式。");
  const current = parseFrontmatter(text).pdf || "";
  if (current !== (expectedPdf || "")) throw new Error("PDF 属性已在其他地方修改，已保留内容，请刷新后重试。");
  let updated = patchScalarField(text, "pdf", "'" + String(pdfName || "").replace(/'/g, "''") + "'");
  const callout = /^> \[!note\][^\r\n]*原文 PDF[^\r\n]*(?:\r?\n)?/m;
  const line = restoreCallout !== undefined ? restoreCallout : pdfName
    ? `> [!note] 📄 原文 PDF：[[${pdfName}|在侧栏打开原文]]\n`
    : "> [!note] 📄 原文 PDF：尚未添加\n";
  const next = splitFrontmatter(updated);
  let body = next.tail;
  if (callout.test(body)) body = body.replace(callout, line);
  else if (line) body = line + "\n" + body;
  return updated.slice(0, updated.length - next.tail.length) + body;
}

module.exports = {
  FM_RE, FIELD_RE, ANCHOR_FIELDS,
  yamlValue, extractWikilinks, bodyNoteLinks, sectionNoteLinks,
  parseInlineList, grabField, parseFrontmatter, splitFrontmatter,
  groupFields, renderRelField, patchRelation, readRelation,
  patchScalarField, tagsOfGroup, patchTags, readTags,
  browseNoteSnapshot, hasReadableSection, patchBrowseNote, patchPdfReference,
};
