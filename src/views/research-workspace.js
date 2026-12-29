"use strict";

const { bindInlineInput } = require("../components/direct-actions.js");
const { entityLabel } = require("../components/entity-labels.js");
const { prepareSearchEntry, searchEntries, formatSearchEvidence, plainExcerpt } = require("../paper-search.js");

const { IDEA_STAGES } = require("../core/constants.js");
const { buildWikiIndex } = require("../core/wiki-index.js");
const { markdownHeadings } = require("../markdown-headings.js");
const { splitFrontmatter, parseFrontmatter } = require("../core/frontmatter.js");
const { canStartResearchDraft } = require("../ai/note-edits.js");
const { researchSections, ideaGoal, ideaNoteContent, projectProgress, patchResearchStatus, nextTasks, changeNextTasks, appendProjectProgress } = require("../research-content.js");

function extractExcerpt(markdown) {
  const raw = String(markdown || "");
  const body = (splitFrontmatter(raw)?.tail ?? raw)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[^\S\n]*$|$(?![\s\S]))/gm, "");
  const headings = markdownHeadings(body);
  const blocks = [];
  let cursor = 0;
  for (const heading of headings) {
    blocks.push(body.slice(cursor, heading.start));
    cursor = heading.contentStart;
  }
  blocks.push(body.slice(cursor));
  for (const block of blocks.join("\n\n").split(/\r?\n[ \t]*\r?\n/)) {
    const lines = block.split(/\r?\n/).filter(line => !/^\s*(?:\||!\[|>\s*\[!|\[\[.+\]\]\s*$|<[^>]+>)/.test(line))
      .join("\n")
      .replace(/^>\s*/gm, "")
      .replace(/^\s*(?:[-*+] |\d+[.)] )(?:\[[ xX]\] )?/gm, "");
    const plain = plainExcerpt(lines);
    if (!plain || /^[-|:=\s]+$/.test(plain)) continue;
    return plain.length > 140 ? plain.slice(0, 140).trimEnd() + "…" : plain;
  }
  return "";
}

function researchActivity(item) {
  const progress = item.progress[0];
  return progress ? { stamp: progress.stamp, label: "进展" } : { stamp: item.mtime || 0, label: "编辑" };
}

function renderActivity(parent, item) {
  const { stamp, label } = researchActivity(item);
  if (!stamp) return;
  const date = new Date(stamp);
  parent.createEl("time", { text: `${label} · ${updatedLabel(stamp)}`,
    attr: { datetime: date.toISOString(), title: date.toLocaleString("zh-CN") } });
}

function buildResearchData(mode, state, { parseFrontmatter, kindOfPath }) {
  const isTopic = mode === "topic";
  const allowedKinds = isTopic ? new Set(["topic_package", "topic"]) : new Set(["idea_package", "idea"]);
  const leafKind = isTopic ? "topic" : "idea";
  const pkgKind = isTopic ? "topic_package" : "idea_package";
  const libKind = isTopic ? "topic_library" : "idea_library";
  const records = state?.records || [];
  let index = state?.index;
  if (!index?.root && [...(index?.nodes.values() || [])].some(node => allowedKinds.has(node.kind))) {
    // A vault may contain research notes before it has an overview file.
    const rootNote = "【索引】研究总览.md";
    index = buildWikiIndex([...records, { path: rootNote, basename: "【索引】研究总览", content: "---\nkind: root\n---\n" }],
      { schema: state.schema, rootNote });
  }
  const nodes = index?.nodes || new Map();
  const stopKinds = new Set(["root", "topic_library", "idea_library"]);

  const rawByPath = new Map();
  for (const r of records) {
    const fm = parseFrontmatter(r.content);
    const node = nodes.get(r.path);
    const kind = fm.kind || kindOfPath(state.schema, r.path);
    if (!allowedKinds.has(kind)) continue;
    const legacyArchive = /\/archive\//i.test(r.path);
    if (legacyArchive && fm.archived == null) fm.archived = true;
    const title = entityLabel({ kind, title: fm.title, basename: r.basename });
    const excerpt = fm.summary || extractExcerpt(r.content);
    const keys = isTopic ? ["question", "conclusions", "abstract"] : ["goal", "current", "next", "progress"];
    const sections = researchSections(r.content, keys);
    const progress = isTopic ? [] : projectProgress(r.content, sections.progress);
    rawByPath.set(r.path, { ...r, fm, node, kind, title, legacyArchive, excerpt, sections, progress });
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
    const isArchived = Boolean(rec.fm.archived || chain.some(parent => rawByPath.get(parent.path)?.fm.archived));
    byPath.set(path, prepareSearchEntry({ ...rec, ancestors, chain, direction, isArchived }));
  }

  const allDocs = [...byPath.values()];
  const entries = allDocs.filter(doc => doc.kind === leafKind);
  const libNode = [...nodes.values()].find(n => n.kind === libKind) || null;

  const activeRoots = [];
  const archivedDocs = [];
  const children = new Map();
  for (const item of allDocs) {
    if (item.fm.archived) {
      archivedDocs.push(item);
      continue;
    }
    const parent = [...item.chain].reverse().find(ancestor => byPath.has(ancestor.path));
    if (!parent) {
      if (!item.isArchived) activeRoots.push(item);
    } else {
      if (!children.has(parent.path)) children.set(parent.path, []);
      children.get(parent.path).push(item);
    }
  }
  const directChildren = path => children.get(path) || [];

  const advancing = new Map();
  if (!isTopic) {
    const underway = new Set(["在做", "调研中", "方案设计", "实验中", "结果分析", "写作中"]);
    for (const item of allDocs) {
      if (item.isArchived || !underway.has(item.fm.stage)) continue;
      for (const path of item.ancestors) {
        if (!advancing.has(path)) advancing.set(path, []);
        advancing.get(path).push(item);
      }
    }
  }
  return { mode, isTopic, leafKind, pkgKind, byPath, entries, allDocs, libNode, activeRoots, archivedDocs, directChildren, advancing };
}

