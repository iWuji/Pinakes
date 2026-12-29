"use strict";

const { createAnnotationDock } = require("./pdf-translation-view.js");
const { engines, translationEngine } = require("../ai/pdf-translation.js");
const { createAnnotationStore } = require("../pdf-annotations.js");
const { translateSelection, prepareStudyEdit } = require("../ai/pdf-study.js");

const colors = { yellow: "黄", green: "绿", blue: "蓝", pink: "粉" };
const pageSelector = ".page[data-page-number]";

function normalizeRects(box, lines) {
  const result = [];
  for (const line of lines) {
    const x = Math.max(0, (line.left - box.left) / box.width);
    const y = Math.max(0, (line.top - box.top) / box.height);
    const w = Math.min(1, (line.right - box.left) / box.width) - x;
    const h = Math.min(1, (line.bottom - box.top) / box.height) - y;
    if (!(w > 0 && h > 0)) continue;
    const prev = result.at(-1);
    // Chromium can return both a span and its text box for one selected line.
    if (prev && Math.abs(y - prev.y) < h * .15 && Math.abs(h - prev.h) < h * .2 &&
        x <= prev.x + prev.w + .002 && x + w >= prev.x - .002) {
      prev.w = Math.max(prev.x + prev.w, x + w) - Math.min(prev.x, x);
      prev.x = Math.min(prev.x, x);
    } else result.push({ x, y, w, h });
  }
  return result;
}

function readSelection(root, selection) {
  if (!selection?.rangeCount || selection.isCollapsed || !root.contains(selection.anchorNode)) return;
  const layer = node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest(".textLayer");
  const start = layer(selection.anchorNode);
  if (!start) return;
  if (layer(selection.focusNode) !== start) throw new Error("请在同一页内选择要批注或翻译的文字。");
  const page = start.closest(pageSelector);
  if (!page) return;
  const quote = selection.toString().trim().replace(/([a-z])-\r?\n(?=[a-z])/g, "$1");
  const range = selection.getRangeAt(0);
  const rects = normalizeRects(start.getBoundingClientRect(), range.getClientRects());
  if (quote && rects.length) return { quote, page: Number(page.dataset.pageNumber), rects, color: "yellow" };
}

// Off-screen PDF.js text layers can still exist with a zero-sized bounding
// box. The page content box remains available even after canvas recycling.
function pageBounds(page) {
  const outer = page.getBoundingClientRect();
  return { top: outer.top + page.clientTop, left: outer.left + page.clientLeft,
    width: page.clientWidth, height: page.clientHeight };
}

function annotationPosition(area, box, rect) {
  const viewport = area.getBoundingClientRect();
  return {
    top: area.scrollTop + box.top - viewport.top + (rect.y + rect.h / 2) * box.height - area.clientHeight / 2,
    left: area.scrollLeft + box.left - viewport.left + (rect.x + rect.w / 2) * box.width - area.clientWidth / 2,
  };
}

