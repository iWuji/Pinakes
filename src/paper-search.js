"use strict";

const { isSkillPath } = require("./ai/skills.js");

const normalize = value => String(value || "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const words = value => normalize(value).match(/[\p{L}\p{M}\p{N}]+/gu) || [];
const compact = value => normalize(value).replace(/[^\p{L}\p{M}\p{N}]/gu, "");

function nearWord(query, word) {
  if (query.length < 4 || Math.abs(query.length - word.length) > 1) return false;
  if (query.length === word.length) {
    const mismatches = [];
    for (let i = 0; i < query.length; i++) if (query[i] !== word[i]) mismatches.push(i);
    return mismatches.length <= 1 || (mismatches.length === 2 && mismatches[1] === mismatches[0] + 1 &&
      query[mismatches[0]] === word[mismatches[1]] && query[mismatches[1]] === word[mismatches[0]]);
  }
  const short = query.length < word.length ? query : word;
  const long = query.length < word.length ? word : query;
  let i = 0, j = 0, skips = 0;
  while (i < short.length && j < long.length) {
    if (short[i] === long[j]) { i++; j++; }
    else { if (++skips > 1) return false; j++; }
  }
  return true;
}

function subsequence(query, value) {
  if (query.length < 2 || query.length > 18 || !/^[a-z0-9]+$/.test(query)) return 0;
  let matched = 0, first = -1, last = -1;
  for (let i = 0; i < value.length && matched < query.length; i++) {
    if (value[i] === query[matched]) { if (first < 0) first = i; last = i; matched++; }
  }
  return matched === query.length && last - first < query.length * 3 ? 24 - (last - first - query.length) : 0;
}

const LINK = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]\n]+)\]\((<[^>]+>|[^)\n]+)\)/g;
const FIELDS = [["title", "标题", 100], ["basename", "文件名", 95], ["tags", "标签", 85],
  ["authors", "作者", 80], ["direction", "研究方向", 75], ["summary", "简介", 60], ["body", "正文", 25], ["link", "链接目标", 25]];
const FIELD_LABELS = new Map(FIELDS.map(([field, label]) => [field, label]));
const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const stripFrontmatter = text => String(text || "").replace(FRONTMATTER, "");
const COMMENTS = /<!--[\s\S]*?(?:-->|$)|%%[\s\S]*?(?:%%|$)/g;

function findSearchLine(text, match) {
  if (!match?.term) return null;
  const start = text.match(FRONTMATTER)?.[0].length || 0;
  const body = text.slice(start).replace(COMMENTS, comment => comment.replace(/[^\r\n]/g, " "));
  for (const line of body.matchAll(/[^\r\n]+/g)) {
    const target = match.field === "link"
      ? [...line[0].matchAll(LINK)].map(item => item[1] || item[4]).join(" ")
      : line[0].replace(LINK, (_, wiki, alias, label) => wiki ? alias || wiki : label);
    if (normalize(target).includes(match.term)) {
      const offset = start + line.index;
      return { offset, line: text.slice(0, offset).split("\n").length - 1, length: line[0].length };
    }
  }
  return null;
}