const UNSET_STATUS = "__unset";
const topicStatuses = ["待调研", "调研中", "已完成"];

function statusField(data) { return data.isTopic ? "research_status" : "stage"; }

function statusBadgeInfo(item, data) {
  const text = item.fm[statusField(data)] || "未设置";
  const tone = text === "已发表" ? "is-strong"
    : ["已完成", "已成稿", "已投稿"].includes(text) ? "is-done"
    : ["调研中", "方案设计", "实验中", "结果分析", "写作中", "在做"].includes(text) ? "is-active" : "is-muted";
  return { text, tone };
}

function researchStatusFilters(data) {
  const active = data.allDocs.filter(item => !item.isArchived);
  const present = new Set(active.map(item => item.fm[statusField(data)] || UNSET_STATUS));
  const order = data.isTopic ? topicStatuses : IDEA_STAGES.map(stage => stage.key);
  return [...new Set([...order, ...present])].filter(value => present.has(value))
    .map(value => [value, value === UNSET_STATUS ? "未设置" : value]);
}

function updatedLabel(stamp) {
  if (!stamp) return "";
  const date = new Date(stamp);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return "今天";
  if (date.toDateString() === yesterday.toDateString()) return "昨天";
  return date.toLocaleDateString("zh-CN", {
    month: "numeric", day: "numeric", ...(date.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}),
  });
}

function renderStatus(parent, item, data, { onStatus }) {
  const field = statusField(data);
  const current = item.fm[field] || "";
  const badge = statusBadgeInfo(item, data);
  const label = parent.createEl("label", { cls: `pnx-rw-status ${badge.tone}` });
  const color = !data.isTopic && IDEA_STAGES.find(stage => stage.key === current)?.color;
  if (color) label.style.setProperty("--pnx-rw-status-color", color);
  const select = label.createEl("select", { attr: { "aria-label": (data.isTopic ? "调研状态" : "研究阶段") + " · " + item.title } });
  const options = data.isTopic ? topicStatuses : IDEA_STAGES.filter(stage => !stage.legacy).map(stage => stage.key);
  for (const value of new Set(["", current, ...options])) {
    select.createEl("option", { text: value || "未设置", attr: { value } });
  }
  select.value = current;
  select.addEventListener("change", async () => {
    const value = select.value;
    select.disabled = true;
    try { if (value !== current) await onStatus(item, field, current, value); }
    finally { select.value = current; select.disabled = false; }
  });
  return select;
}

function renderResearchBranches(container, roots, data, {
  currentScope, domainFold, onSelect, onToggleFold, bindTopicDrop, mkBtn, setIcon, animateContent,
}) {
  const renderNode = (item, parentEl, visited = new Set()) => {
    if (!item || visited.has(item.path)) return;
    visited.add(item.path);
    const kids = data.directChildren(item.path);
    const isPkg = item.kind === data.pkgKind;
    const hasKids = kids.length > 0;
    const descCount = kids.length;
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
    if (item.kind === "topic" && !item.isArchived) bindTopicDrop?.(btn, row, item.path);

    if (hasKids) {
      groupEl = parentEl.createDiv({ cls: "pnx-rw-children" });
      groupEl.toggle(!folded);
      for (const child of kids) renderNode(child, groupEl, new Set(visited));
    }
  };

  for (const rootItem of roots) renderNode(rootItem, container);
}

