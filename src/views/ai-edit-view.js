"use strict";

const { randomUUID } = require("crypto");
const { renderChatMarkdown } = require("../ai/chat-markdown.js");

const AI_EDIT_VIEW_TYPE = "pinakes-ai-edit";
const operationLabel = { append: "补充", replace: "更新", create: "新增", selection: "改写选区", cleanup: "删除依据" };

async function writeAiNoteEdit(plugin, edit, undo = false) {
  const { app } = plugin;
  const expected = undo ? edit.next : edit.original;
  const next = undo ? edit.original : edit.next;
  const state = undo ? "applied" : "pending";
  if (edit.superseded) throw new Error("已有更新的研究初稿，请从对话打开最新版本。");
  if (edit.state !== state || edit.busy) throw new Error("这份修改方案已处理。");
  edit.busy = true;
  const checkOpenEditors = () => {
    if (!undo) edit.verifyPdf?.();
    const file = app.vault.getAbstractFileByPath(edit.path);
    if (file !== edit.file || file.path !== edit.path) throw new Error("笔记已移动或删除，请重新生成方案。");
    if (plugin.browseModal?.file === file && (plugin.browseModal.editing || plugin.browseModal.isDirty?.()))
      throw new Error("论文卡片正在编辑此笔记，请保存或关闭编辑后再试。");
    for (const { view } of app.workspace.getLeavesOfType("markdown")) {
      if (view?.file !== file || view.getMode?.() === "preview") continue;
      const open = view.editor?.getValue();
      if (typeof open === "string" && open.replace(/\r\n/g, "\n") !== expected.replace(/\r\n/g, "\n"))
        throw new Error("当前编辑器有不同的内容，请保存并重新核对修改范围。");
    }
  };
  try {
    checkOpenEditors();
    if (await app.vault.read(edit.file) !== expected)
      throw new Error(undo ? "笔记在应用后有新改动，无法安全撤销。" : "笔记已修改，请重新生成方案。");
    if (!undo && !edit.backup) {
      const base = `${app.vault.configDir || ".obsidian"}/plugins/pinakes-explorer/backups`;
      const directory = `${base}/ai-edit-${randomUUID()}`;
      if (!await app.vault.adapter.exists(base)) {
        try { await app.vault.adapter.mkdir(base); }
        catch (error) { if (!await app.vault.adapter.exists(base)) throw error; }
      }
      await app.vault.adapter.mkdir(directory);
      const backup = directory + "/note.md";
      await app.vault.adapter.write(backup, expected);
      if (await app.vault.adapter.read(backup) !== expected) throw new Error("笔记备份校验失败，修改尚未应用。");
      edit.backup = backup;
    }
    await app.vault.process(edit.file, current => {
      checkOpenEditors();
      if (current !== expected) throw new Error(undo ? "笔记已有新改动，无法安全撤销。" : "笔记已修改，请重新生成方案。");
      return next;
    });
    edit.state = undo ? "undone" : "applied";
    const view = plugin.browseModal;
    if (view?.file === edit.file && !view.editing) await view.showPaper(edit.file).catch(console.warn);
    await plugin.refreshBrowseViews().catch(console.warn);
  } finally { edit.busy = false; }
}