function attach(plugin, leaf, store, changed, { setIcon, Notice, dock }) {
  const view = leaf.view, file = view.file, path = file.path;
  const root = view.contentEl, doc = root.ownerDocument, win = doc.defaultView;
  const life = new win.AbortController();
  const observe = (target, event, fn, capture = false) =>
    target.addEventListener(event, fn, { signal: life.signal, capture });
  const translator = () => engines[translationEngine(plugin.settings)];
  const fingerprint = () => view.viewer?.child?.pdfViewer?.pdfDocument?.fingerprints?.[0];
  const valid = () => !life.signal.aborted && view.file === file && file.path === path;
  const pageAt = n => root.querySelector('.page[data-page-number="' + n + '"]');
  let editor, toolbar, sidebar, task, entries = [], frame, draft, lastFingerprint, scrollFrame;
  let activeId, lastPage, pulseId, pulseTimer;
  const cards = new Map();
  const omitted = new Set();
  const notify = error => new Notice(error.message || String(error));
  const trigger = view.addAction("notebook-pen", "PDF 批注", () => dock.show(reader));
  const currentPage = () => view.viewer?.child?.pdfViewer?.pdfViewer?.currentPageNumber || plugin.contextFromLeaf(leaf)?.page;
  const reader = {
    view, path, refresh, destroy,
    get annotations() { return editor || (sidebar ??= list()); },
    cancel() {
      task?.abort();
      if (!draft?.()) close(true);
    },
  };
  const language = view.addAction("languages", "双语对照", () => bilingual.toggle());
  const { createBilingual } = require("./pdf-bilingual.js");
  const bilingual = createBilingual({
    plugin, leaf, root, language, Notice,
    onAnnotate: entry => edit({ ...entry, fingerprint: fingerprint() }),
    onHighlight: showEntry, getEntries: () => entries,
  });
  root.classList.add("pnx-reader");
  const el = (parent, tag, cls, text) => {
    const node = doc.createElement(tag);
    node.className = cls;
    if (text) node.textContent = text;
    parent.append(node);
    return node;
  };
  function button(parent, label, icon, action, cls = "") {
    const node = el(parent, "button", "pnx-pdf-btn " + cls);
    if (icon) setIcon(node, icon);
    if (cls.includes("icon-only")) node.setAttribute("aria-label", label);
    else node.append(label);
    node.onclick = action;
    return node;
  }
  function dismissToolbar() {
    toolbar?.remove();
    toolbar = null;
  }
  function close(force = false) {
    if (!force && draft?.() && !win.confirm("放弃尚未保存的批注？")) return false;
    task?.abort();
    task = draft = null;
    editor = null;
    dismissToolbar();
    dock.refresh(reader);
    return true;
  }
  function panelFor(title) {
    const panel = doc.createElement("section");
    panel.className = "pnx-pdf-panel is-docked";
    const header = el(panel, "div", "pnx-pdf-row");
    const heading = el(header, "strong", "pnx-pdf-grow", title);
    heading.title = title;
    panel.setAttribute("aria-label", title);
    return panel;
  }
  const scrollBehavior = () => win.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
  function syncPage(force = false) {
    if (!sidebar || !cards.size) return;
    const number = currentPage();
    if (!force && number === lastPage) return;
    lastPage = number;
    for (const [id, card] of cards) {
      const here = Number(card.dataset.page) === number;
      card.classList.toggle("is-current-page", here);
      card.classList.toggle("is-current-mark", id === activeId && here);
    }
  }
  function selectCard(id) {
    activeId = id;
    syncPage(true);
    const card = cards.get(id);
    if (card?.isConnected) {
      card.classList.add("is-current-mark");
      card.scrollIntoView({ block: "nearest", behavior: scrollBehavior() });
    }
  }
  async function showEntry(id) {
    if (!valid() || !close()) return;
    if (await dock.show(reader)) selectCard(id);
  }
  function markFor(id) { return doc.getElementById(trigger.id + "-" + id); }
  async function jumpTo(entry) {
    if (!valid()) return;
    if (!root.clientWidth) await plugin.app.workspace.revealLeaf(leaf);
    if (!valid()) return;
    const page = pageAt(entry.page);
    const area = page?.closest(".pdf-viewer-container");
    if (!page || !area) return new Notice("未找到原文页面，请等待 PDF 加载完成。");
    selectCard(entry.id);
    const position = annotationPosition(area, pageBounds(page), entry.rects[0]);
    const distant = Math.abs(position.top - area.scrollTop) > area.clientHeight * 2;
    area.scrollTo({ ...position, behavior: distant ? "instant" : scrollBehavior() });
    win.clearTimeout(pulseTimer);
    markFor(pulseId)?.classList.remove("is-located");
    pulseId = entry.id;
    markFor(pulseId)?.classList.add("is-located");
    pulseTimer = win.setTimeout(() => {
      markFor(pulseId)?.classList.remove("is-located");
      pulseId = null;
    }, 1850);
  }
  function invalidateList() {
    sidebar = null;
    cards.clear();
    dock.refresh(reader);
  }
  function draw() {
    if (!valid()) return;
    const fp = fingerprint();
    if (fp !== lastFingerprint) {
      lastFingerprint = fp;
      if (sidebar) invalidateList();
      root.querySelectorAll(".pnx-pdf-mark").forEach(m => m.remove());
    }
    for (const entry of entries) {
      if (entry.fingerprint && entry.fingerprint !== fp) continue;
      const page = pageAt(entry.page);
      if (!page?.querySelector(".textLayer") || doc.getElementById(trigger.id + "-" + entry.id)) continue;
      const mark = el(page, "div", "pnx-pdf-mark");
      mark.id = trigger.id + "-" + entry.id;
      mark.dataset.color = entry.color;
      if (entry.id === pulseId) mark.classList.add("is-located");
      for (const r of entry.rects) {
        const line = el(mark, "i", "");
        Object.assign(line.style, { left: r.x * 100 + "%", top: r.y * 100 + "%",
          width: r.w * 100 + "%", height: r.h * 100 + "%" });
      }
    }
  }
  trigger.id = "pnx-pdf-" + win.crypto.randomUUID();
  function refresh() {
    root.querySelectorAll(".pnx-pdf-mark").forEach(m => m.remove());
    try { entries = store.list(path); } catch (error) { notify(error); }
    trigger.setAttribute("aria-label", "PDF 批注 · " + entries.length);
    trigger.classList.toggle("has-notes", entries.length > 0);
    draw();
    bilingual.refresh();
    invalidateList();
  }
  function save(entry) {
    if (!valid()) return;
    try {
      const saved = store.save(path, entry);
      changed(path);
      close(true);
      selectCard(saved.id);
      doc.getSelection()?.removeAllRanges();
    } catch (error) { notify(error); }
  }
  async function edit(entry, translate = false) {
    if (!valid() || !close()) return;
    const panel = editor = panelFor("第 " + entry.page + " 页 · " + (translate ? "选文翻译" : "批注"));
    button(panel.firstChild, "返回批注列表", "x", () => close(), "icon-only");
    const body = el(panel, "div", "pnx-pdf-body");
    el(body, "blockquote", "pnx-pdf-quote", entry.quote);
    const result = el(body, "div", "pnx-pdf-result", entry.translation);
    const input = el(body, "textarea", "");
    input.placeholder = "写下你的想法…";
    input.value = entry.comment || "";
    input.rows = 4;
    const row = el(panel, "div", "pnx-pdf-row");
    const palette = el(row, "div", "pnx-pdf-row pnx-pdf-grow");
    const choose = color => {
      entry.color = color;
      for (const b of palette.children) b.setAttribute("aria-pressed", String(b.dataset.color === color));
    };
    for (const [color, name] of Object.entries(colors))
      button(palette, name + "色", "", () => choose(color), "icon-only swatch").dataset.color = color;
    const initial = entry.color;
    choose(initial);
    draft = () => input.value !== (entry.comment || "") || entry.color !== initial;
    if (entry.id) button(row, "删除批注", "trash-2", () => {
      if (!win.confirm("删除这条批注和高亮？")) return;
      try { store.remove(path, entry.id); changed(path); close(true); } catch (error) { notify(error); }
    }, "icon-only");
    const submit = button(row, "保存", "", () => save({ ...entry, comment: input.value.trim() }), "mod-cta");
    input.onkeydown = e => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit.click(); };
    async function run() {
      task = new AbortController();
      const { signal } = task;
      result.textContent = "正在翻译…";
      submit.disabled = translateBtn.disabled = true;
      try {
        const text = await translateSelection(plugin, entry.quote, { signal, onText: t => { result.textContent = t; } });
        if (!signal.aborted) result.textContent = entry.translation = text;
      } catch (error) {
        if (!signal.aborted) { result.textContent = entry.translation || ""; notify(error); }
      } finally {
        if (signal.aborted) result.textContent = entry.translation || "";
        submit.disabled = translateBtn.disabled = false;
      }
    }
    const translateBtn = button(body, "翻译", "languages", run);
    input.before(translateBtn);
    translateBtn.title = "使用" + translator() + "翻译这段选文";
    if (!await dock.show(reader) || editor !== panel || !valid()) return;
    if (translate) run();
    else input.focus();
  }
  function list() {
    const context = { ...plugin.contextFromLeaf(leaf) };
    const panel = panelFor(context.title || file.basename);
    el(panel.firstChild, "span", "pnx-pdf-muted", entries.length + " 条批注");
    const body = el(panel, "div", "pnx-pdf-body");
    if (!entries.length) {
      el(body, "p", "", "在 PDF 上选中文字，即可翻译、高亮或写批注。");
      return panel;
    }
    lastPage = currentPage();
    const selected = new Set();
    const actions = el(panel, "div", "pnx-pdf-row");
    if (!context?.path) {
      const notes = file.parent?.children?.filter(f => f.extension === "md" &&
        plugin.app.metadataCache.getFileCache(f)?.frontmatter?.pdf === file.name &&
        plugin.identifyAiFile(f).kind === "paper") || [];
      if (notes.length === 1) Object.assign(context, { path: notes[0].path, title: plugin.identifyAiFile(notes[0]).title });
    }
    async function exportNotes(summarize) {
      task = new AbortController();
      const { signal } = task;
      const buttons = [...body.querySelectorAll("button,input"), copy, ai];
      const label = ai.textContent;
      for (const b of buttons) b.disabled = true;
      if (summarize) ai.textContent = "凝练中…";
      try {
        const turn = await prepareStudyEdit(plugin, context, entries.filter(item => selected.has(item.id)), { summarize, signal });
        if (!signal.aborted && valid()) { await plugin.showAiNoteEdit(turn, () => {}); if (!signal.aborted) close(true); }
      } catch (error) { if (!signal.aborted) notify(error); }
      finally {
        for (const b of buttons) b.disabled = false;
        ai.textContent = label;
      }
    }
    const copy = button(actions, "摘录到笔记", "", () => exportNotes(false), "mod-cta");
    const ai = button(actions, "AI 凝练", "", () => exportNotes(true));
    ai.title = "仅发送选中的原文和个人批注，生成阅读随记预览";
    if (!context?.path) actions.replaceChildren("关联论文笔记后可整理摘录。");
    const update = () => {
      copy.disabled = ai.disabled = !selected.size;
      copy.textContent = "摘录到笔记 · " + selected.size;
    };
    for (const entry of entries) {
      const mismatch = entry.fingerprint && entry.fingerprint !== fingerprint();
      const card = el(body, "div", "pnx-pdf-item");
      if (!mismatch) {
        cards.set(entry.id, card);
        card.dataset.page = String(entry.page);
        card.classList.toggle("is-current-page", entry.page === lastPage);
        card.classList.toggle("is-current-mark", entry.page === lastPage && entry.id === activeId);
      }
      if (context?.path && !mismatch) {
        const check = el(card, "input", "");
        check.type = "checkbox";
        check.checked = !omitted.has(entry.id);
        check.setAttribute("aria-label", "选择第 " + entry.page + " 页批注");
        if (check.checked) selected.add(entry.id);
        check.onchange = () => {
          if (check.checked) { selected.add(entry.id); omitted.delete(entry.id); }
          else { selected.delete(entry.id); omitted.add(entry.id); }
          update();
        };
      }
      const jump = button(card, "", "", () => jumpTo(entry).catch(notify), "pnx-pdf-jump");
      jump.disabled = Boolean(mismatch);
      jump.dataset.color = entry.color;
      el(jump, "small", "", "第 " + entry.page + " 页" + (mismatch ? " · PDF 已更换" : ""));
      if (entry.comment) el(jump, "span", "pnx-pdf-comment", entry.comment);
      el(jump, "span", entry.comment ? "pnx-pdf-cited" : "", entry.quote);
      if (!entry.comment && entry.translation) el(jump, "span", "pnx-pdf-muted", entry.translation);
      button(card, "编辑批注", "pencil", () => edit({ ...entry }), "icon-only");
    }
    update();
    return panel;
  }
  function selection(event) {
    if (!valid() || event.target.closest(".pnx-bilingual-mirror, .pnx-pdf-panel, a,button,input,textarea")) return;
    const sel = doc.getSelection();
    let entry;
    try { entry = readSelection(root, sel); } catch (error) { notify(error); return; }
    if (!entry) {
      if (event.type !== "pointerup" || !sel?.isCollapsed) return;
      const page = event.target.closest(pageSelector);
      if (!page) return;
      const box = pageBounds(page);
      const x = (event.clientX - box.left) / box.width, y = (event.clientY - box.top) / box.height;
      const hit = entries.find(item => item.page === Number(page.dataset.pageNumber) &&
        (!item.fingerprint || item.fingerprint === fingerprint()) &&
        item.rects.some(r => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h));
      if (hit) showEntry(hit.id);
      return;
    }
    entry.fingerprint = fingerprint();
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    const anchor = { x: event.clientX ?? rect.left, y: event.clientY ?? rect.bottom };
    // Measure the completed toolbar before clamping it to the visible pane.
    dismissToolbar();
    const panel = toolbar = el(root, "section", "pnx-pdf-panel is-selection");
    panel.setAttribute("aria-label", "选文操作");
    button(panel, "翻译", "languages", () => edit(entry, true)).title = "使用" + translator() + "翻译选文";
    button(panel, "高亮", "highlighter", () => { if (close()) save(entry); });
    button(panel, "批注", "message-square-plus", () => edit(entry));
    const box = root.getBoundingClientRect();
    const y = anchor.y - box.top;
    panel.style.top = Math.max(4, y + 12 + panel.offsetHeight > box.height ? y - panel.offsetHeight - 22 : y + 12) + "px";
    panel.style.left = Math.max(6, Math.min(box.width - panel.offsetWidth - 6, anchor.x - box.left - panel.offsetWidth / 2)) + "px";
  }
  observe(root, "pointerup", e => { if (!e.button) selection(e); });
  observe(root, "keyup", e => { if (e.shiftKey && e.key.startsWith("Arrow")) selection(e); });
  observe(doc, "pointerdown", e => {
    if (!toolbar?.contains(e.target)) dismissToolbar();
  }, true);
  observe(doc, "keydown", e => {
    if (e.key !== "Escape" || e.isComposing) return;
    if (toolbar) { e.stopPropagation(); dismissToolbar(); }
    else if (editor?.contains(e.target)) { e.stopPropagation(); close(); }
  }, true);
  observe(root, "scroll", () => {
    dismissToolbar();
    if (scrollFrame || !sidebar) return;
    scrollFrame = win.requestAnimationFrame(() => { scrollFrame = null; syncPage(); });
  }, true);
  const observer = new win.MutationObserver(records => {
    if (frame || !entries.length || !records.some(r =>
      r.type === "attributes" || [...r.removedNodes].some(n => n.classList?.contains("pnx-pdf-mark")) ||
      [...r.addedNodes].some(n =>
      n.nodeType === 1 && n.matches(".textLayer,.page,.pdfViewer,.pdf-container,.canvasWrapper")))) return;
    frame = win.requestAnimationFrame(() => { frame = null; draw(); });
  });
  observer.observe(root, { childList: true, subtree: true, attributeFilter: ["data-loaded"] });
  refresh();
  return reader;
  function destroy() {
    dock.forget(reader);
    language.remove();
    life.abort();
    observer.disconnect();
    win.cancelAnimationFrame(frame);
    win.clearTimeout(pulseTimer);
    win.cancelAnimationFrame(scrollFrame);
    close(true);
    bilingual.destroy();
    trigger.remove();
    root.classList.remove("pnx-reader");
    root.querySelectorAll(".pnx-pdf-mark").forEach(m => m.remove());
  }
}