function prepareSearchEntry(entry) {
  const title = entry.title || entry.fm?.title || entry.basename || "";
  const tags = entry.tags || entry.fm?.tags || [];
  const basename = entry.basename || "";
  const summary = entry.summary || entry.fm?.summary || "";
  const body = stripFrontmatter(entry.body || entry.content);
  const links = [];
  const visible = body.replace(COMMENTS, " ").replace(LINK, (_, wiki, alias, label, url) => {
    const target = wiki || url.replace(/^<|>$/g, "");
    links.push(target);
    return wiki ? alias || target : label;
  });
  const compactBody = visible.replace(/\s+/g, " ").trim();
  const values = { title: [title], basename: [basename], tags, authors: entry.authors || entry.fm?.authors || [],
    direction: [entry.direction || entry.fm?.direction || ""], summary: [summary], body: [compactBody], link: links };
  const fields = Object.fromEntries(Object.entries(values).map(([key, items]) => [key,
    items.map(raw => {
      const text = normalize(raw);
      return { raw: text === raw ? text : raw, text };
    })]));
  const fuzzy = ["title", "basename", "tags", "authors"].flatMap(field => fields[field].flatMap(({ raw }) =>
    [...String(raw).matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map(match => ({ field, word: normalize(match[0]), raw: match[0] }))));
  const initials = words(title).filter(word => /^[a-z]/.test(word) &&
    !["with", "and", "the", "of", "for", "a", "an", "in", "to"].includes(word)).map(word => word[0]).join("");
  return { ...entry, search: { fields, fuzzy, titleCompact: compact(title), initials } };
}

function scoreEntry(entry, terms, query) {
  const data = entry.search;
  let score = 0;
  const matches = [];
  for (const term of terms) {
    let hit;
    for (const [field, , weight] of FIELDS) {
      const source = data.fields[field].find(item => item.text.includes(term));
      if (!source) continue;
      const points = field === "title" && data.fuzzy.some(item => item.field === field && item.word === term) ? 120 : weight;
      hit = { field, mode: "exact", source, offset: source.text.indexOf(term), term, points };
      break;
    }
    if (!hit && /^[a-z0-9]+$/.test(term)) {
      const near = data.fuzzy.find(item => nearWord(term, item.word));
      if (near) hit = { field: near.field, mode: "near", source: { raw: near.raw }, points: 65 };
      else {
        const points = Math.max(subsequence(term, data.titleCompact), subsequence(term, data.initials));
        if (points) hit = { field: "title", mode: "abbreviation", source: data.fields.title[0], points };
      }
    }
    if (!hit) return { score: 0, matches: [] };
    score += hit.points;
    matches.push(hit);
  }
  if (terms.length && data.fields.title[0].text.includes(query)) score += 70;
  return { score, matches };
}

function searchEntries(entries, query, limit = Infinity) {
  const normalized = normalize(query), terms = words(normalized);
  if (!normalized) return entries.slice(0, limit).map(entry => ({ entry, score: 0, matches: [] }));
  return entries.map(entry => ({ entry, ...scoreEntry(entry.search ? entry : prepareSearchEntry(entry), terms, normalized) }))
    .filter(result => result.score > 0).sort((a, b) => b.score - a.score ||
      String(a.entry.title || a.entry.basename).localeCompare(String(b.entry.title || b.entry.basename)) || a.entry.path.localeCompare(b.entry.path)).slice(0, limit);
}

function plainExcerpt(value) {
  return String(value || "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => alias || target)
    .replace(/\[([^\]]+)\]\((?:<[^>]+>|[^)]+)\)/g, "$1")
    .replace(/\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]/g, " ")
    .replace(/\$([^$\n]+)\$|\\\((.*?)\\\)/g, (_, inline, math) => (inline || math)
      .replace(/\\(?:left|right|mathrm|mathbf|mathcal|text)\b/g, "")
      .replace(/\\([a-z]+)/gi, "$1 ").replace(/[{}^]/g, ""))
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatSearchEvidence(matches) {
  const labels = matches.map(hit => {
    const label = FIELD_LABELS.get(hit.field);
    if (hit.mode === "near") return `${label}：${hit.source.raw}（近似匹配）`;
    if (hit.mode === "abbreviation") return `${label}（缩写匹配）`;
    if (hit.field === "link" || hit.field === "tags") return `${label}：${hit.source.raw}`;
    return label;
  });
  const hit = matches.find(item => item.field === "body" || item.field === "link") || matches.find(item => item.field === "summary");
  let excerpt = "";
  if (hit?.field === "link") excerpt = `链接目标：${hit.source.raw}`;
  else if (hit) {
    // Use the same normalized text and offset as scoring so alias cleanup, Unicode
    // folding and whitespace differences cannot remove the matching term.
    const source = String(hit.source.raw).replace(/\s+/g, " ").trim();
    const start = Math.max(0, hit.offset - 50);
    let left = 0;
    if (hit.source.raw === hit.source.text) {
      left = start;
    } else if (start > 0 && normalize(source.slice(0, start)).length === start) {
      left = start;
    } else if (start > 0) {
      let right = source.length;
      while (left < right) {
        const mid = (left + right) >>> 1;
        if (normalize(source.slice(0, mid)).length < start) left = mid + 1;
        else right = mid;
      }
    }
    const end = Math.max(left + 150, left + (hit.offset - start) + hit.term.length + 25);
    excerpt = (left ? "…" : "") + source.slice(left, end) + (end < source.length ? "…" : "");
  }
  const destination = matches.find(item => item.field === "body" || item.field === "link");
  return { label: [...new Set(labels)].join("、"), excerpt: plainExcerpt(excerpt),
    destination: destination ? { field: destination.field, term: destination.term } : null };
}

function searchEvidence(entry, query) {
  return formatSearchEvidence(scoreEntry(entry.search ? entry : prepareSearchEntry(entry), words(query), normalize(query)).matches);
}