function createAiEditView(deps) {
  const { ItemView, setIcon, animateContent } = deps;
  return class AiEditView extends ItemView {
    constructor(leaf, plugin) {
      super(leaf);
      this.plugin = plugin;
    }
    getViewType() { return AI_EDIT_VIEW_TYPE; }
    getDisplayText() { return "笔记修改"; }
    getIcon() { return "file-pen"; }
    onOpen() {
      this.contentEl.addClass("pnx");
      this.contentEl.addClass("pnx-ai-edit-view");
      this.contentEl.createEl("p", { text: "从 AI 对话打开一份笔记修改建议。" });
    }
    showEdit(turn, update) {
      this.turn = turn;
      this.edit = turn.edit;
      this.update = update;
      this.render();
    }
    async change(undo) {
      if (this.edit.busy) return;
      const buttons = [this.apply, this.undo].filter(Boolean);
      for (const button of buttons) button.disabled = true;
      try {
        await writeAiNoteEdit(this.plugin, this.edit, undo);
        this.update();
        this.refreshActions();
        animateContent(this.status, { distance: 2, duration: 180 });
        if (!undo && !this.contentEl.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
          for (const block of this.contentEl.querySelectorAll(".pnx-ai-edit-pair > div:last-child"))
            block.animate?.([{ backgroundColor: "var(--pnx-accent-soft)" }, { backgroundColor: "transparent" }], { duration: 900 });
        }
      } catch (error) {
        this.refreshActions();
        this.status.setText(error.message);
        this.status.addClass("is-error");
      }
    }
    refreshActions() {
      this.status.removeClass("is-error");
      this.status.setText({ pending: "待应用", applied: "已更新笔记", undone: "已撤销修改" }[this.edit.state]);
      this.apply.toggle(this.edit.state === "pending");
      this.undo.toggle(this.edit.state === "applied");
      this.apply.disabled = this.undo.disabled = Boolean(this.edit.busy);
    }
    render() {
      const root = this.contentEl;
      root.empty();
      const header = root.createEl("header", { cls: "pnx-ai-edit-header" });
      const heading = header.createDiv();
      heading.createEl("h2", { text: this.edit.title.replace(/^【\d{4}】\s*/, "") });
      this.status = heading.createEl("p", { attr: { role: "status", "aria-live": "polite" } });
      const actions = header.createDiv({ cls: "pnx-ai-edit-actions" });
      this.apply = actions.createEl("button", { cls: "mod-cta", text: "应用修改" });
      this.apply.addEventListener("click", () => this.change(false));
      this.undo = actions.createEl("button", { text: "撤销修改" });
      this.undo.addEventListener("click", () => this.change(true));
      const list = root.createDiv({ cls: "pnx-ai-edit-sections" });
      for (const change of this.edit.changes) {
        const section = list.createEl("section", { cls: "pnx-ai-edit-section" });
        const title = section.createEl("h3");
        title.createSpan({ text: change.title });
        title.createSpan({ cls: "pnx-ai-edit-operation", text: operationLabel[change.operation] });
        const pair = section.createDiv({ cls: "pnx-ai-edit-pair" });
        for (const [label, text] of [["修改前", change.before.trim()], [change.operation === "append" ? "新增内容" : "修改后",
          change.previewContent ?? change.content]]) {
          const column = pair.createDiv();
          column.createEl("h4", { text: label });
          const body = column.createDiv({ cls: "pnx-ai-edit-markdown" });
          if (text) renderChatMarkdown(body, text, deps);
          else body.createEl("p", { cls: "pnx-ai-edit-operation", text: "暂无正文" });
        }
        if (change.sources.length) {
          const references = section.createEl("details", { cls: "pnx-ai-edit-sources" });
          const summary = references.createEl("summary");
          setIcon(summary.createSpan({ attr: { "aria-hidden": "true" } }), "book-open");
          summary.createSpan({ text: "修改依据" });
          for (const id of change.sources) {
            const excerpt = this.turn.evidence?.get(id);
            const source = this.turn.sources?.find(item => item.id === id) || excerpt;
            if (!source) continue;
            references.createEl("p", { text: [`[${id}] ${source.title}`, source.section, source.page && `第 ${source.page} 页`,
              source.locator?.label].filter(Boolean).join(" · ") });
            if (excerpt?.body) references.createEl("pre", { text: excerpt.body });
          }
        }
        if (change.audit.length) {
          const numbers = [...new Set(change.audit.flatMap(item => item.numbers))];
          section.createEl("p", { cls: "pnx-ai-edit-audit", text: "摘录中未匹配的数字 " + numbers.join("、") });
        }
      }
      this.refreshActions();
    }
  };
}

module.exports = { AI_EDIT_VIEW_TYPE, createAiEditView, writeAiNoteEdit, operationLabel };