function renderResearchTree(container, data, {
  currentScope, overviewActive, domainFold, archiveExpanded,
  onSelect, onOpenOverview, onToggleFold, onToggleArchive, onOpenIndex, bindTopicDrop,
  mkBtn, setIcon, animateContent,
}) {
  const allLabel = data.isTopic ? "全部专题" : "全部想法";
  const allRow = container.createDiv({ cls: "pnx-rw-row pnx-rw-root" });
  allRow.createSpan({ cls: "pnx-rw-spacer", attr: { "aria-hidden": "true" } });
  const allBtn = allRow.createEl("button", {
    cls: "pnx-rw-node" + (overviewActive ? " is-on" : ""),
    attr: { type: "button", title: allLabel, "aria-current": overviewActive ? "page" : "false" },
  });
  setIcon(allBtn.createSpan({ cls: "pnx-rw-icon", attr: { "aria-hidden": "true" } }), data.isTopic ? "book-open" : "lightbulb");
  allBtn.createSpan({ cls: "pnx-rw-label", text: allLabel });
  allBtn.createSpan({ cls: "pnx-direction-count", text: String(data.activeRoots.length) });
  allBtn.addEventListener("click", onOpenOverview);

  const heading = container.createDiv({ cls: "pnx-library-tree-heading" });
  heading.createSpan({ text: data.isTopic ? "专题目录" : "想法目录" });
  if (data.libNode) {
    const index = heading.createEl("button", { cls: "clickable-icon pnx-btn", attr: { type: "button", "aria-label": "打开索引", title: "打开索引" } });
    setIcon(index, "book-open");
    index.addEventListener("click", () => onOpenIndex(data.libNode.path));
  }

  renderResearchBranches(container, data.activeRoots, data, {
    currentScope, domainFold, onSelect, onToggleFold, bindTopicDrop, mkBtn, setIcon, animateContent,
  });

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

function startResearchEdit(parent, trigger, { text, initial = text, label, multiline, onSave, onInput, onCancel, commitOnBlur = true }) {
  trigger.hide();
  const editor = parent.createDiv({ cls: "pnx-rw-inline-editor" });
  const input = editor.createEl(multiline ? "textarea" : "input", { cls: "pnx-rw-inline-input",
    attr: { "aria-label": label, placeholder: label, ...(multiline ? { rows: "3" } : { type: "text" }) } });
  input.value = initial;
  if (onInput) input.addEventListener("input", () => onInput(input.value));
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    editor.remove();
    trigger.show();
    trigger.focus({ preventScroll: true });
  };
  const cancel = () => { onCancel?.(); close(); };
  const commit = async () => {
    if (!open || input.disabled) return;
    const replacement = input.value.trim();
    if (replacement === text.replace(/\r\n/g, "\n")) return cancel();
    input.disabled = true;
    if (await onSave(replacement)) close();
    else {
      input.disabled = false;
      input.focus();
    }
  };
  if (multiline) {
    const actions = editor.createDiv({ cls: "pnx-form-actions" });
    actions.createEl("button", { text: "取消", attr: { type: "button" } }).addEventListener("click", cancel);
    actions.createEl("button", { text: "保存", attr: { type: "button" } }).addEventListener("click", commit);
    input.addEventListener("keydown", event => {
      if (event.isComposing || input.disabled) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); }
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); return commit(); }
    });
  } else bindInlineInput(input, commit, cancel, { commitOnBlur });
  input.focus();
  return input;
}

function renderResearchTodos(parent, item, { onNext, onOpenFile, renderPreview, setIcon, todoDrafts, focusTodo }) {
  const section = item.sections.next;
  const text = section?.text || "";
  const tasks = nextTasks(section);
  if (!tasks) {
    renderPreview(parent, text);
    if (!item.isArchived) parent.createEl("button", { cls: "pnx-rw-next", text: "在原文编辑待办", attr: { type: "button" } })
      .addEventListener("click", () => onOpenFile(item.path, section.title));
    return;
  }
  const save = (change, onSaved) => onNext(item, text, changeNextTasks(section, change), onSaved);
  if (tasks.length) {
    const list = parent.createEl("ul", { cls: "pnx-rw-next-tasks" });
    for (const [index, task] of tasks.entries()) {
      const row = list.createEl("li");
      const box = row.createEl("input", { type: "checkbox", attr: { "aria-label": task.label } });
      box.checked = task.checked;
      box.disabled = item.isArchived;
      const label = plainExcerpt(task.label) || task.label;
      if (item.isArchived) row.createSpan({ text: label });
      else {
        const title = row.createEl("button", { cls: "pnx-rw-todo-label", text: label,
          attr: { type: "button", title: "编辑待办" } });
        title.addEventListener("click", () => startResearchEdit(row, title, {
          text: task.label, label: "编辑待办", commitOnBlur: false,
          onSave: replacement => save({ type: "edit", index, label: replacement }),
        }));
        box.addEventListener("change", async () => {
          box.disabled = true;
          try {
            if (!await save({ type: "toggle", index, checked: box.checked })) box.checked = task.checked;
          } finally { box.disabled = false; }
        });
      }
    }
  }
  if (item.isArchived) return;

  const form = parent.createEl("form", { cls: "pnx-rw-todo-form" });
  const input = form.createEl("input", { type: "text", placeholder: "添加待办…",
    attr: { "aria-label": "添加待办", maxlength: "500" } });
  input.value = todoDrafts.get(item.path) || "";
  if (!tasks.length && !input.value) {
    form.hide();
    const trigger = parent.createEl("button", { cls: "pnx-rw-next", text: "＋ 待办", attr: { type: "button" } });
    trigger.addEventListener("click", () => {
      trigger.hide();
      form.show();
      input.focus();
    });
  }
  const add = form.createEl("button", { cls: "clickable-icon", attr: { type: "submit", "aria-label": "添加待办", title: "添加待办" } });
  setIcon(add, "plus");
  const update = () => {
    if (input.value) todoDrafts.set(item.path, input.value);
    else todoDrafts.delete(item.path);
    add.disabled = !input.value.trim();
  };
  input.addEventListener("input", update);
  input.addEventListener("keydown", event => {
    if (event.key === "Enter" && (event.isComposing || event.keyCode === 229)) event.preventDefault();
  });
  update();
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const label = input.value.trim();
    if (!label || input.disabled) return;
    add.disabled = input.disabled = true;
    try {
      if (await save({ type: "add", label }, () => todoDrafts.delete(item.path))) focusTodo(item.path);
      else input.focus();
    } finally {
      input.disabled = false;
      add.disabled = !input.value.trim();
    }
  });
}