function installPdfReader(plugin, deps) {
  const { workspace, vault } = plugin.app;
  const store = createAnnotationStore(vault);
  if (!store) return;
  const dock = createAnnotationDock(plugin, deps.ItemView, deps.Notice);
  const readers = new Map();
  const changed = path => readers.forEach(reader => { if (!path || path === reader.path) reader.refresh(); });
  plugin.annotationStore = store;
  plugin.refreshAnnotations = changed;
  function sync() {
    const leaves = workspace.getLeavesOfType("pdf").filter(l => l.view?.file && l.view.contentEl && l.view.addAction);
    for (const [leaf, reader] of readers) {
      if (!leaves.includes(leaf) || leaf.view !== reader.view || leaf.view.file.path !== reader.path) {
        reader.destroy();
        readers.delete(leaf);
      }
    }
    for (const leaf of leaves) if (!readers.has(leaf)) readers.set(leaf, attach(plugin, leaf, store, changed, { ...deps, dock }));
    const active = readers.get(workspace.activeLeaf);
    if (active) dock.focus(active);
  }
  workspace.onLayoutReady(sync);
  for (const event of ["layout-change", "file-open", "active-leaf-change"])
    plugin.registerEvent(workspace.on(event, sync));
  plugin.registerEvent(vault.on("rename", (file, oldPath) => {
    if (file.extension && file.extension.toLowerCase() !== "pdf") return;
    try { if (store.rename(oldPath, file.path)) changed(); }
    catch (error) { new deps.Notice(error.message); }
    sync();
  }));
  plugin.register(() => readers.forEach(reader => reader.destroy()));
}

module.exports = { pageBounds, installPdfReader, normalizeRects, readSelection, annotationPosition };
