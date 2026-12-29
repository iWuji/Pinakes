"use strict";

const { openManagementDialog } = require("./management-dialog.js");

function openResearchAction(plugin, deps, service, entry, action) {
  const { path, title, content: original, fm, kind } = entry;
  const vault = plugin.app.vault;
  const deleting = action === "delete";
  const changed = "笔记已更改，请关闭并重新打开。";
  const card = action === "card";
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const parts = deps.splitFrontmatter(original);
  const body = parts ? parts.tail : original;
  const patch = (source, key, value) => {
    if (!parts && /^---\r?\n/.test(original)) throw new Error("请在原笔记中检查属性区。");
    return deps.patchScalarField(source || "---\n\n---\n", key, value).replace(/\r?\n/g, eol);
  };
  const header = original.slice(0, original.length - body.length);
  const write = async (file, next, expected = original) => {
    if (!file || vault.getAbstractFileByPath(path) !== file) throw new Error(changed);
    await vault.process(file, current => {
      if (current !== expected || file.path !== path) throw new Error(changed);
      return next;
    });
    service.invalidateRecord(file);
  };
  if (action === "archive") {
    return write(vault.getAbstractFileByPath(path), patch(header, "archived", fm.archived ? (entry.legacyArchive ? "false" : null) : "true") + body)
      .then(() => plugin.refreshBrowseViews());
  }
  const idea = kind === "idea" || kind === "idea_package";
  const field = idea ? "stage" : "research_status";
  const values = new Set(idea ? deps.stages.map(item => item.key) : ["待调研", "调研中", "已完成"]);
  const initialStage = fm[field] || "";
  const statusValues = new Set(["", ...values, initialStage]);
  const statusOptions = { field, values: statusValues, initialStage, label: idea ? "阶段" : "状态" };
  if (card) return openResearchCard(plugin, deps, entry, statusOptions, write, patch);
  return openManagementDialog(plugin.app, deps, deleting ? "删除" : "编辑", async dialog => {
    const { content, footerActions, button, close, closeButton, el, isOpen } = dialog;
    const file = vault.getAbstractFileByPath(path);
    if (!file || await vault.read(file) !== original) throw new Error(changed);
    if (!isOpen()) return;
    const finish = async () => {
      close();
      await plugin.refreshBrowseViews().catch(console.warn);
    };
    closeButton();
    if (deleting) {
      el(content, "strong", null, `将「${title}」移到回收站？`);
      el(content, "div", "pnx-research-path", path);
      el(content, "div", null, "只移除这篇笔记，保留附件和同目录的其他文件。");
      button(footerActions, "移到回收站", async () => {
        await service.trashResearchNote(path, original);
        await finish();
      }, { cls: "mod-warning" });
      return;
    }

    const name = content.createEl("input", { cls: "pnx-research-title", attr: { "aria-label": "标题", placeholder: "标题" } });
    name.value = title;
    const stage = renderStatus(content, statusOptions);
    const editor = content.createEl("textarea", { cls: "pnx-research-body", attr: { "aria-label": "正文", placeholder: "Markdown 正文" } });
    editor.value = body;
    const initialBody = editor.value;
    button(footerActions, "保存", async () => {
      const nextTitle = name.value.trim();
      if (!nextTitle) throw new Error("请输入标题。");
      const stageChanged = stage && stage.value !== initialStage;
      if (nextTitle === title && !stageChanged && editor.value === initialBody) return close();
      if (vault.getAbstractFileByPath(path) !== file) throw new Error(changed);
      let nextHeader = header;
      if (nextTitle !== title) nextHeader = patch(nextHeader, "title", "'" + nextTitle.replace(/'/g, "''") + "'");
      if (stageChanged) nextHeader = patch(nextHeader, field, stage.value || null);
      const nextBody = editor.value === initialBody ? body : editor.value.replace(/\r?\n/g, eol);
      if (nextHeader && nextBody && !nextHeader.endsWith("\n")) nextHeader += eol;
      await write(file, nextHeader + nextBody);
      await finish();
    }, { primary: true });
    editor.focus();
  });
}

function renderStatus(parent, { label, values, initialStage }) {
  const row = parent.createEl("label", { cls: "pnx-research-bar" });
  row.createSpan({ text: label });
  const select = row.createEl("select", { attr: { "aria-label": label } });
  for (const value of values) select.createEl("option", { text: value || "未设置", attr: { value } });
  select.value = initialStage;
  return select;
}

function researchPreview(markdown) {
  const limit = 650;
  const text = markdown.replace(/^\s*# .+?(?:\r?\n|$)/, "").trim();
  const blocks = text.split(/\r?\n[ \t]*\r?\n/);
  const excerpt = blocks.slice(0, 3).join("\n\n");
  if (excerpt.length <= limit) return blocks.length > 3 ? excerpt + "\n\n…" : excerpt;
  const bounded = excerpt.slice(0, limit);
  const paragraphEnd = bounded.lastIndexOf("\n\n");
  if (paragraphEnd >= limit / 2) return bounded.slice(0, paragraphEnd) + "\n\n…";
  return bounded.replace(/([。！？.!?])[^。！？.!?]{0,60}$/, "$1").trimEnd() + "…";
}

function openResearchCard(plugin, deps, entry, statusOptions, write, patch) {
  const { Modal, Component, MarkdownRenderer, styleModal, setIcon, animateContent, hasReadableSection } = deps;
  const modal = new Modal(plugin.app);
  styleModal(modal);
  const vault = plugin.app.vault;
  const { path, title, kind, direction, fm } = entry;
  let renderer;
  let closed = false;
  let busy = false;
  modal.onClose = () => {
    closed = true;
    if (renderer) plugin.removeChild(renderer);
    modal.contentEl.empty();
  };
  modal.onOpen = async () => {
    modal.modalEl.addClass("pnx-browse-modal");
    const root = modal.contentEl;
    root.addClass("pnx-browse");
    const top = root.createDiv({ cls: "pnx-browse-top" });
    const location = [kind === "idea" ? "研究想法" : "专题研究", direction].filter(Boolean);
    top.createDiv({ cls: "pnx-browse-breadcrumb", text: location.join(" / ") });
    const article = root.createEl("article", { cls: "pnx-browse-article", attr: { "aria-label": title } });
    const heading = article.createEl("header", { cls: "pnx-browse-heading" });
    heading.createEl("h3", { cls: "pnx-browse-title", text: title });
    const controls = heading.createDiv({ cls: "pnx-paper-controls" });
    const meta = controls.createDiv({ cls: "pnx-browse-meta" });
    const stage = renderStatus(meta, statusOptions);
    if (fm.archived) meta.createSpan({ cls: "pnx-pill-status is-muted", text: "已归档" });

    const reader = article.createDiv({ cls: "pnx-browse-reader" });
    const overview = reader.createEl("section", { cls: "pnx-browse-section" });
    overview.createEl("h4", { cls: "pnx-browse-section-title", text: "概览" });
    const prose = overview.createDiv({ cls: "pnx-browse-prose markdown-rendered pnx-research-preview" });
    const notes = reader.createEl("section", { cls: "pnx-browse-section pnx-browse-notes" });
    const notesHeading = notes.createDiv({ cls: "pnx-section-heading" });
    notesHeading.createEl("h4", { cls: "pnx-browse-section-title", text: "我的批注" });
    const renderedNotes = notes.createDiv({ cls: "pnx-browse-prose markdown-rendered" });
    const input = notes.createEl("textarea", {
      cls: "pnx-browse-editor pnx-research-notes",
      attr: { "aria-label": "批注", placeholder: "记下想法或下一步…", spellcheck: "false" },
    });
    const footer = root.createDiv({ cls: "pnx-browse-footer" });
    const actions = footer.createDiv({ cls: "pnx-browse-actions" });
    const primary = actions.createDiv({ cls: "pnx-paper-primary" });
    const feedback = footer.createDiv({ cls: "pnx-browse-status", attr: { role: "status", "aria-live": "polite" } });
    const button = (parent, label, icon, action) => {
      const el = parent.createEl("button", { cls: "pnx-paper-action", attr: { type: "button", "aria-label": label } });
      setIcon(el.createSpan({ cls: "pnx-paper-action-icon", attr: { "aria-hidden": "true" } }), icon);
      el.createSpan({ text: label });
      el.addEventListener("click", action);
      return el;
    };
    let original = entry.content;
    let base = deps.browseNoteSnapshot(original, true);
    input.value = base.notes.replace(/^\r?\n|(?:\r?\n)+$/g, "");
    let initialNotes = input.value;
    let initialStage = statusOptions.initialStage;
    const updateControls = () => {
      const dirty = stage.value !== initialStage || input.value !== initialNotes;
      stage.disabled = input.disabled = edit.disabled = busy;
      open.disabled = busy;
      save.disabled = busy || !dirty;
    };
    const run = async action => {
      if (busy || closed) return;
      busy = true;
      feedback.setText("");
      updateControls();
      try { await action(); }
      catch (error) { if (!closed) feedback.setText(error.message); }
      finally { busy = false; if (!closed) updateControls(); }
    };
    const toggleEditor = value => {
      edit.toggle(!value);
      cancel.toggle(value);
      input.toggle(value);
      renderedNotes.toggle(!value);
    };
    const edit = button(notesHeading, "编辑批注", "pencil", () => {
      toggleEditor(true);
      input.focus();
    });
    const cancel = button(notesHeading, "取消编辑", "undo-2", () => {
      if (busy) return;
      input.value = initialNotes;
      toggleEditor(false);
      edit.focus();
      updateControls();
    });
    const open = button(primary, "打开原文", "book-open", () => run(async () => {
      await saveChanges();
      await plugin.openPaperNote(vault.getAbstractFileByPath(path));
      modal.close();
    }));
    open.addClass("pnx-paper-open");
    const save = button(primary, "保存", "save", () => run(async () => {
      if (await saveChanges()) {
        toggleEditor(false);
        if (closed) return;
        await renderContent();
        if (!closed) {
          feedback.setText("已保存");
          animateContent(renderedNotes, { distance: 4, duration: 180 });
        }
      }
    }));
    save.addClass("mod-cta");
    stage.addEventListener("change", updateControls);
    input.addEventListener("input", updateControls);

    async function saveChanges() {
      const notesChanged = input.value !== initialNotes;
      const stageChanged = stage.value !== initialStage;
      if (!notesChanged && !stageChanged) return false;
      let next = original;
      if (notesChanged) {
        next = deps.patchBrowseNote(original, base, { overview: base.overview, notes: input.value }, true);
        const saved = deps.browseNoteSnapshot(next, true);
        if (saved.notesSection?.ambiguous || saved.notes.replace(/\r\n/g, "\n").trim() !== input.value.trim())
          throw new Error("批注中请使用三级或更小的标题。");
      }
      if (stageChanged) {
        const parts = deps.splitFrontmatter(next);
        const length = parts ? next.length - parts.tail.length : 0;
        next = patch(next.slice(0, length), statusOptions.field, stage.value || null) + next.slice(length);
      }
      await write(vault.getAbstractFileByPath(path), next, original);
      original = next;
      base = deps.browseNoteSnapshot(next, true);
      initialNotes = input.value;
      initialStage = stage.value;
      await plugin.refreshBrowseViews().catch(console.warn);
      return true;
    }

    async function renderContent() {
      if (renderer) plugin.removeChild(renderer);
      const component = renderer = plugin.addChild(new Component());
      const body = deps.splitFrontmatter(original)?.tail ?? original;
      const offsets = original.length - body.length;
      const excerpt = base.notesSection
        ? body.slice(0, base.notesSection.start - offsets) + body.slice(base.notesSection.end - offsets) : body;
      const preview = researchPreview(base.overview || excerpt);
      for (const [target, markdown, empty] of [
        [prose, preview, "暂无正文。"],
        [renderedNotes, base.notes, "还没有批注。"],
      ]) {
        if (closed) return;
        target.empty();
        if (hasReadableSection(markdown)) await MarkdownRenderer.render(plugin.app, markdown, target, path, component);
        else target.createEl("p", { cls: "pnx-browse-missing", text: empty });
      }
    }

    toggleEditor(false);
    await run(async () => {
      const file = vault.getAbstractFileByPath(path);
      if (!file || await vault.read(file) !== original) throw new Error("笔记已更改，请关闭并重新打开。");
      if (closed) return;
      await renderContent();
      if (!closed) animateContent(heading);
    });
  };
  modal.open();
  return modal;
}

module.exports = { openResearchAction };
