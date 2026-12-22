"use strict";

const { entityLabel } = require("../components/entity-labels.js");
const { prepareSearchEntry, searchEntries, formatSearchEvidence } = require("../paper-search.js");

function extractExcerpt(markdown, title, basename) {
  const body = String(markdown || "")
    .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n)?/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  const lines = body.split(/\r?\n/);
  if (lines.length && /^#\s+/.test(lines[0])) {
    const h1 = lines[0].replace(/^#\s+/, "").trim();
    if (!title || h1 === title || h1 === basename || h1.replace(/^【[^】]+】\s*/, "") === title) lines.shift();
  }
  const blocks = lines.join("\n").trim().split(/\r?\n[ \t]*\r?\n/);
  for (const block of blocks) {
    const plain = block
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/^>\s*/gm, "")
      .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => alias || target)
      .replace(/\[([^\]]+)\]\((?:<[^>]+>|[^)]+)\)/g, "$1")
      .replace(/[*_`~]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!plain || /^[-|:\s]+$/.test(plain)) continue;
    return plain.length > 140 ? plain.slice(0, 140).trimEnd() + "…" : plain;
  }
  return "";
}

function buildResearchData(mode, state, { parseFrontmatter, kindOfPath }) {
  const isTopic = mode === "topic";
  const allowedKinds = isTopic ? new Set(["topic_package", "topic"]) : new Set(["idea_package", "idea"]);
  const leafKind = isTopic ? "topic" : "idea";
  const pkgKind = isTopic ? "topic_package" : "idea_package";
  const libKind = isTopic ? "topic_library" : "idea_library";
  const nodes = state?.index?.nodes || new Map();
  const stopKinds = new Set(["root", "topic_library", "idea_library"]);

  const rawByPath = new Map();
  for (const r of state?.records || []) {
    const fm = parseFrontmatter(r.content);
    const node = nodes.get(r.path);
    const kind = fm.kind || kindOfPath(state.schema, r.path);
    if (!allowedKinds.has(kind)) continue;
    const legacyArchive = kind === leafKind && /\/archive\//i.test(r.path);
    if (legacyArchive && fm.archived == null) fm.archived = true;
    const title = entityLabel({ kind, title: fm.title, basename: r.basename });
    const excerpt = fm.summary || extractExcerpt(r.content, title, r.basename);
    rawByPath.set(r.path, { ...r, fm, node, kind, title, legacyArchive, excerpt });
  }

  const byPath = new Map();
  for (const [path, rec] of rawByPath) {
    const ancestors = new Set();
    const chain = [];
    const seen = new Set([path]);
    const parentNode = nodes.get(rec.node?.parent);
    for (let cur = parentNode; cur && !seen.has(cur.path) && !stopKinds.has(cur.kind); cur = cur.parent ? nodes.get(cur.parent) : null) {
      seen.add(cur.path);
      ancestors.add(cur.path);
      const label = rawByPath.get(cur.path)?.title || entityLabel(cur);
      chain.unshift({ path: cur.path, label });
    }
    const direction = chain.length === 1 && chain[0].label === rec.title ? "" : chain.map(c => c.label).join(" / ");
    byPath.set(path, prepareSearchEntry({ ...rec, ancestors, chain, direction }));
  }

  const allDocs = [...byPath.values()];
  const entries = allDocs.filter(doc => doc.kind === leafKind);
  const libNode = [...nodes.values()].find(n => n.kind === libKind) || null;

  const allDirectChildren = path => {
    const node = nodes.get(path);
    const out = [];
    for (const cp of node?.children || []) {
      const item = byPath.get(cp);
      if (item) out.push(item);
    }
    return out;
  };
  const directChildren = path => allDirectChildren(path).filter(item => !item.fm.archived);
  const descendantCount = path => allDocs.filter(doc => doc.ancestors.has(path)).length;
  const subtreeCount = path => entries.filter(e => e.path === path || e.ancestors.has(path)).length;
  const hasActiveDescendant = path => allDocs.some(doc => doc.ancestors.has(path) && !doc.fm.archived);

  const rootItems = libNode
    ? (libNode.children || []).map(cp => byPath.get(cp)).filter(Boolean)
    : allDocs.filter(doc => doc.ancestors.size === 0);
  const activeRoots = rootItems.filter(item => item.kind === pkgKind || !item.fm.archived || hasActiveDescendant(item.path));
  const archivedDocs = entries.filter(doc => doc.fm.archived);

  return {
    mode, isTopic, leafKind, pkgKind, libKind,
    byPath, entries, allDocs, libNode, activeRoots, archivedDocs,
    allDirectChildren, directChildren, descendantCount, subtreeCount, hasActiveDescendant,
  };
}

function statusBadgeInfo(item) {
  if (item.kind === "topic_package" || item.kind === "idea_package") {
    return { text: item.kind === "topic_package" ? "专题分组" : "方案包", tone: "is-muted" };
  }
  const text = item.kind === "idea" ? item.fm.stage || "待做" : item.fm.research_status || "待调研";
  const tone = text === "已发表" ? "is-strong"
    : text === "已完成" || text === "已成稿" || text === "已投稿" ? "is-done"
    : text === "调研中" || text === "在做" ? "is-active" : "is-muted";
  return { text, tone };
}

function renderResearchTree(container, data, {
  currentScope, domainFold, archiveExpanded,
  onSelect, onToggleFold, onToggleArchive, onCreate, bindTopicDrop,
  mkBtn, setIcon, animateContent,
}) {
  const allLabel = data.isTopic ? "全部专题" : "全部想法";
  const allRow = container.createDiv({ cls: "pnx-rw-row pnx-rw-root" });
  allRow.createSpan({ cls: "pnx-rw-spacer", attr: { "aria-hidden": "true" } });
  const allBtn = allRow.createEl("button", {
    cls: "pnx-rw-node" + (!currentScope ? " is-on" : ""),
    attr: { type: "button", title: allLabel, "aria-current": !currentScope ? "page" : "false" },
  });
  setIcon(allBtn.createSpan({ cls: "pnx-rw-icon", attr: { "aria-hidden": "true" } }), data.isTopic ? "book-open" : "lightbulb");
  allBtn.createSpan({ cls: "pnx-rw-label", text: allLabel });
  allBtn.createSpan({ cls: "pnx-direction-count", text: String(data.entries.length) });
  allBtn.addEventListener("click", () => onSelect(""));

  const heading = container.createDiv({ cls: "pnx-library-tree-heading" });
  heading.createSpan({ text: data.isTopic ? "专题目录" : "想法目录" });
  mkBtn(heading, "plus", data.isTopic ? "新建专题" : "记录想法", () => onCreate(""));

  const renderNode = (item, parentEl, visited = new Set()) => {
    if (!item || visited.has(item.path)) return;
    visited.add(item.path);
    const kids = data.directChildren(item.path).filter(k =>
      k.kind === data.pkgKind || !k.fm.archived || data.hasActiveDescendant(k.path));
    const isPkg = item.kind === data.pkgKind;
    const hasKids = kids.length > 0;
    const descCount = data.descendantCount(item.path);
    const on = currentScope === item.path;
    const folded = domainFold.has(item.path);

    const row = parentEl.createDiv({ cls: "pnx-rw-row" });
    let groupEl = null;
    if (hasKids) {
      const fold = mkBtn(row, "chevron-down", "展开或收起" + item.title, () => {
        const opening = onToggleFold(item.path);
        if (groupEl) groupEl.toggle(opening);
        fold.setAttribute("aria-expanded", String(opening));
        if (iconEl) setIcon(iconEl, isPkg ? (opening ? "folder-open" : "folder") : "file-text");
        if (opening && groupEl) animateContent(groupEl, { distance: 4, duration: 180 });
      });
      fold.addClass("pnx-rw-fold");
      fold.setAttribute("aria-expanded", String(!folded));
    } else {
      row.createSpan({ cls: "pnx-rw-spacer", attr: { "aria-hidden": "true" } });
    }

    const btn = row.createEl("button", {
      cls: "pnx-rw-node" + (on ? " is-on" : ""),
      attr: { type: "button", title: item.title, "aria-current": on ? "page" : "false" },
    });
    const iconEl = btn.createSpan({ cls: "pnx-rw-icon", attr: { "aria-hidden": "true" } });
    setIcon(iconEl, isPkg ? (hasKids && !folded ? "folder-open" : "folder") : "file-text");
    btn.createSpan({ cls: "pnx-rw-label", text: item.title });
    if (descCount > 0 || isPkg) {
      btn.createSpan({ cls: "pnx-direction-count", text: String(descCount) });
    }
    btn.addEventListener("click", () => onSelect(item.path));
    if (item.kind === "topic" && !item.fm.archived) bindTopicDrop?.(btn, row, item.path);

    const add = mkBtn(row, "plus", "在" + item.title + "下新建", () => onCreate(item.path, row));
    add.addClass("pnx-rw-add");

    if (hasKids) {
      groupEl = parentEl.createDiv({ cls: "pnx-rw-children" });
      groupEl.toggle(!folded);
      for (const child of kids) renderNode(child, groupEl, new Set(visited));
    }
  };

  for (const rootItem of data.activeRoots) renderNode(rootItem, container);

  if (data.archivedDocs.length > 0) {
    const wrap = container.createDiv({ cls: "pnx-rw-archive" });
    const row = wrap.createDiv({ cls: "pnx-rw-row" });
    const open = archiveExpanded.has(data.mode);
    let archGroup = null;
    const fold = mkBtn(row, "chevron-down", "展开或收起已归档", () => {
      const opening = onToggleArchive();
      if (archGroup) archGroup.toggle(opening);
      fold.setAttribute("aria-expanded", String(opening));
      if (opening && archGroup) animateContent(archGroup, { distance: 4, duration: 180 });
    });
    fold.addClass("pnx-rw-fold");
    fold.setAttribute("aria-expanded", String(open));
    const archBtn = row.createEl("button", {
      cls: "pnx-rw-node",
      attr: { type: "button", title: "已归档" },
    });
    setIcon(archBtn.createSpan({ cls: "pnx-rw-icon", attr: { "aria-hidden": "true" } }), "archive");
    archBtn.createSpan({ cls: "pnx-rw-label", text: "已归档" });
    archBtn.createSpan({ cls: "pnx-direction-count", text: String(data.archivedDocs.length) });
    archBtn.addEventListener("click", () => fold.click());

    archGroup = wrap.createDiv({ cls: "pnx-rw-children" });
    archGroup.toggle(open);
    for (const doc of data.archivedDocs) {
      const subRow = archGroup.createDiv({ cls: "pnx-rw-row" });
      subRow.createSpan({ cls: "pnx-rw-spacer", attr: { "aria-hidden": "true" } });
      const on = currentScope === doc.path;
      const btn = subRow.createEl("button", {
        cls: "pnx-rw-node" + (on ? " is-on" : ""),
        attr: { type: "button", title: doc.title, "aria-current": on ? "page" : "false" },
      });
      setIcon(btn.createSpan({ cls: "pnx-rw-icon", attr: { "aria-hidden": "true" } }), "file-text");
      btn.createSpan({ cls: "pnx-rw-label", text: doc.title });
      btn.addEventListener("click", () => onSelect(doc.path));
    }
  }
}

function renderResearchCard(parent, item, data, { evidence, onOpenDoc, onOpenMenu, setIcon }) {
  const row = parent.createEl("article", { cls: "pnx-library-row pnx-rw-card" });
  const titleBtn = row.createEl("button", { cls: "pnx-library-title" });
  titleBtn.setText(item.title);
  titleBtn.addEventListener("click", () => onOpenDoc(item.path));

  const infoEl = row.createDiv({ cls: "pnx-library-info" });
  if (item.direction) infoEl.createSpan({ cls: "pnx-library-meta-text" }).setText(item.direction);
  const badge = statusBadgeInfo(item);
  if (badge.text) infoEl.createSpan({ cls: `pnx-pill-status ${badge.tone}` }).setText(badge.text);
  const descCount = data.descendantCount(item.path);
  if (descCount > 0) infoEl.createSpan({ cls: "pnx-pill-tag" }).setText(`${descCount} 篇子文档`);
  for (const tag of (item.fm.tags || []).slice(0, 6)) {
    infoEl.createSpan({ cls: "pnx-pill-tag" }).setText(tag);
  }

  if (evidence) {
    if (evidence.label) row.createDiv({ cls: "pnx-library-info pnx-library-evidence" }).setText("命中" + evidence.label);
    if (evidence.excerpt || item.excerpt) row.createEl("p").setText(evidence.excerpt || item.excerpt);
  } else if (item.excerpt) {
    row.createEl("p").setText(item.excerpt);
  }

  const actionsLabel = data.isTopic ? "专题操作" : "想法操作";
  const more = row.createEl("button", { cls: "pnx-library-row-more", attr: { "aria-label": actionsLabel, title: actionsLabel } });
  setIcon(more, "ellipsis");
  more.addEventListener("click", event => onOpenMenu(event, item, more));
  row.addEventListener("contextmenu", event => {
    event.preventDefault();
    onOpenMenu(event, item);
  });
}

function renderResearchOverview(container, data, {
  query, tag, archiveOpen, onToggleArchive, onOpenDoc, onOpenMenu, setIcon,
}) {
  const q = String(query || "").trim();
  const filtering = Boolean(q || tag);
  if (filtering) {
    const tagFiltered = tag
      ? data.allDocs.filter(doc => (doc.fm.tags || []).some(t => t.toLowerCase() === tag.toLowerCase()))
      : data.allDocs;
    const ranked = q ? searchEntries(tagFiltered, q) : tagFiltered.map(entry => ({ entry, score: 0, matches: [] }));
    const sorted = [...ranked].sort((a, b) =>
      (q ? b.score - a.score || ((a.entry.kind === data.leafKind ? 0 : 1) - (b.entry.kind === data.leafKind ? 0 : 1)) : 0) ||
      a.entry.title.localeCompare(b.entry.title));
    if (!sorted.length) {
      const empty = container.createDiv({ cls: "pnx-library-empty" });
      empty.createEl("p").setText(data.allDocs.length ? "没有找到匹配的笔记。" : data.isTopic ? "暂无专题" : "暂无想法");
      return [];
    }
    for (const hit of sorted) {
      const evidence = q ? formatSearchEvidence(hit.matches) : null;
      renderResearchCard(container, hit.entry, data, { evidence, onOpenDoc, onOpenMenu, setIcon });
    }
    return sorted.map(hit => hit.entry);
  }

  if (!data.activeRoots.length && !data.archivedDocs.length) {
    const empty = container.createDiv({ cls: "pnx-library-empty" });
    empty.createEl("p").setText(data.isTopic ? "暂无专题" : "暂无想法");
    return [];
  }

  for (const rootItem of data.activeRoots) {
    renderResearchCard(container, rootItem, data, { evidence: null, onOpenDoc, onOpenMenu, setIcon });
  }

  if (data.archivedDocs.length > 0) {
    const group = container.createEl("details", { cls: "pnx-research-archive" });
    group.createEl("summary", { text: `已归档 · ${data.archivedDocs.length}` });
    group.open = !!archiveOpen;
    group.addEventListener("toggle", () => onToggleArchive(group.open));
    for (const doc of data.archivedDocs) {
      renderResearchCard(group, doc, data, { evidence: null, onOpenDoc, onOpenMenu, setIcon });
    }
  }
  return [...data.activeRoots, ...data.archivedDocs];
}

async function renderResearchDocument(container, item, data, {
  app, plugin, Component, MarkdownRenderer, splitFrontmatter, patchScalarField, hasReadableSection,
  IDEA_STAGES, setIcon, onNavigate, onCreateChild, onOpenFile, onOpenAction, onOpenMenu, onRefresh, setRenderer, Notice,
}) {
  setRenderer(null);
  const doc = container.createEl("article", { cls: "pnx-rw-doc", attr: { "aria-label": item.title } });

  const crumbs = doc.createDiv({ cls: "pnx-rw-crumbs" });
  const rootBtn = crumbs.createEl("button", { type: "button", text: data.isTopic ? "全部专题" : "全部想法" });
  rootBtn.addEventListener("click", () => onNavigate(""));
  for (const ancestor of item.chain) {
    crumbs.createSpan({ cls: "pnx-rw-crumb-sep", text: "›" });
    const btn = crumbs.createEl("button", { type: "button", text: ancestor.label });
    btn.addEventListener("click", () => onNavigate(ancestor.path));
  }
  crumbs.createSpan({ cls: "pnx-rw-crumb-sep", text: "›" });
  crumbs.createSpan({ cls: "pnx-rw-crumb-cur", text: item.title });

  const header = doc.createEl("header", { cls: "pnx-rw-header" });
  header.createEl("h2", { cls: "pnx-rw-title", text: item.title });

  const kids = data.directChildren(item.path);
  const toolbar = header.createDiv({ cls: "pnx-rw-toolbar" });
  const meta = toolbar.createDiv({ cls: "pnx-rw-meta" });

  const isLeafKind = item.kind === "idea" || item.kind === "topic";
  if (isLeafKind) {
    const field = item.kind === "idea" ? "stage" : "research_status";
    const options = item.kind === "idea" ? IDEA_STAGES.map(s => s.key) : ["待调研", "调研中", "已完成"];
    const currentStatus = item.fm[field] || options[0];
    const values = options.includes(currentStatus) ? options : [...options, currentStatus];
    const statusLabel = meta.createEl("label", { cls: "pnx-research-bar" });
    statusLabel.createSpan({ text: item.kind === "idea" ? "阶段" : "状态" });
    const select = statusLabel.createEl("select", { attr: { "aria-label": item.kind === "idea" ? "阶段" : "状态" } });
    for (const val of values) select.createEl("option", { text: val, attr: { value: val } });
    select.value = currentStatus;
    select.addEventListener("change", async () => {
      const file = app.vault.getAbstractFileByPath(item.path);
      if (!file) return;
      const nextValue = select.value;
      try {
        await app.vault.process(file, current => {
          const eol = current.includes("\r\n") ? "\r\n" : "\n";
          const parts = splitFrontmatter(current);
          const tail = parts ? parts.tail : current;
          const head = current.slice(0, current.length - tail.length);
          let nextHead = patchScalarField(head || "---\n\n---\n", field, nextValue).replace(/\r?\n/g, eol);
          if (nextHead && tail && !nextHead.endsWith("\n")) nextHead += eol;
          return nextHead + tail;
        });
        await onRefresh();
      } catch (err) {
        if (Notice) new Notice(err.message);
      }
    });
  } else {
    const badge = statusBadgeInfo(item);
    meta.createSpan({ cls: `pnx-pill-status ${badge.tone}`, text: badge.text });
  }
  if (item.fm.archived) meta.createSpan({ cls: "pnx-pill-status is-muted", text: "已归档" });

  let subpagesEl = null;
  if (kids.length > 0) {
    const jump = meta.createEl("button", { cls: "pnx-rw-sub-jump", attr: { type: "button" } });
    jump.setText(`↓ ${kids.length} 篇子文档`);
    jump.addEventListener("click", () => subpagesEl?.scrollIntoView?.({ behavior: "smooth", block: "start" }));
  }

  const actions = toolbar.createDiv({ cls: "pnx-rw-actions" });
  const makeAction = (label, icon, cls, onClick) => {
    const b = actions.createEl("button", { cls: cls || "pnx-paper-action", attr: { type: "button", "aria-label": label } });
    if (icon) setIcon(b.createSpan({ cls: "pnx-paper-action-icon", attr: { "aria-hidden": "true" } }), icon);
    b.createSpan({ text: label });
    b.addEventListener("click", onClick);
    return b;
  };
  makeAction("打开原文", "book-open", "pnx-paper-action mod-cta", () => onOpenFile(item.path));
  makeAction("新建子文档", "plus", "pnx-paper-action", () => onCreateChild(item.path));
  if (isLeafKind) makeAction("批注", "message-square", "pnx-paper-action", () => onOpenAction(item, "card"));

  const moreLabel = data.isTopic ? "专题操作" : "想法操作";
  const moreBtn = actions.createEl("button", { cls: "pnx-paper-action", attr: { type: "button", "aria-label": moreLabel, title: moreLabel } });
  setIcon(moreBtn, "ellipsis");
  moreBtn.addEventListener("click", event => onOpenMenu(event, item, moreBtn));

  const bodyEl = doc.createDiv({ cls: "pnx-rw-body markdown-rendered" });
  const file = app.vault.getAbstractFileByPath(item.path);
  const rawContent = file ? await app.vault.read(file).catch(() => item.content) : item.content;
  const parts = splitFrontmatter(rawContent);
  let body = (parts ? parts.tail : rawContent).replace(/^\s+/, "");
  const lines = body.split(/\r?\n/);
  if (lines.length && /^#\s+/.test(lines[0])) {
    const h1 = lines[0].replace(/^#\s+/, "").trim();
    if (h1 === item.title || h1 === item.basename || h1.replace(/^【[^】]+】\s*/, "") === item.title) {
      lines.shift();
      body = lines.join("\n").replace(/^\s+/, "");
    }
  }
  if (hasReadableSection(body)) {
    const comp = plugin.addChild(new Component());
    setRenderer(comp);
    await MarkdownRenderer.render(app, body, bodyEl, item.path, comp);
  } else {
    bodyEl.createEl("p", { cls: "pnx-rw-empty", text: "暂无正文，点击「打开原文」开始编写。" });
  }

  bodyEl.addEventListener("click", event => {
    const link = event.target?.closest?.("a.internal-link");
    if (!link) return;
    const href = link.getAttribute("data-href") || link.getAttribute("href") || "";
    if (!href || href.includes("#")) return;
    const target = app.metadataCache?.getFirstLinkpathDest?.(href.split("#")[0], item.path);
    if (!target) return;
    event.preventDefault();
    if (data.byPath.has(target.path)) onNavigate(target.path);
    else onOpenFile(target.path);
  });

  subpagesEl = doc.createEl("section", { cls: "pnx-rw-subpages" });
  const subHead = subpagesEl.createDiv({ cls: "pnx-rw-subpages-head" });
  subHead.createSpan({ text: kids.length > 0 ? `子文档 · ${kids.length}` : "子文档" });
  const subAdd = subHead.createEl("button", { cls: "pnx-rw-sub-add", attr: { type: "button" } });
  setIcon(subAdd.createSpan({ attr: { "aria-hidden": "true" } }), "plus");
  subAdd.createSpan({ text: "新建子文档" });
  subAdd.addEventListener("click", () => onCreateChild(item.path));

  if (kids.length > 0) {
    const subList = subpagesEl.createDiv({ cls: "pnx-rw-sublist" });
    for (const kid of kids) {
      const subBtn = subList.createEl("button", { cls: "pnx-rw-subrow", attr: { type: "button" } });
      const kidIsPkg = kid.kind === data.pkgKind;
      setIcon(subBtn.createSpan({ cls: "pnx-rw-icon", attr: { "aria-hidden": "true" } }), kidIsPkg ? "folder" : "file-text");
      subBtn.createSpan({ cls: "pnx-rw-subrow-title", text: kid.title });
      const kidBadge = statusBadgeInfo(kid);
      if (kidBadge.text) subBtn.createSpan({ cls: `pnx-pill-status ${kidBadge.tone}`, text: kidBadge.text });
      const kidDesc = data.descendantCount(kid.path);
      if (kidDesc > 0) subBtn.createSpan({ cls: "pnx-rw-subrow-count", text: `${kidDesc} 篇` });
      setIcon(subBtn.createSpan({ cls: "pnx-rw-subrow-chevron", attr: { "aria-hidden": "true" } }), "chevron-right");
      subBtn.addEventListener("click", () => onNavigate(kid.path));
    }
  } else {
    subpagesEl.createEl("p", { cls: "pnx-rw-subempty", text: "暂无子文档或实验记录" });
  }
}

module.exports = {
  buildResearchData,
  extractExcerpt,
  renderResearchTree,
  renderResearchOverview,
  renderResearchDocument,
};
