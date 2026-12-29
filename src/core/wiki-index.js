"use strict";

const { isSkillPath } = require("../ai/skills.js");

const {
  REL_KEYS, REL_META, READING_UNREAD, IMPORTANCE_MIN, IMPORTANCE_MAX,
  INDEX_COLUMNS, HIER_TYPE, ATTR_TYPE, PLAIN_TYPE, STAGE_FIELD, SUB_DIRS_FIELD,
  REP_RE, DEFAULT_SCHEMA,
} = require("./constants.js");
const {
  posixDirname, baseName, dirOf, kindOfPath, isContainerNode,
  sectionsForKind, statusFieldOf, rootDirOf, rootDirsOf,
} = require("./schema.js");
const {
  parseFrontmatter, extractWikilinks, bodyNoteLinks, sectionNoteLinks,
} = require("./frontmatter.js");

let adapters = null;
try { adapters = require("../adapters.js"); } catch (e) { adapters = null; }

function tableCell(value) {
  return String(value == null ? "" : value).replace(/\|/g, "\\|").replace(/\n/g, " ").trim();
}

function indexTableHeader(columns) {
  const cols = (columns && columns.length ? columns : INDEX_COLUMNS);
  return "| " + cols.join(" | ") + " |\n" +
    "| " + cols.map(() => "---").join(" | ") + " |";
}