function renderResearchCard(parent, item, data, options) {
  const { evidence, onOpenDoc, onOpenMenu, onStatus, bindTopicDrop, setIcon } = options;
  const card = parent.createEl("article", { cls: "pnx-rw-card" });
  const meta = card.createDiv({ cls: "pnx-rw-card-meta" });
  renderStatus(meta, item, data, { onStatus });
  if (item.isArchived) meta.createSpan({ cls: "pnx-rw-archived", text: item.fm.archived ? "已归档" : "上级已归档" });
  renderActivity(meta, item);

  const actionsLabel = data.isTopic ? "专题操作" : "想法操作";
  const more = meta.createEl("button", { cls: "pnx-rw-more", attr: { type: "button", "aria-label": actionsLabel, title: actionsLabel } });
  setIcon(more, "ellipsis");
  more.addEventListener("click", event => onOpenMenu(event, item, more));
  card.addEventListener("contextmenu", event => {
    event.preventDefault();
    return onOpenMenu(event, item);
  });

  const title = card.createEl("button", { cls: "pnx-rw-card-title", text: item.title,
    attr: { type: "button", "data-research-path": item.path } });
  title.addEventListener("click", () => onOpenDoc(item.path));
  card.addEventListener("click", event => {
    if (!event.target?.closest?.("button, select, label, a, input, textarea, .pnx-rw-card-next") && !card.ownerDocument.getSelection?.()?.toString()) {
      return onOpenDoc(item.path);
    }
  });
  if (item.kind === "topic" && !item.isArchived) bindTopicDrop?.(card, card, item.path);

  if (item.chain.length && options.filtered) card.createDiv({ cls: "pnx-rw-card-context", text: item.chain.map(parent => parent.label).join(" / ") });
  const sections = item.sections;
  const addText = (label, value) => {
    const text = extractExcerpt(value);
    if (!text) return;
    const line = card.createEl("p", { cls: "pnx-rw-card-line" });
    if (label) line.createSpan({ cls: "pnx-rw-card-label", text: label });
    line.createSpan({ text });
  };
  if (data.isTopic) {
    addText("", sections.question?.text);
    addText(sections.question?.text ? "结论" : "", sections.conclusions?.text);
    if (!extractExcerpt(sections.question?.text) && !extractExcerpt(sections.conclusions?.text)) {
      addText("摘要", item.fm.summary || sections.abstract?.text || item.excerpt);
    }
  } else {
    const latest = item.progress[0]?.text || sections.current?.text;
    const goal = sections.goal?.text || item.fm.summary;
    if (extractExcerpt(latest)) addText("最新进展", latest);
    else if (extractExcerpt(goal)) addText("目标", goal);
    else addText("摘要", item.excerpt);
    const tasks = nextTasks(sections.next);
    if (tasks?.length) {
      const remaining = tasks.filter(task => !task.checked).length;
      const next = card.createDiv({ cls: "pnx-rw-card-next" });
      next.createSpan({ cls: "pnx-rw-card-label", text: remaining ? `${remaining} 项待办` : "待办已完成" });
    }
    const advancing = data.advancing.get(item.path);
    if (advancing) {
      const button = card.createEl("button", { cls: "pnx-rw-advancing", text: `进行中 ${advancing.length} 项`, attr: { type: "button" } });
      button.addEventListener("click", () => onOpenDoc(item.path, { showAdvancing: true }));
    }
  }
  if (evidence?.label) {
    card.createDiv({ cls: "pnx-rw-card-context", text: "命中" + evidence.label });
    if (evidence.excerpt) card.createEl("p", { cls: "pnx-rw-card-line", text: evidence.excerpt });
  }
}