function searchExcerpt(entry, query) {
  const terms = words(query);
  const source = plainExcerpt(String(entry.overview || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/[`#>*]/g, ""));
  const text = normalize(source);
  const at = terms.map(term => text.indexOf(term)).find(index => index >= 0);
  const start = at > 90 ? Math.max(0, at - 40) : 0;
  return (start ? "…" : "") + source.slice(start, start + 150) + (source.length > start + 150 ? "…" : "");
}

function paperOverviewExcerpt(markdown) {
  return searchExcerpt({ overview: markdown.replace(/^[ \t]*#{1,6}[ \t]+.*$/gm, "")
    .replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, "").replace(/\$\$[\s\S]*?\$\$/g, "") }, "");
}

function createPaperSearch({ vault, schema, parseFrontmatter, kindOfPath, fallbackSchema, getOmnisearch, extractOverview, directionLabels, cacheTtlMs = 5 * 60 * 1000 }) {
  let version = 0, cache = null, building = null, evictTimer = null;
  const clearEvict = () => { if (evictTimer) { clearTimeout(evictTimer); evictTimer = null; } };
  const touchCache = () => {
    clearEvict();
    if (!cache || !cacheTtlMs || cacheTtlMs <= 0) return;
    evictTimer = setTimeout(() => { evictTimer = null; cache = null; }, cacheTtlMs);
    if (typeof evictTimer.unref === "function") evictTimer.unref();
  };
  const clear = () => { clearEvict(); cache = null; };
  const invalidate = () => { version++; clear(); };
  async function entries() {
    if (cache?.version === version) { touchCache(); return cache.entries; }
    if (building?.version === version) return building.promise;
    const stamp = version;
    const promise = (async () => {
      const sc = await schema();
      const labels = directionLabels?.();
      const scan = sc.scan || fallbackSchema.scan;
      const skipDirs = new Set(scan.skip_dirs || []);
      const skipFiles = new Set(scan.skip_files || []);
      const files = vault.getMarkdownFiles().filter(file =>
        !isSkillPath(file.path) && !file.path.split("/").some(segment => skipDirs.has(segment)) &&
        !skipFiles.has(file.basename));
      const result = [];
      const BATCH = 32;
      for (let i = 0; i < files.length; i += BATCH) {
        const chunk = await Promise.all(files.slice(i, i + BATCH).map(async file => {
          // Files may disappear during a vault event; skip only missing files.
          let content;
          try { content = await vault.cachedRead(file); }
          catch (error) { if (!vault.getAbstractFileByPath(file.path)) return null; throw error; }
          const fm = parseFrontmatter(content);
          const kind = fm.kind || kindOfPath(sc, file.path);
          if (!["paper", "topic", "idea"].includes(kind)) return null;
          const prepared = prepareSearchEntry({ file, kind, path: file.path, basename: file.basename, title: fm.title || file.basename,
            tags: fm.tags || [], summary: fm.summary || "", reading: fm.reading || "未读", year: fm.year || "",
            authors: fm.authors, direction: labels?.get(file.path.split("/").slice(0, -2).join("/")) || fm.direction || "",
            overview: extractOverview ? extractOverview(content) : "",
            body: content.replace(/^---\r?\n[\s\S]*?\r?\n---/, "") });
          delete prepared.body;
          return prepared;
        }));
        for (const rec of chunk) if (rec) result.push(rec);
      }
      if (stamp === version) { cache = { version: stamp, entries: result }; touchCache(); }
      return result;
    })();
    building = { version: stamp, promise };
    try { return await promise; }
    finally { if (building?.promise === promise) building = null; }
  }
  async function suggest(query, limit = 6, useOmnisearch = true) {
    if (!words(query).length) return { results: [], source: "local" };
    const records = await entries();
    const local = searchEntries(records, query);
    const formatLocal = list => list.slice(0, limit).map(({ entry, score, matches }) => ({
      ...entry, score, evidence: formatSearchEvidence(matches), excerpt: searchExcerpt(entry, query),
    }));
    const api = useOmnisearch && getOmnisearch && getOmnisearch();
    if (!api || typeof api.search !== "function") return { results: formatLocal(local), source: "local" };
    let timer;
    try {
      const remote = await Promise.race([
        Promise.resolve().then(() => api.search(query)),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), 900); }),
      ]);
      if (!Array.isArray(remote)) return { results: formatLocal(local), source: "local" };
      const byPath = new Map(records.map(entry => [entry.path, entry]));
      const localByPath = new Map(local.map(item => [item.entry.path, item]));
      const merged = new Map();
      for (const item of local) merged.set(item.entry.path, { entry: item.entry, score: item.score, matches: item.matches });
      let rank = 0;
      const seen = new Set();
      for (const item of remote) {
        if (!item || typeof item.path !== "string") continue;
        if (typeof vault.getName === "function" && item.vault && item.vault !== vault.getName()) continue;
        const entry = byPath.get(item.path);
        if (!entry || seen.has(item.path) || !vault.getAbstractFileByPath(item.path)) continue;
        seen.add(item.path);
        const existing = localByPath.get(item.path);
        const score = (existing?.score || 0) + Math.max(10, 55 - rank++ * 2);
        merged.set(item.path, { entry, score, matches: existing?.matches || null });
      }
      const top = [...merged.values()]
        .sort((a, b) => b.score - a.score || a.entry.path.localeCompare(b.entry.path))
        .slice(0, limit)
        .map(({ entry, score, matches }) => ({
          ...entry,
          score,
          evidence: matches ? formatSearchEvidence(matches) : undefined,
          excerpt: searchExcerpt(entry, query),
        }));
      return { results: top, source: "omnisearch" };
    } catch (error) { return { results: formatLocal(local), source: "local" }; }
    finally { if (timer) clearTimeout(timer); }
  }
  return { invalidate, clear, entries, suggest };
}

module.exports = { plainExcerpt, createPaperSearch, prepareSearchEntry, searchEntries, searchExcerpt, paperOverviewExcerpt, searchEvidence, formatSearchEvidence, findSearchLine };