function buildIndexSection(indexNode, nodes, columns) {
  const sortKey = (b) => b.replace(/^【\d+】/, "");
  const kids = indexNode.children.map((p) => nodes.get(p))
    .filter((n) => n && n.kind === "paper")
    .sort((a, b) => {
      const ka = sortKey(a.basename), kb = sortKey(b.basename);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  const entries = kids.map((k) => {
    const title = tableCell(k.title || k.basename);
    const year = tableCell(k.year);
    const tags = (k.tags || []).map((t) => "`#" + t + "`").join(" ");
    return `| [${title}](${k.basename}/${k.basename}.md) | ${year} | ${tags} | ${tableCell(k.summary)} |`;
  });
  return "## 论文\n\n" + indexTableHeader(columns) + "\n" + entries.join("\n") + "\n";
}

function radiusForImportance(importance) {
  const n = Math.min(Math.max(importance || IMPORTANCE_MIN, IMPORTANCE_MIN), IMPORTANCE_MAX);
  return 5.5 + 4.5 * Math.sqrt((n - IMPORTANCE_MIN) / (IMPORTANCE_MAX - IMPORTANCE_MIN));
}

function radiusForIndex(descCount) {
  return Math.min(8 + 2.2 * Math.sqrt(Math.min(descCount || 0, 60) / 10), 14);
}

function labelFits(box, placed, gap = 2) {
  return !placed.some((b) =>
    box.x < b.x + b.w + gap && box.x + box.w + gap > b.x &&
    box.y < b.y + b.h + gap && box.y + box.h + gap > b.y);
}

function layoutNodes(sub, opts = {}) {
  const prev = opts.prev || new Map();
  const adj = new Map();
  for (const e of sub.edges) {
    if (!adj.has(e.src)) adj.set(e.src, []);
    if (!adj.has(e.dst)) adj.set(e.dst, []);
    adj.get(e.src).push(e.dst);
    adj.get(e.dst).push(e.src);
  }
  const depth = new Map([[sub.root, 0]]);
  let frontier = [sub.root];
  while (frontier.length) {
    const next = [];
    for (const p of frontier) {
      for (const q of adj.get(p) || []) {
        if (!depth.has(q)) { depth.set(q, depth.get(p) + 1); next.push(q); }
      }
    }
    frontier = next;
  }
  const byDepth = new Map();
  for (const n of sub.nodes) {
    const d = depth.get(n.path) ?? 3;
    if (!byDepth.has(d)) byDepth.set(d, []);
    byDepth.get(d).push(n);
  }
  const out = [];
  for (const [d, group] of [...byDepth.entries()].sort((a, b) => a[0] - b[0])) {
    const clusters = new Map();
    for (const n of group) {
      const key = n.direction || "_";
      if (!clusters.has(key)) clusters.set(key, []);
      clusters.get(key).push(n);
    }
    const flat = [...clusters.values()].flat();
    const R = d === 0 ? 0 : 130 * d + 40;
    flat.forEach((n, i) => {
      const p = prev.get(n.path);
      const ang = (i / Math.max(flat.length, 1)) * Math.PI * 2;
      const isRoot = n.path === sub.root;
      const isGhost = sub.ghosts && sub.ghosts.has(n.path);
      out.push({
        id: n.path,
        node: n,
        x: isRoot ? 0 : (p ? p.x : Math.cos(ang) * R + (Math.random() - 0.5) * 12),
        y: isRoot ? 0 : (p ? p.y : Math.sin(ang) * R + (Math.random() - 0.5) * 12),
        vx: 0,
        vy: 0,
        fixed: isRoot,
        r: isGhost ? 4.5
          : isContainerNode(n, sub.schema || DEFAULT_SCHEMA) ? radiusForIndex(n.descCount)
          : radiusForImportance(n.importance),
      });
    });
  }
  return out;
}

const parsedWikiRecords = new WeakMap();
function readWikiRecord(record) {
  const cached = parsedWikiRecords.get(record);
  if (cached?.content === record.content && cached.basename === record.basename) return cached;
  const fm = parseFrontmatter(record.content);
  const rels = Object.fromEntries(REL_KEYS.flatMap((key) => {
    const links = fm[key] ? extractWikilinks(fm[key]) : [];
    return links.length ? [[key, links]] : [];
  }));
  const parsed = {
    fm, rels, basename: record.basename, content: record.content,
    bodyLinks: bodyNoteLinks(record.content, record.basename),
  };
  parsedWikiRecords.set(record, parsed);
  return parsed;
}

function buildWikiIndex(records, opts = {}) {
  const rootNote = opts.rootNote || "【索引】研究总览.md";
  const schema = opts.schema || DEFAULT_SCHEMA;
  const scan = schema.scan || DEFAULT_SCHEMA.scan;
  const skipDirs = new Set(scan.skip_dirs || []);
  const skipFiles = new Set(scan.skip_files || []);
  const repRe = (() => {
    const pats = (scan.rep_patterns || []).filter(Boolean);
    if (!pats.length) return REP_RE;
    try { return new RegExp(pats.map((p) => "(" + p + ")").join("|")); }
    catch (e) { return REP_RE; }
  })();
  const nodes = new Map();
  const byBasename = new Map();
  let basenameCollisions = 0;

  for (const rec of records) {
    if (isSkillPath(rec.path)) continue;
    const parsed = readWikiRecord(rec);
    const { fm } = parsed;
    const kind = fm.kind || kindOfPath(schema, rec.path) || null;
    const node = {
      path: rec.path,
      basename: rec.basename,
      title: fm.title || rec.basename,
      tags: [...(fm.tags || [])],
      summary: fm.summary || "",
      rels: Object.fromEntries(Object.entries(parsed.rels).map(([key, values]) => [key, [...values]])),
      subDirLinks: fm[SUB_DIRS_FIELD] ? extractWikilinks(fm[SUB_DIRS_FIELD]) : [],
      declaredParent: fm.parent ? (extractWikilinks(fm.parent)[0] || String(fm.parent).replace(/^["']|["']$/g, "").trim()) : "",
      mainDir: fm.direction ? extractWikilinks(fm.direction)[0] || "" : "",
      bodyLinks: [...parsed.bodyLinks],
      kind,
      depth: fm.depth != null && String(fm.depth).trim() !== "" ? String(fm.depth).trim() : null,
      locator: fm.locator || null,
      effectiveDepth: null,
      boundary: false,
      resourceOk: null,
      resourceError: null,
      hierarchyLinks: (() => {
        const sections = sectionsForKind(schema, kind);
        if (!sections.length) return [];
        return sectionNoteLinks(rec.content, sections);
      })(),
      reading: fm.reading || READING_UNREAD,
      importance: fm.importance,
      authors: [...(fm.authors || [])],
      year: fm.year || "",
      venue: fm.venue || "",
      stage: fm[STAGE_FIELD] || "",
      direction: dirOf(rec.path, rootDirsOf(schema)),
      statusField: statusFieldOf(schema, kind),
      rootDir: rootDirOf(schema, kind),
      children: [],
      parent: null,
      descCount: 0,
    };
    const kindSpec = (schema.kinds && schema.kinds[node.kind]) || {};
    node.effectiveDepth = node.depth || kindSpec.default_depth || "self";
    node.boundary = !!node.kind && node.effectiveDepth !== "full";
    if (adapters && node.locator) {
      const scheme = adapters.parseLocator(node.locator).scheme;
      if (scheme === "file") {
        const st = adapters.statResource(node.locator);
        node.resourceOk = st.ok;
        node.resourceError = st.error || null;
      }
    }
    nodes.set(node.path, node);
    if (byBasename.has(node.basename)) basenameCollisions++;
    else byBasename.set(node.basename, node);
  }

  const edges = [];
  const dangling = [];
  for (const node of nodes.values()) {
    for (const key of REL_KEYS) {
      for (const target of node.rels[key] || []) {
        const dst = byBasename.get(target);
        if (!dst) { dangling.push(node.path + " --" + key + "--> " + target); continue; }
        if (dst.path === node.path) continue;
        edges.push({ src: node.path, dst: dst.path, type: key });
      }
    }
  }

  const dirFiles = new Map();
  const dirSubs = new Map();
  for (const path of nodes.keys()) {
    const dir = posixDirname(path);
    if (!dirFiles.has(dir)) dirFiles.set(dir, []);
    dirFiles.get(dir).push(path);
    if (dir !== "") {
      for (let d = dir; ; ) {
        const parent = posixDirname(d);
        if (!dirSubs.has(parent)) dirSubs.set(parent, new Set());
        dirSubs.get(parent).add(d);
        if (!d.includes("/")) break;
        d = parent;
      }
    }
  }

  const repOf = (dir) => {
    const reps = (dirFiles.get(dir) || []).filter((f) => repRe.test(baseName(f)));
    return reps.length === 1 ? reps[0] : null;
  };
  const isSkippedPath = (p) => p.split("/").some((seg) => skipDirs.has(seg));

  function buildDir(dir) {
    const rep = repOf(dir);
    const children = [];
    const subs = [...(dirSubs.get(dir) || [])].filter((s) => !isSkippedPath(s)).sort();
    for (const sub of subs) {
      const r = buildDir(sub);
      if (r.rep) children.push(r.rep);
      else children.push(...r.files);
    }
    const own = (dirFiles.get(dir) || [])
      .filter((f) => f !== rep && !skipFiles.has(baseName(f).replace(/\.md$/, "")))
      .sort((a, b) => (baseName(a) < baseName(b) ? -1 : 1));
    if (rep) {
      nodes.get(rep).children.push(...children, ...own);
      return { rep, files: own };
    }
    return { rep: null, files: [...children, ...own] };
  }

  function assignTree(p) {
    const n = nodes.get(p);
    let count = 0;
    for (const c of n.children) {
      const cn = nodes.get(c);
      if (!cn) continue;
      cn.parent = p;
      count += 1 + assignTree(c);
    }
    n.descCount = count;
    return count;
  }

  const root = nodes.get(rootNote) || null;
  if (root) {
    const rootDir = posixDirname(root.path);
    const subs = [...(dirSubs.get(rootDir) || [])].filter((s) => !isSkippedPath(s)).sort();
    for (const sub of subs) {
      const r = buildDir(sub);
      if (r.rep) root.children.push(r.rep);
      else root.children.push(...r.files);
    }
    assignTree(root.path);

    const explicit = new Map();
    for (const node of nodes.values()) {
      const links = node.hierarchyLinks || [];
      if (!links.length) continue;
      const kids = [];
      for (const base of links) {
        const t = byBasename.get(base);
        if (t && t.path !== node.path && !kids.includes(t.path)) kids.push(t.path);
      }
      if (kids.length) explicit.set(node.path, kids);
    }
    if (explicit.size) {
      const owned = new Set();
      for (const kids of explicit.values()) for (const k of kids) owned.add(k);
      for (const node of nodes.values()) {
        node.children = node.children.filter((c) => !owned.has(c));
      }
      for (const [parent, kids] of explicit) {
        const pn = nodes.get(parent);
        pn.children = [...kids, ...pn.children.filter((c) => !kids.includes(c))];
      }
      assignTree(root.path);
    }

    const isAncestor = (maybeAncPath, startPath) => {
      const seen = new Set();
      for (let cur = nodes.get(startPath); cur && !seen.has(cur.path); cur = cur.parent ? nodes.get(cur.parent) : null) {
        seen.add(cur.path);
        if (cur.path === maybeAncPath) return true;
      }
      return false;
    };
    let reparented = false;
    for (const path of [...nodes.keys()].sort()) {
      const node = nodes.get(path);
      if (!node.declaredParent || node.path === root.path) continue;
      const target = byBasename.get(node.declaredParent) || nodes.get(node.declaredParent);
      if (!target || target.path === node.path || target.path === node.parent) continue;
      if (isAncestor(node.path, target.path)) continue;
      if (node.parent && nodes.get(node.parent)) {
        const oldParent = nodes.get(node.parent);
        oldParent.children = oldParent.children.filter((c) => c !== node.path);
      }
      if (!target.children.includes(node.path)) target.children.push(node.path);
      node.parent = target.path;
      reparented = true;
    }
    if (reparented) assignTree(root.path);

    (function applyDepth(p, inheritedCap) {
      const n = nodes.get(p);
      if (!n) return;
      const own = n.kind ? n.effectiveDepth : "full";
      let cap = inheritedCap;
      if (own !== "full") {
        const k = own === "self" ? 0 : parseInt(own, 10);
        cap = Math.min(cap, Number.isFinite(k) ? k : 0);
      }
      if (cap <= 0) { n.children = []; return; }
      for (const c of [...n.children]) applyDepth(c, cap - 1);
    })(root.path, Infinity);

    assignTree(root.path);
  }

  const relPairs = new Set();
  for (const e of edges) {
    relPairs.add(e.src + "|" + e.dst);
    relPairs.add(e.dst + "|" + e.src);
  }
  for (const node of nodes.values()) {
    for (const link of node.bodyLinks || []) {
      const path = link.endsWith(".md") ? link : `${link}.md`;
      const dst = nodes.get(path) || byBasename.get(link);
      if (!dst || dst.path === node.path) continue;
      if (dst.parent === node.path || node.parent === dst.path) continue;
      const key = node.path + "|" + dst.path;
      if (relPairs.has(key)) continue;
      edges.push({ src: node.path, dst: dst.path, type: PLAIN_TYPE });
      relPairs.add(key);
      relPairs.add(dst.path + "|" + node.path);
    }
  }

  const paperRoot = (() => {
    for (const spec of Object.values(schema.kinds || {})) {
      if (spec.member_kind === "paper" && spec.root_dir) return spec.root_dir;
    }
    return "papers";
  })();
  const inPaperRoot = (p) => p.startsWith(paperRoot + "/");
  for (const node of nodes.values()) {
    node.secondary = [];
    if (node.kind !== "paper") continue;
    for (const base of node.subDirLinks || []) {
      const dst = byBasename.get(base);
      if (!dst || dst.path === node.parent) continue;
      if (!inPaperRoot(dst.path) || !REP_RE.test(dst.basename)) continue;
      if (!node.secondary.includes(dst.path)) node.secondary.push(dst.path);
    }
    for (const base of node.bodyLinks || []) {
      const dst = byBasename.get(base);
      if (!dst || dst.path === node.parent) continue;
      if (!inPaperRoot(dst.path)) continue;
      if (!REP_RE.test(dst.basename)) continue;
      if (!node.secondary.includes(dst.path)) node.secondary.push(dst.path);
    }
  }

  for (const node of nodes.values()) {
    for (const dirPath of node.secondary || []) {
      const key = node.path + "|" + dirPath;
      if (relPairs.has(key)) continue;
      edges.push({ src: node.path, dst: dirPath, type: PLAIN_TYPE });
      relPairs.add(key);
      relPairs.add(dirPath + "|" + node.path);
    }
  }

  return { root, nodes, byBasename, edges, dangling, basenameCollisions, schema };
}

function computeSubGraph(index, rootPath, opts = {}) {
  const includeHier = opts.includeHierarchy !== false;
  const includeAttr = opts.includeAttribution !== false;
  const rootNode = index.nodes.get(rootPath);
  if (!rootNode) return { nodes: [], edges: [], root: null, mode: "missing" };

  const isIndex = isContainerNode(rootNode, index.schema || DEFAULT_SCHEMA) || rootNode.path === index.root?.path;
  const set = new Map();
  const edges = [];
  const ghosts = new Set();

  if (isIndex) {
    const levelLimit = opts.overview ? ({ root: 3, library: 2, domain: 1 })[rootNode.kind] : undefined;
    (function add(n, depth = 0) {
      set.set(n.path, n);
      if (depth === levelLimit) return;
      for (const c of n.children) {
        const cn = index.nodes.get(c);
        if (cn && (levelLimit === undefined || cn.kind !== "paper")) add(cn, depth + 1);
      }
    })(rootNode);
    if (includeHier) {
      for (const p of set.values()) {
        if (p.parent && set.has(p.parent)) edges.push({ src: p.parent, dst: p.path, type: HIER_TYPE });
      }
    }
    for (const e of index.edges) {
      if (set.has(e.src) && set.has(e.dst)) edges.push({ src: e.src, dst: e.dst, type: e.type });
    }
    if (opts.includeExternal !== false && levelLimit === undefined) {
      const outsideCount = new Map();
      for (const e of index.edges) {
        const inSrc = set.has(e.src), inDst = set.has(e.dst);
        if (inSrc === inDst) continue;
        const out = index.nodes.get(inSrc ? e.dst : e.src);
        if (!out || isContainerNode(out, index.schema || DEFAULT_SCHEMA)) continue;
        outsideCount.set(out.path, (outsideCount.get(out.path) || 0) + 1);
      }
      const picked = [...outsideCount.entries()]
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
        .slice(0, 80)
        .map(([pp]) => index.nodes.get(pp));
      for (const n of picked) { set.set(n.path, n); ghosts.add(n.path); }
      for (const e of index.edges) {
        if (set.has(e.src) && set.has(e.dst) && (ghosts.has(e.src) || ghosts.has(e.dst))) edges.push({ ...e });
      }
    }
  } else {
    set.set(rootNode.path, rootNode);
    let frontier = new Set([rootPath]);
    for (let hop = 0; hop < (opts.hops === 2 ? 2 : 1); hop++) {
      const next = new Set();
      for (const e of index.edges) {
        const path = frontier.has(e.src) ? e.dst : frontier.has(e.dst) ? e.src : null;
        if (!path || set.has(path) || (hop && !REL_META[e.type])) continue;
        set.set(path, index.nodes.get(path));
        next.add(path);
      }
      frontier = next;
    }
    for (const e of index.edges) {
      if (set.has(e.src) && set.has(e.dst)) edges.push({ src: e.src, dst: e.dst, type: e.type });
    }
    if (includeAttr) {
      for (const n of [...set.values()]) {
        const p = n.parent;
        if (!p) continue;
        const pn = index.nodes.get(p);
        if (!pn || !isContainerNode(pn, index.schema || DEFAULT_SCHEMA)) continue;
        if (!set.has(p)) set.set(p, pn);
        edges.push({ src: p, dst: n.path, type: ATTR_TYPE });
      }
    }
  }

  const seen = new Set();
  const dedup = [];
  for (const e of edges) {
    const pair = REL_META[e.type] && REL_META[e.type].symmetric
      ? [e.src, e.dst].sort().join("|")
      : e.src + "|" + e.dst;
    const k = pair + "|" + e.type;
    if (seen.has(k)) continue;
    seen.add(k);
    dedup.push(e);
  }
  const ghostNodes = new Set([...ghosts].filter((pp) => dedup.some((e) => e.src === pp || e.dst === pp)));
  return {
    nodes: [...set.values()], edges: dedup, root: rootPath,
    mode: isIndex ? "subtree" : "ego", ghosts: ghostNodes, schema: index.schema,
  };
}

module.exports = {
  tableCell, indexTableHeader, buildIndexSection,
  radiusForImportance, radiusForIndex, labelFits, layoutNodes,
  readWikiRecord, buildWikiIndex, computeSubGraph, adapters,
};