function renderResearchOverview(container, data, options) {
  const { query, tag, status, sort, archiveOpen, onToggleArchive, onClear } = options;
  const q = String(query || "").trim();
  const filtered = Boolean(q || tag || status);
  const lastActivity = item => researchActivity(item).stamp;
  const compare = (a, b) => (sort === "recent" ? lastActivity(b) - lastActivity(a) : 0) || a.title.localeCompare(b.title, "zh-CN");
  const candidates = (filtered ? data.allDocs : data.activeRoots).filter(doc =>
    (q || !doc.isArchived) && (!status || (doc.fm[statusField(data)] || UNSET_STATUS) === status) &&
    (!tag || (doc.fm.tags || []).some(t => t.toLowerCase() === tag.toLowerCase())));
  const hits = q ? searchEntries(candidates, q) : candidates.map(entry => ({ entry, score: 0, matches: [] }));
  const ordered = hits.sort((a, b) => (sort === "relevance" ? b.score - a.score : 0) || compare(a.entry, b.entry));
  const archives = q ? ordered.filter(hit => hit.entry.isArchived) : !tag && !status
    ? [...data.archivedDocs].sort(compare).map(entry => ({ entry })) : [];
  const active = ordered.filter(hit => !hit.entry.isArchived);
  if (!active.length && !archives.length) {
    const empty = container.createDiv({ cls: "pnx-library-empty" });
    empty.createEl("p", { text: filtered ? `没有找到符合条件的${data.isTopic ? "专题" : "研究想法"}` : data.isTopic ? "暂无专题" : "暂无想法" });
    if (filtered) empty.createEl("button", { text: "清除筛选", attr: { type: "button" } }).addEventListener("click", onClear);
  }
  const renderGrid = (el, items) => {
    if (!items.length) return;
    const grid = el.createDiv({ cls: "pnx-rw-grid" });
    for (const hit of items) {
      const evidence = q ? formatSearchEvidence(hit.matches) : null;
      renderResearchCard(grid, hit.entry, data, { ...options, filtered, evidence });
    }
  };
  renderGrid(container, active);
  if (archives.length) {
    const group = container.createEl("details", { cls: "pnx-research-archive" });
    group.createEl("summary", { text: `已归档 · ${archives.length}` });
    group.open = Boolean(q || archiveOpen);
    if (!q) group.addEventListener("toggle", () => onToggleArchive(group.open));
    renderGrid(group, archives);
  }
  return [...active, ...archives].map(hit => hit.entry);
}

async function renderResearchDocument(container, item, data, {
  app, plugin, Component, MarkdownRenderer, hasReadableSection, setIcon, onNavigate, onOpenOverview,
  onCreateChild, onOpenFile, onOpenMenu, onRefresh, onStatus, onNext, onQuestion, focusQuestion, questionDrafts,
  setRenderer, progressDrafts, todoDrafts, focusTodo, disclosures, Scope,
  domainFold, onToggleFold, mkBtn, animateContent, backLabel,
}) {
  setRenderer(null);
  const doc = container.createEl("article", { cls: "pnx-rw-doc", attr: { "aria-label": item.title, "data-research-path": item.path } });
  const crumbs = doc.createDiv({ cls: "pnx-rw-crumbs" });
  const rootBtn = crumbs.createEl("button", { type: "button", text: backLabel,
    attr: { "aria-label": "返回" + backLabel } });
  setIcon(rootBtn.createSpan({ attr: { "aria-hidden": "true" } }), "chevron-left");
  rootBtn.addEventListener("click", onOpenOverview);
  const parent = item.chain[item.chain.length - 1];
  if (parent && !data.isTopic) crumbs.createEl("button", { cls: "pnx-rw-parent", type: "button", text: parent.label, attr: { title: "返回上级 · " + parent.label } })
    .addEventListener("click", () => onNavigate(parent.path));
  const moreLabel = data.isTopic ? "专题操作" : "想法操作";
  const more = crumbs.createEl("button", { cls: "pnx-rw-detail-more", attr: { type: "button", "aria-label": moreLabel, title: moreLabel } });
  setIcon(more, "ellipsis");
  more.addEventListener("click", event => onOpenMenu(event, item, more));

  const header = doc.createEl("header", { cls: "pnx-rw-header" });
  header.createEl("h2", { cls: "pnx-rw-title", text: item.title, attr: { tabindex: "-1" } });
  const meta = header.createDiv({ cls: "pnx-rw-meta" });
  renderStatus(meta, item, data, { onStatus });
  if (item.isArchived) meta.createSpan({ cls: "pnx-rw-archived", text: item.fm.archived ? "已归档" : "上级已归档" });
  renderActivity(meta, item);

  const component = plugin.addChild(new Component());
  setRenderer(component);
  const draft = !item.isArchived && item.kind === data.leafKind && typeof plugin.openResearchDraft === "function" &&
    canStartResearchDraft(item.kind, item.content);
  const renderProgressComposer = parent => {
    const draft = progressDrafts.get(item.path);
    const draftLabel = text => text?.trim() ? `草稿 · ${extractExcerpt(text) || text.trim()} · 继续编辑` : "今天有什么进展？";
    const toggle = parent.createEl("button", { cls: "pnx-rw-progress-trigger", text: draftLabel(draft?.text),
      attr: { type: "button", "aria-expanded": String(Boolean(draft?.open)) } });
    toggle.toggle(!draft?.open);
    const progress = parent.createDiv({ cls: "pnx-rw-composer" });
    progress.toggle(Boolean(draft?.open));
    const input = progress.createEl("textarea", { placeholder: "今天有什么进展？", attr: { "aria-label": "今天有什么进展？" } });
    input.value = draft?.text || "";
    const buttons = progress.createDiv({ cls: "pnx-form-actions" });
    toggle.addEventListener("click", () => {
      progressDrafts.set(item.path, { open: true, text: input.value });
      progress.show();
      toggle.hide();
      toggle.setAttribute("aria-expanded", "true");
      input.focus();
    });
    const close = () => {
      progressDrafts.set(item.path, { ...progressDrafts.get(item.path), open: false, text: input.value });
      progress.hide();
      toggle.setText(draftLabel(input.value));
      toggle.setAttribute("aria-expanded", "false");
      toggle.show();
      toggle.focus();
    };
    buttons.createEl("button", { text: "收起" }).addEventListener("click", close);
    const save = buttons.createEl("button", { cls: "mod-cta", text: "保存进展" });
    save.disabled = !input.value.trim();
    input.addEventListener("input", () => {
      progressDrafts.set(item.path, { open: true, text: input.value });
      save.disabled = !input.value.trim();
    });
    const error = progress.createDiv({ cls: "pnx-rw-save-error", attr: { role: "status" }, text: draft?.error || "" });
    const submit = async () => {
      const value = input.value.trim();
      if (!value || input.disabled) return;
      save.disabled = input.disabled = true;
      error.setText("");
      let file;
      try {
        file = app.vault.getAbstractFileByPath(item.path);
        if (!file) throw new Error("找不到笔记。");
        await app.vault.process(file, text => {
          if (file.path !== item.path || parseFrontmatter(text).archived) throw new Error("笔记已移动或归档，请重新打开。");
          return appendProjectProgress(text, value);
        });
      } catch (err) {
        const message = `保存失败，草稿已保留。${err.message}`;
        progressDrafts.set(item.path, { open: true, text: input.value, error: message });
        error.setText(message);
        input.disabled = save.disabled = false;
        input.focus();
        return;
      }
      progressDrafts.delete(item.path);
      input.value = "";
      input.disabled = false;
      save.disabled = true;
      progress.hide();
      toggle.setText(draftLabel(""));
      toggle.setAttribute("aria-expanded", "false");
      toggle.show();
      await onRefresh(file);
    };
    save.addEventListener("click", submit);
    if (Scope && app.keymap) {
      const scope = new Scope(app.scope);
      const saveShortcut = event => {
        if (event.target !== input || event.isComposing || event.keyCode === 229) return;
        void submit();
        return false;
      };
      scope.register(["Meta"], "Enter", saveShortcut);
      scope.register(["Ctrl"], "Enter", saveShortcut);
      let active = false;
      const pop = () => {
        if (!active) return;
        active = false;
        app.keymap.popScope(scope);
      };
      input.addEventListener("focus", () => {
        if (active) return;
        active = true;
        app.keymap.pushScope(scope);
      });
      input.addEventListener("blur", pop);
      component.register(pop);
    }
    input.addEventListener("keydown", event => {
      if (event.isComposing || input.disabled) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        event.stopPropagation();
        return submit();
      }
    }, { capture: true });
  };

  const renderMarkdown = (el, markdown) => {
    if (!hasReadableSection(markdown)) return;
    el.addEventListener("click", event => {
      const link = event.target?.closest?.("a.internal-link");
      const href = link?.getAttribute("data-href") || link?.getAttribute("href");
      if (!href || href.includes("#")) return;
      const target = app.metadataCache?.getFirstLinkpathDest?.(href, item.path);
      if (!target) return;
      event.preventDefault();
      if (data.byPath.has(target.path)) onNavigate(target.path);
      else onOpenFile(target.path);
    });
    return MarkdownRenderer.render(app, markdown, el, item.path, component);
  };
  const renders = [];
  const renderSection = (parent, text) => {
    if (text) renders.push(renderMarkdown(parent.createDiv({ cls: "pnx-rw-body markdown-rendered" }), text));
  };
  const content = data.isTopic ? item.content : ideaNoteContent(item.content, item.sections, item.progress);
  const rawBody = splitFrontmatter(content)?.tail ?? content;
  const duplicateTitle = markdownHeadings(rawBody).find(heading => heading.level === 1 && !rawBody.slice(0, heading.start).trim());
  const body = (duplicateTitle && [item.title, item.basename].includes(duplicateTitle.title.replace(/^【[^】]+】\s*/, ""))
    ? rawBody.slice(duplicateTitle.contentStart) : rawBody).trimStart();
  if (!data.isTopic) {
    let progressHost = doc;
    if (item.progress.length || item.sections.current?.text) {
      const field = doc.createDiv({ cls: "pnx-rw-detail-field" });
      progressHost = field;
      field.createEl("h3", { text: "当前进展" });
      const renderEntry = (parent, record) => {
        const entry = parent.createDiv({ cls: "pnx-rw-progress-entry" });
        entry.createEl("time", { text: updatedLabel(record.stamp), attr: { datetime: new Date(record.stamp).toISOString() } });
        renderSection(entry, record.text);
      };
      if (!item.progress.length) renderSection(field, item.sections.current.text);
      else {
        item.progress.slice(0, 3).forEach(record => renderEntry(field, record));
        if (item.progress.length > 3) {
          const earlier = field.createEl("details", { cls: "pnx-rw-progress-history" });
          earlier.createEl("summary", { text: `更早的记录 · ${item.progress.length - 3}` });
          item.progress.slice(3).forEach(record => renderEntry(earlier, record));
        }
      }
    } else {
      const summary = extractExcerpt(item.sections.goal?.text || item.fm.summary || body);
      if (summary) header.createEl("p", { cls: "pnx-rw-summary", text: summary });
    }
    if (!item.isArchived) renderProgressComposer(progressHost);
    if (!item.isArchived || item.sections.next?.text) {
      const next = doc.createDiv({ cls: "pnx-rw-detail-field" });
      if (item.sections.next?.text) next.createEl("h3", { text: "下一步" });
      renderResearchTodos(next, item, { onNext, onOpenFile, renderPreview: renderSection, setIcon, todoDrafts, focusTodo });
    }
  } else if (!item.isArchived && !item.sections.question?.text &&
    !hasReadableSection(body.replace(/^#{1,6}[ \t]+[^\n]*$/gm, ""))) {
    const question = doc.createDiv({ cls: "pnx-rw-detail-field" });
    const prompt = question.createEl("button", { cls: "pnx-rw-next", text: "想弄清楚什么问题？", attr: { type: "button" } });
    const start = () => {
      const draft = questionDrafts.get(item.path) || "";
      // Creation can trigger a second vault refresh before the first keystroke.
      questionDrafts.set(item.path, draft);
      return startResearchEdit(question, prompt, {
        text: "", initial: draft, label: "填写研究问题", multiline: true,
        onInput: value => questionDrafts.set(item.path, value),
        onCancel: () => questionDrafts.delete(item.path),
        onSave: value => onQuestion(item, value),
      });
    };
    prompt.addEventListener("click", start);
    if (focusQuestion || questionDrafts.has(item.path)) start();
  }

  if (draft) {
    const label = data.isTopic ? "开始深度调研" : "推演研究方案";
    const entry = doc.createEl("button", { cls: "pnx-rw-research-entry", attr: { type: "button" } });
    setIcon(entry.createSpan({ attr: { "aria-hidden": "true" } }), "sparkles");
    entry.createSpan({ text: label });
    entry.addEventListener("click", () => {
      const question = data.isTopic ? questionDrafts.get(item.path) ?? item.sections.question?.text ?? ""
        : ideaGoal(item.sections.goal);
      return plugin.openResearchDraft(item, question).catch(error => plugin.reportResearchDraftError(error));
    });
  }

  const disclosure = (key, label, parent = doc) => {
    const group = parent.createEl("details", { cls: `pnx-rw-disclosure pnx-rw-disclosure-${key}` });
    const id = `${item.path}:${key}`;
    group.open = disclosures.has(id) || (key === "note" && !disclosures.has(id + ":closed"));
    group.createEl("summary", { text: label });
    group.addEventListener("toggle", () => {
      if (group.open) {
        disclosures.add(id);
        disclosures.delete(id + ":closed");
      } else {
        disclosures.delete(id);
        disclosures.add(id + ":closed");
      }
    });
    return group;
  };
  const active = data.advancing.get(item.path);
  if (active) {
    const group = disclosure("advancing", `进行中 ${active.length} 项`);
    const list = group.createDiv({ cls: "pnx-rw-active-list" });
    for (const child of active) {
      const row = list.createEl("button", { attr: { type: "button" } });
      row.createSpan({ text: child.fm.stage });
      row.createSpan({ text: child.title });
      row.addEventListener("click", () => onNavigate(child.path));
    }
  }
  const kids = data.directChildren(item.path);
  if (kids.length) {
    const label = data.isTopic ? "子专题" : "子文档";
    const region = doc.createDiv({ cls: "pnx-rw-child-region" });
    const group = disclosure("children", data.isTopic ? `${label} · ${kids.length}` : "子文档目录", region);
    const branch = group.createEl("nav", { cls: "pnx-rw-document-tree", attr: { "aria-label": label } });
    if (!item.isArchived) {
      const add = region.createEl("button", { cls: "clickable-icon pnx-btn pnx-rw-child-add",
        attr: { type: "button", "aria-label": `新建${label}`, title: `新建${label}` } });
      setIcon(add, "plus");
      add.addEventListener("click", () => {
        group.open = true;
        disclosures.add(`${item.path}:children`);
        onCreateChild(branch, item.path);
      });
    }
    renderResearchBranches(branch, kids, data, {
      domainFold, onToggleFold, onSelect: onNavigate, mkBtn, setIcon, animateContent,
    });
  }
  if (hasReadableSection(body.replace(/^#{1,6}[ \t]+[^\n]*$/gm, ""))) {
    renderSection(data.isTopic ? doc : disclosure("note", "研究笔记"), body);
  }
  await Promise.all(renders);
  if (data.isTopic && doc.parentElement === container && container.contains(doc)) bindChapterNavigation(container, doc, crumbs, component);
}

function bindChapterNavigation(container, doc, crumbs, component) {
  const headings = [...doc.querySelectorAll("h1, h2, h3, h4, h5, h6")].filter(el => el.closest?.(".pnx-rw-body"));
  if (!headings.length) return;
  const create = tag => doc.ownerDocument.createElement(tag);
  const menu = create("details");
  menu.className = "pnx-rw-chapters";
  crumbs.insertBefore(menu, crumbs.querySelector(".pnx-rw-detail-more"));
  const current = create("summary");
  current.title = "跳转章节";
  const list = create("nav");
  list.setAttribute("aria-label", "章节目录");
  menu.append(current, list);
  const buttons = headings.map(heading => {
    const button = create("button");
    button.textContent = heading.textContent.trim();
    button.type = "button";
    button.dataset.level = heading.tagName.slice(1);
    list.append(button);
    button.addEventListener("click", () => {
      menu.open = false;
      container.scrollTop += heading.getBoundingClientRect().top - crumbs.getBoundingClientRect().bottom - 8;
      current.focus({ preventScroll: true });
      update();
    });
    return button;
  });
  let active = -2;
  const update = () => {
    const line = crumbs.getBoundingClientRect().bottom + 12;
    const index = headings.findLastIndex(heading => heading.getBoundingClientRect().top <= line);
    if (index === active) return;
    buttons[active]?.classList.remove("is-on");
    buttons[active]?.removeAttribute("aria-current");
    active = index;
    current.textContent = buttons[index]?.textContent || "目录";
    buttons[index]?.classList.add("is-on");
    buttons[index]?.setAttribute("aria-current", "location");
  };
  menu.addEventListener("toggle", () => {
    if (!menu.open) return;
    const button = buttons[active] || buttons[0];
    list.scrollTop += button.getBoundingClientRect().top - list.getBoundingClientRect().top
      - (list.clientHeight - button.offsetHeight) / 2;
  });
  menu.addEventListener("keydown", event => {
    if (!menu.open || event.isComposing) return;
    if (event.key === "Escape") {
      menu.open = false;
      current.focus({ preventScroll: true });
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const from = buttons.indexOf(event.target);
      const index = from < 0 ? active : from + (event.key === "ArrowDown" ? 1 : -1);
      buttons[Math.max(0, Math.min(index, buttons.length - 1))].focus();
    } else return;
    event.stopPropagation();
    event.preventDefault();
  });
  const dismiss = event => { if (menu.open && !menu.contains(event.target)) menu.open = false; };
  const owner = doc.ownerDocument;
  container.addEventListener("scroll", update);
  owner.addEventListener("pointerdown", dismiss, true);
  owner.addEventListener("focusin", dismiss);
  component.register(() => {
    container.removeEventListener("scroll", update);
    owner.removeEventListener("pointerdown", dismiss, true);
    owner.removeEventListener("focusin", dismiss);
  });
  update();
}

async function updateResearchStatus(app, item, field, expected, value) {
  const file = app.vault.getAbstractFileByPath(item.path);
  if (!file) throw new Error("找不到笔记。");
  await app.vault.process(file, text => {
    if (file.path !== item.path || (parseFrontmatter(text)[field] || "") !== expected) throw new Error("状态已更改，请刷新后重试。");
    return patchResearchStatus(text, field, value || null);
  });
  return file;
}

module.exports = {
  buildResearchData,
  bindChapterNavigation,
  extractExcerpt,
  renderResearchTree,
  renderResearchOverview,
  renderResearchDocument,
  researchStatusFilters,
  updateResearchStatus,
};
