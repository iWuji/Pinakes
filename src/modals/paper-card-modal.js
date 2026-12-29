"use strict";

const { entityLabel, paperDisplayTitle, paperAuthorByline, paperPublication } = require("../components/entity-labels.js");
const { directionPicker } = require("../components/directions.js");
const { bindInlineInput, bindPdfDrop } = require("../components/direct-actions.js");
const { pdfEvidence } = require("../pdf-evidence.js");
const { markdownHeadings } = require("../markdown-headings.js");

function createPaperCardModal({ Modal, Notice, Component, TFile, MarkdownRenderer, setIcon, styleModal, VIEW_TYPE, READING_UNREAD, readingSession, paperDrafts, editConflict, animateContent, hasReadableSection, browseNoteSnapshot, patchBrowseNote, parseFrontmatter, splitFrontmatter, patchScalarField, posixDirname, libraryService, yamlValue, saveTitle }) {
  return class PaperCardModal extends Modal {
    constructor(app, plugin, initialPath = null, resume = false, initialPosition = null, context = {}) {
      super(app);
      styleModal(this);
      this.plugin = plugin;
      this.file = null;
      this.busy = false;
      this.closed = false;
      this.initialPath = initialPath;
      this.resume = resume;
      this.initialPosition = initialPosition;
      this.context = context;
      this.editing = null;
    }

    onOpen() {
      this.modalEl.addClass("pnx-browse-modal");
      const el = this.contentEl;
      el.addClass("pnx-browse");
      this.keyWindow = el.ownerDocument?.defaultView;
      this.onCardEscape = event => {
        if (event?.key !== "Escape" || event.isComposing || event.keyCode === 229 || !el.contains(event.target)) return;
        const editingInline = this.editing === "metadata" && this.inlineField;
        if (!this.directionPicker?.open && !editingInline && this.editing !== "notes") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (this.busy) return true;
        if (this.directionPicker?.open) {
          this.directionPicker.open = false;
          this.breadcrumb.focus();
        } else if (this.editing === "notes") {
          return this.finishNotesEdit();
        } else {
          return this.cancelInlineField(this.inlineField);
        }
        return true;
      };
      this.keyWindow?.addEventListener("keydown", this.onCardEscape, true);
      el.addEventListener("pointerdown", event => {
        if (this.directionPicker?.open && !this.directionSlot.contains(event.target)) this.directionPicker.open = false;
      });
      const { mode } = this.context;
      const shuffling = mode === "shuffle";
      el.toggleClass("is-shuffle", shuffling);
      const top = el.createDiv({ cls: "pnx-browse-top" });
      const topLeft = top.createDiv({ cls: "pnx-browse-top-left" });
      if (shuffling) {
        const label = topLeft.createDiv({ cls: "pnx-browse-shuffle-label" });
        setIcon(label.createSpan({ attr: { "aria-hidden": "true" } }), "shuffle");
        label.createSpan({ text: "刷一刷" });
      }
      this.directionSlot = topLeft.createDiv({ cls: "pnx-paper-direction" });
      this.breadcrumb = this.directionSlot.createEl("button", { cls: "pnx-browse-breadcrumb", text: "论文卡片", attr: {
        type: "button", "aria-label": "修改研究方向",
      } });
      this.breadcrumb.addEventListener("click", () => this.openInlineDirection());
      this.poolEl = topLeft.createDiv({ cls: "pnx-browse-pool" });
      const topTools = top.createDiv({ cls: "pnx-browse-top-tools", attr: { role: "group", "aria-label": "论文工具" } });
      this.article = el.createEl("article", { cls: "pnx-browse-article", attr: { tabindex: "-1" } });
      this.article.addEventListener("scroll", () => {
        if (this.editing || this.restoringPosition || !this.file) return;
        if (this.positionTimer) globalThis.clearTimeout(this.positionTimer);
        this.positionTimer = globalThis.setTimeout(() => {
          this.positionTimer = null;
          this.rememberPosition().catch((error) => this.status.setText("阅读位置暂未保存：" + error.message));
        }, 350);
      });
      const heading = this.heading = this.article.createEl("header", { cls: "pnx-browse-heading" });
      const titleRow = heading.createDiv({ cls: "pnx-paper-title-row" });
      this.title = titleRow.createEl("h3", { cls: "pnx-browse-title" });
      const identity = heading.createDiv({ cls: "pnx-paper-identity" });
      const venueRow = identity.createDiv({ cls: "pnx-paper-identity-part" });
      this.venueEl = venueRow.createEl("button", { cls: "pnx-browse-venue", attr: { type: "button", "aria-label": "编辑发表信息" } });
      this.venueEl.addEventListener("click", () => this.editSection("metadata", "venue"));
      const authorRow = identity.createDiv({ cls: "pnx-paper-identity-part" });
      this.info = authorRow.createDiv({ cls: "pnx-card-authors" });
      const controls = heading.createDiv({ cls: "pnx-paper-controls" });
      this.meta = controls.createDiv({ cls: "pnx-browse-meta" });
      this.links = controls.createDiv({ cls: "pnx-paper-links" });
      this.tagBar = heading.createDiv({ cls: "pnx-paper-tags" });
      this.metadata = heading.createDiv({ cls: "pnx-paper-metadata-editor" });
      this.inlineFields = {};
      const field = (key, parent, label, placeholder, display, tag = "input") => {
        const input = parent.createEl(tag, { cls: "pnx-form-input pnx-paper-inline-input", attr: { "aria-label": label, placeholder } });
        input.addEventListener("input", () => this.updateDirty());
        input.hide();
        if (display) {
          const edit = this.button(parent, "编辑" + label, () => this.editSection("metadata", key));
          edit.addClass("pnx-paper-inline-trigger");
          this.inlineFields[key] = { input, display, edit };
          bindInlineInput(input, () => this.commitInlineField(key), () => this.cancelInlineField(key));
        }
        return input;
      };
      this.titleInput = field("title", titleRow, "论文标题", "论文原题", this.title, "textarea");
      this.titleInput.setAttribute("rows", "1");
      this.venueInput = field("venue", venueRow, "发表信息", "期刊或会议", this.venueEl);
      this.authorsInput = field("authors", authorRow, "作者", "用逗号分隔", this.info);
      this.summaryInput = field("summary", this.metadata, "一句话简介", "概括论文的问题与方法", null, "textarea");
      this.reader = this.article.createDiv({ cls: "pnx-browse-reader" });
      this.sections = {};
      for (const [key, title] of [["overview", "整体综述"], ["notes", "阅读随记"]]) {
        if (key === "notes") {
          this.detail = this.reader.createEl("details", { cls: "pnx-browse-section pnx-paper-details" });
          const detailSummary = this.detail.createEl("summary");
          detailSummary.createSpan({ text: "论文细节" });
          this.detailCount = detailSummary.createSpan({ cls: "pnx-paper-section-count" });
          setIcon(detailSummary.createSpan({ cls: "pnx-paper-details-chevron", attr: { "aria-hidden": "true" } }), "chevron-right");
          this.detailToc = this.detail.createEl("nav", { cls: "pnx-paper-toc", attr: { "aria-label": "论文细节目录" } });
          this.detailBody = this.detail.createDiv({ cls: "pnx-browse-prose markdown-rendered" });
          this.detail.addEventListener("toggle", () => this.renderDetails().catch(error => this.status.setText(error.message)));
          this.evidence = this.reader.createEl("details", { cls: "pnx-paper-evidence" });
          const summary = this.evidence.createEl("summary");
          setIcon(summary.createSpan({ cls: "pnx-inline-icon", attr: { "aria-hidden": "true" } }), "bookmark");
          summary.createSpan({ text: "原文定位" });
          this.evidenceCount = summary.createSpan({ cls: "pnx-evidence-count" });
          this.evidenceRows = this.evidence.createDiv({ cls: "pnx-evidence-rows" });
          this.evidence.hide();
          this.evidence.addEventListener("toggle", () => this.renderEvidence().catch(error => this.status.setText(error.message)));
        }
        const section = this.reader.createEl("section", { cls: "pnx-browse-section pnx-browse-" + key });
        const header = section.createDiv({ cls: "pnx-section-heading" });
        const titleEl = header.createEl("h4", { cls: "pnx-browse-section-title" });
        const edit = this.button(header, "编辑" + title, () => this.editSection(key));
        const editLabel = edit.createSpan({ cls: "pnx-block-edit-label", text: "编辑" });
        titleEl.setText(title);
        const content = section.createDiv({ cls: "pnx-browse-prose markdown-rendered" });
        const input = section.createEl("textarea", {
          cls: "pnx-browse-editor", attr: { "aria-label": title + " Markdown 内容", spellcheck: "false" },
        });
        input.addEventListener("input", () => {
          this.resizeEditor(input);
          this.updateDirty();
          if (key === "notes") this.queueNotesSave();
        });
        if (key === "notes") {
          input.addEventListener("blur", () => this.autosaveNotes());
          input.addEventListener("keydown", event => {
            if (event.key !== "Escape" || event.isComposing || this.busy) return;
            event.preventDefault(); event.stopPropagation();
            return this.finishNotesEdit();
          });
        }
        this.sections[key] = { titleEl, content, input, edit, editLabel, section };
      }
      this.selectionTools = this.reader.createDiv({ cls: "pnx-paper-selection-tools", attr: { role: "group", "aria-label": "选区操作" } });
      this.selectionTools.hide();
      this.reader.addEventListener("pointerup", () => this.showSelectionTools());
      this.reader.addEventListener("keyup", () => this.showSelectionTools());
      const footer = el.createDiv({ cls: "pnx-browse-footer" });
      const actions = footer.createDiv({ cls: "pnx-browse-actions" });
      const primary = this.primary = actions.createDiv({ cls: "pnx-paper-primary", attr: { role: "group", "aria-label": "阅读操作" } });
      this.editActions = actions.createDiv({ cls: "pnx-browse-edit-actions" });
      this.saveButton = this.button(this.editActions, "保存修改", () => this.run(async () => {
        const section = this.sections[this.editing];
        await this.savePending(); this.editing = null; await this.renderBody(); this.updateEditor();
        if (section) animateContent(section.content, { distance: 4, duration: 180 });
      }));
      this.saveButton.addClass("mod-cta");
      this.discardButton = this.button(this.editActions, "取消", () => this.run(() => this.discardDraft()));
      this.draftActions = footer.createDiv({ cls: "pnx-draft-actions" });
      this.restoreButton = this.button(this.draftActions, "恢复草稿", event => {
        const groups = this.draftGroups();
        if (groups.length <= 1) return this.run(() => this.restoreDraft(groups[0]));
        return this.plugin.showMenu(event, groups.map(key => [
          { overview: "整体综述", notes: "阅读随记", metadata: "论文信息" }[key], "file-pen", () => this.run(() => this.restoreDraft(key)),
        ]), this.restoreButton);
      });
      this.compareButton = this.button(this.draftActions, "查看对比", () => this.run(() => this.compareDraft()));
      this.keepButton = this.button(this.draftActions, "保留草稿", () => this.run(async () => {
        await this.persistDraft();
        this.editing = null;
        await this.showPaper(this.file);
        this.status.setText("草稿已保存在本机。可随时恢复。");
      }));
      this.latestButton = this.button(this.draftActions, "使用最新版本", () => this.run(() => this.discardDraft()));
      this.comparison = this.article.createDiv({ cls: "pnx-browse-reader pnx-draft-comparison" });
      this.comparison.hide();
      this.updateDraftActions();
      this.askButton = this.button(primary, "问 AI", () => this.askPaper());
      this.askButton.addClass("pnx-paper-ask");
      this.pdfButton = this.button(primary, "PDF", () => this.run(async () => {
        await this.savePending();
        const pdf = this.pdfPath && this.app.vault.getAbstractFileByPath(this.pdfPath);
        if (!pdf) return this.plugin.openPdfDialog(this.file.path, null, () => this.run(() => this.showPaper(this.file)));
        await this.rememberPosition();
        const leaf = await this.plugin.openPdfPage(pdf.path);
        this.aiKeepContext = true;
        this.closed = true;
        super.close();
        this.plugin.trackAiLeaf(leaf);
      }));
      this.replacePdfButton = this.button(this.links, "补充／替换 PDF", () => this.run(async () => {
        await this.savePending();
        await this.plugin.openPdfDialog(this.file.path, null, () => this.run(() => this.showPaper(this.file)));
      }));
      this.reviewButton = this.button(this.links, "查看 AI 改动", () => this.plugin.openPaperAiTask(this.file.path, true));
      bindPdfDrop(el, files => this.run(async () => {
        if (files.length !== 1) throw new Error("一次关联一份原文 PDF。");
        await this.savePending();
        await this.plugin.openPdfDialog(this.file.path, files[0], () => this.run(() => this.showPaper(this.file)));
      }), { enabled: () => !!this.file && !this.busy, onError: error => this.status.setText(error.message) });
      this.openButton = this.button(primary, "打开完整笔记", () => this.run(async () => {
        await this.savePending();
        await this.plugin.openPaperNote(this.file, false, this.readingPosition());
        this.closed = true;
        super.close();
      }));
      this.graphButton = this.button(this.links, "图谱", () => this.run(async () => {
        await this.savePending();
        await this.plugin.activateView();
        const leaf = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
        if (leaf) {
          await leaf.view.reindexAndRender?.();
          leaf.view.selectNode?.(this.file.path);
        }
        this.closed = true;
        super.close();
      }));
      this.previousButton = this.button(primary, "上一篇", () => this.run(() => this.nextPaper(-1)));
      this.previousButton.toggle(shuffling);
      this.nextButton = this.button(primary, mode === "queue" ? "阅读下一篇" : "换一篇", () => this.run(() => this.nextPaper()));
      this.nextButton.addClass("pnx-paper-next");
      this.openButton.addClass("pnx-paper-open");
      this.openButton.toggleClass("mod-cta", ["library", "search"].includes(mode));
      this.nextButton.toggleClass("mod-cta", !mode || mode === "shuffle" || mode === "queue");
      this.nextButton.toggle(mode === "queue" || shuffling);
      this.moreButton = this.button(topTools, "更多操作", (event) => {
        if (!this.file) return;
        const actions = this.plugin.paperActions(this.file.path, {
          card: true,
          remove: () => this.run(async () => {
            await this.savePending();
            await this.plugin.openDeletePaper(this.file.path, () => { this.closed = true; super.close(); });
          }),
        });
        this.plugin.showMenu(event, actions.map(item => {
          if (!item) return null;
          const [label, icon, action] = item;
          return [label, icon, label === "删除论文" ? action : () => this.run(async () => { await this.savePending(); await action(); })];
        }), this.moreButton);
      });
      this.status = footer.createDiv({ cls: "pnx-browse-status", attr: { role: "status", "aria-live": "polite" } });
      return this.run(async () => {
        if (shuffling) {
          await this.showDiscovery({ path: this.initialPath });
          return;
        }
        if (this.initialPath) {
          const file = this.app.vault.getAbstractFileByPath(this.initialPath);
          if (file instanceof TFile) {
            this.poolEl.setText("");
            if (this.closed) return;
            await this.showPaper(file);
            const target = this.context.searchTarget;
            if (target && !this.closed) {
              const section = this.sections[target.name]?.content;
              const paragraphs = section?.querySelectorAll("p, li, td, blockquote, pre, h1, h2, h3, h4, h5, h6") || [];
              const hit = Array.from(paragraphs).find(el => el.textContent.normalize("NFKC").toLowerCase().includes(target.term)) || section;
              hit?.scrollIntoView?.({ block: "center" });
              hit?.addClass("pnx-search-target");
            }
            if (this.context.editMetadata) {
              if (this.draftGroups().includes("metadata")) await this.restoreDraft("metadata");
              this.editing = "metadata"; this.updateEditor(); this.titleInput.focus();
            }
            return;
          }
        }
        this.showEmpty();
      });
    }

    button(parent, label, action) {
      const button = parent.createEl("button", { cls: "pnx-paper-action", attr: { type: "button", "aria-label": label } });
      this.actionLabel(button, label);
      button.addEventListener("click", action);
      return button;
    }

    actionLabel(button, label) {
      const icons = { "编辑内容": "pencil", "保存并预览": "check", "保存修改": "save", "重新载入": "refresh-cw",
        "放弃修改": "undo-2", "打开完整笔记": "book-open", "问 AI": "message-square", "图谱": "network", "换一篇": "shuffle", "上一篇": "chevron-left", "PDF": "file-text", "更多操作": "ellipsis", "编辑整体综述": "pencil", "编辑阅读随记": "pencil",
        "编辑论文标题": "pencil", "编辑作者": "pencil", "编辑发表信息": "pencil", "添加 PDF": "file-plus", "补充／替换 PDF": "file-plus", "删除论文": "trash-2" };
      button.empty();
      if (icons[label]) {
        const icon = button.createSpan({ cls: "pnx-paper-action-icon", attr: { "aria-hidden": "true" } });
        setIcon(icon, icons[label]);
      }
      button.createSpan({ cls: "pnx-paper-action-label" }).setText(label);
      button.setAttribute("aria-label", label);
    }

    async run(action) {
      if (this.busy || this.closed) return;
      this.busy = true;
      this.updateControls();
      try {
        await action();
      } catch (error) {
        this.closeRequested = false;
        this.status.setText(error.message);
        if (error.code === "PINAKES_EDIT_CONFLICT") {
          this.conflict = true;
          await this.persistDraft().catch(draftError => {
            this.status.setText(error.message + " 草稿写入失败，仍保留在当前窗口。");
            console.warn(draftError);
          });
          this.updateDraftActions();
        }
      } finally {
        this.busy = false;
        if (!this.closed) this.updateControls();
        if (this.closeRequested) {
          this.closeRequested = false;
          this.close();
        }
      }
    }

    loadEditors() {
      for (const [key, input] of Object.entries(this.metadataInputs())) input.value = this.metadataBase?.[key] || "";
      for (const key of ["overview", "notes"]) {
        const section = this.sections[key];
        const value = this.base && hasReadableSection(this.base[key]) ? this.base[key].trim() : "";
        if (section.input.value !== value) section.input.value = value;
        section.loadedValue = section.input.value;
        section.titleEl.setText(key === "overview" ? "整体综述" : "阅读随记");
      }
    }

    draft() {
      const result = {};
      for (const key of ["overview", "notes"]) {
        const section = this.sections[key];
        // textarea 会归一换行；未编辑的章节保持磁盘原文。
        result[key] = this.base && section.input.value === section.loadedValue ? this.base[key] : section.input.value;
      }
      return result;
    }

    isDirty() {
      const draft = this.draft();
      return !!this.base && (draft.overview !== this.base.overview || draft.notes !== this.base.notes);
    }

    dirty() { return this.isDirty() || this.metadataChanges().length > 0; }

    captureDraft() {
      const sections = {};
      const draft = this.draft();
      for (const key of ["overview", "notes"]) {
        if (draft[key] === this.base[key]) continue;
        const section = this.base[key + "Section"];
        sections[key] = { before: this.base[key], value: draft[key], exists: !!section, ambiguous: !!section?.ambiguous };
      }
      const metadata = Object.fromEntries(this.metadataChanges().map(([key, value]) => [key, { before: this.metadataBase[key], value }]));
      return { editing: this.editing, sections, metadata };
    }

    async persistDraft() {
      clearTimeout(this.draftTimer);
      this.draftTimer = null;
      if (!this.file || !this.base || (!this.dirty() && !this.activeDraft && !this.draftWrite)) return;
      const draft = this.captureDraft();
      const path = this.file.path;
      const pending = (this.draftWrite || Promise.resolve()).then(async () => {
        await paperDrafts(this.plugin).put(path, draft, this.activeDraft);
        this.activeDraft = draft;
      });
      this.draftWrite = pending.catch(() => {});
      await pending;
    }

    draftGroups() {
      return [...Object.keys(this.storedDraft?.sections || {}),
        ...(Object.keys(this.storedDraft?.metadata || {}).length ? ["metadata"] : [])];
    }

    updateDraftActions() {
      this.restoreButton?.toggle(this.draftGroups().length > 0 && !this.editing);
      this.compareButton?.toggle(!!this.conflict);
      this.compareButton?.toggleClass("mod-cta", !!this.conflict);
      this.saveButton?.toggleClass("mod-cta", !this.conflict);
      this.keepButton?.toggle(!!this.conflict);
      this.latestButton?.toggle(!!this.conflict);
    }

    async restoreDraft(key) {
      if (!key || !this.file) return;
      const target = this.file;
      await this.showPaper(target);
      if (!this.draftGroups().includes(key)) return;
      const item = key === "metadata" ? { metadata: this.storedDraft.metadata } : { sections: { [key]: this.storedDraft.sections[key] } };
      for (const [key, delta] of Object.entries(item.sections || {})) {
        if (!this.sections[key] || this.base[key].trim() === delta.value.trim()) continue;
        const section = this.sections[key];
        this.conflict ||= this.base[key] !== delta.before || !!this.base[key + "Section"] !== delta.exists;
        this.base[key] = delta.before;
        this.base[key + "Section"] = delta.exists ? { ambiguous: delta.ambiguous } : null;
        section.loadedValue = delta.before.trim();
        section.input.value = delta.value;
      }
      for (const [key, delta] of Object.entries(item.metadata || {})) {
        const input = this.metadataInputs()[key];
        if (!input || this.metadataBase[key] === delta.value) continue;
        this.conflict ||= this.metadataBase[key] !== delta.before;
        this.metadataBase[key] = delta.before;
        input.value = delta.value;
      }
      this.activeDraft = item;
      if (this.dirty()) {
        this.editing = key;
        this.status.setText(this.conflict ? "原笔记已有更新，可查看对比。" : "已恢复本机草稿。");
      } else {
        await paperDrafts(this.plugin).clear(target.path, item);
        this.activeDraft = null;
        this.storedDraft = await paperDrafts(this.plugin).get(target.path);
      }
      this.updateEditor();
    }

    async compareDraft() {
      const item = this.captureDraft();
      const raw = await this.app.vault.read(this.file);
      const current = browseNoteSnapshot(raw);
      const fields = this.readMetadata(parseFrontmatter(raw));
      const changes = [
        ...Object.entries(item.sections).map(([key, delta]) => [key === "notes" ? "阅读随记" : "整体综述", current[key], delta.value]),
        ...Object.entries(item.metadata).map(([key, delta]) =>
          [{ title: "论文标题", authors: "作者", venue: "录用状态", summary: "一句话简介" }[key], fields[key], delta.value]),
      ];
      this.comparison.empty();
      this.comparison.createEl("h4", { text: "草稿对比" });
      for (const [label, latest, draft] of changes) {
        this.comparison.createEl("h5", { text: label });
        const pair = this.comparison.createDiv({ cls: "pnx-draft-pair" });
        for (const [caption, text] of [["磁盘最新内容", latest], ["你的草稿", draft]]) {
          const column = pair.createDiv();
          column.createEl("strong", { text: caption });
          column.createEl("pre", { text: text || "（空）" });
        }
      }
      this.comparison.show();
      this.comparison.scrollIntoView?.({ block: "nearest" });
    }

    async discardDraft({ quiet = false } = {}) {
      clearTimeout(this.draftTimer);
      if (!this.file) return;
      await this.draftWrite;
      await paperDrafts(this.plugin).clear(this.file.path, this.activeDraft);
      this.conflict = false;
      this.storedDraft = null;
      this.comparison.hide();
      this.activeDraft = null;
      this.editing = null;
      this.loadEditors();
      this.updateEditor();
      try {
        await this.showPaper(this.file);
        this.status.setText(quiet ? "" : "已载入当前笔记。");
      } catch (error) {
        this.status.setText("草稿已丢弃。读取笔记失败：" + error.message);
      }
    }

    updateDirty() {
      this.status.setText(this.dirty() && this.editing !== "notes" ? "草稿暂存到本机，保存后写入笔记。" : "");
      clearTimeout(this.draftTimer);
      if (this.dirty() || this.activeDraft) this.draftTimer = setTimeout(() => {
        this.persistDraft().catch(error => this.status.setText("草稿暂存失败：" + error.message));
      }, 300);
      this.updateControls();
    }

    updateControls() {
      for (const button of this.contentEl.querySelectorAll("button")) button.disabled = this.busy;
      for (const button of [this.openButton, this.askButton, this.graphButton, this.discardButton, this.pdfButton, this.moreButton, ...Object.values(this.sections).map(section => section.edit)])
        button.disabled = this.busy || !this.file;
      this.saveButton.disabled = this.busy || !this.file || !(this.isDirty() || this.metadataChanges().length || this.pendingIndexDir);
      if (this.context.mode === "queue") this.nextButton.disabled = this.busy || !this.nextQueuedFile();
      if (this.context.mode === "shuffle") {
        this.previousButton.disabled = this.busy || !this.discoverySelection?.canBack;
        this.nextButton.disabled = this.busy || !this.discoverySelection?.canNext;
        const focused = this.article.ownerDocument.activeElement;
        if (!this.busy && (focused === this.previousButton || focused === this.nextButton) && focused.disabled)
          this.article.focus({ preventScroll: true });
      }
      for (const input of Object.values(this.metadataInputs())) input.disabled = this.busy;
      for (const section of Object.values(this.sections)) section.input.disabled = this.busy || !this.file;
      this.contentEl.setAttribute("aria-busy", String(this.busy));
    }

    async editSection(key, inlineField = null) {
      let input;
      await this.run(async () => {
        if (this.editing === key && this.inlineField === inlineField) return;
        if (this.editing) { await this.savePending(); await this.renderBody(); }
        else await this.rememberPosition();
        if (this.draftGroups().includes(key)) await this.restoreDraft(key);
        else this.editing = key;
        if (!this.editing) this.editing = key;
        this.inlineField = inlineField && !this.metadataChanges().some(([field]) => field !== inlineField) ? inlineField : null;
        if (this.inlineField === "title") this.titleInput.value = paperDisplayTitle(this.titleInput.value || this.file.basename);
        this.updateEditor();
        input = key === "metadata" ? this.metadataInputs()[this.inlineField || "title"] : this.sections[key].input;
        animateContent(input, { distance: 2, duration: 120 });
      });
      input?.focus();
    }

    commitInlineField(key) {
      if (this.editing !== "metadata" || this.inlineField !== key || this.busy || this.conflict) return;
      return this.run(async () => {
        await this.savePending({ quiet: true });
        this.editing = this.inlineField = null;
        this.updateEditor();
      });
    }

    cancelInlineField(key) {
      if (this.editing === "metadata" && this.inlineField === key && !this.busy)
        return this.run(() => this.discardDraft({ quiet: true }));
    }

    updateEditor() {
      const editingMetadata = this.editing === "metadata";
      const inline = editingMetadata && this.inlineField;
      for (const [key, field] of Object.entries(this.inlineFields)) {
        const active = editingMetadata && (!inline || inline === key);
        field.input.toggle(active);
        field.display.toggle(!active);
        field.edit.toggle(!this.editing && !!this.file);
      }
      for (const [key, section] of Object.entries(this.sections)) {
        const active = this.editing === key;
        section.input.toggle(active);
        section.content.toggle(!active);
        section.edit.toggle(!active && !!this.file);
        if (active) this.resizeEditor(section.input);
      }
      this.editActions.toggle(!!this.editing && (!inline || this.conflict));
      this.primary.toggle(!this.editing || !!inline);
      this.meta.toggle(!this.editing || !!inline);
      this.links.toggle(!this.editing || !!inline);
      this.moreButton.toggle(!this.editing);
      this.tagBar.toggle(!this.editing);
      this.breadcrumb.disabled = !this.file || this.busy;
      this.updateDraftActions();
      const needsSource = this.base && !hasReadableSection(this.base.overview) &&
        (!this.pdfPath || !this.app.vault.getAbstractFileByPath(this.pdfPath));
      const browsing = !this.editing && !needsSource;
      this.openButton.toggleClass("mod-cta", browsing && ["library", "search"].includes(this.context.mode));
      this.nextButton.toggleClass("mod-cta", browsing && [undefined, "shuffle", "queue"].includes(this.context.mode));
      this.metadata.toggle(editingMetadata && !inline);
      this.summaryInput.toggle(editingMetadata && !inline);
    }

    metadataInputs() {
      return { title: this.titleInput, authors: this.authorsInput, venue: this.venueInput, summary: this.summaryInput };
    }

    readMetadata(fm) {
      return { title: fm.title || "", authors: (fm.authors || []).join(", "), venue: fm.venue || "", summary: fm.summary || "" };
    }

    metadataChanges() {
      return Object.entries(this.metadataInputs()).map(([key, input]) => [key, input.value.trim()])
        .filter(([key, value]) => {
          const original = (this.metadataBase?.[key] || "").trim();
          if (key === "title" && this.inlineField === "title")
            return paperDisplayTitle(value) !== paperDisplayTitle(original || this.file.basename);
          return value !== original;
        });
    }

    async saveMetadata() {
      const changes = this.metadataChanges();
      if (changes.some(([key, value]) => key === "title" && !value)) throw new Error("请填写论文标题。");
      if (changes.length) {
        const saved = await this.app.vault.process(this.file, existing => {
          const fm = parseFrontmatter(existing);
          const current = this.readMetadata(fm);
          let text = splitFrontmatter(existing) ? existing : "---\n\n---\n" + existing;
          for (const [key, value] of changes) {
            if (current[key] !== this.metadataBase[key]) throw editConflict("论文信息已在其他地方修改，当前草稿已保留。");
            let updated = value;
            if (key === "title") updated = saveTitle(value, fm.year);
            const yaml = key === "authors" ? JSON.stringify(value.split(/[,，]/).map(author => yamlValue(author)).filter(Boolean)) : JSON.stringify(yamlValue(updated));
            text = patchScalarField(text, key === "summary" ? "table_summary" : key, yaml);
          }
          return text;
        });
        this.metadataBase = this.readMetadata(parseFrontmatter(saved));
        this.renderPaperIdentity(parseFrontmatter(saved));
        if (changes.some(([key]) => ["title", "summary"].includes(key))) {
          const parts = this.file.path.split("/");
          if (parts.length === 4 && parts[2] === this.file.basename) this.pendingIndexDir = parts.slice(0, 2).join("/");
        }
        for (const [key, input] of Object.entries(this.metadataInputs())) input.value = this.metadataBase[key];
        await this.plugin.trackActivityFile(this.file);
      }
      if (this.pendingIndexDir) {
        await libraryService(this.plugin).rebuildDirection(this.pendingIndexDir, { allowMissing: true });
        this.pendingIndexDir = null;
      }
      if (changes.length) {
        await this.plugin.refreshBrowseViews().catch(console.warn);
      }
    }

    renderPaperIdentity(fm) {
      const fullTitle = fm.title || this.file.basename;
      this.title.setText(paperDisplayTitle(fullTitle));
      const authors = fm.authors || [];
      const publication = paperPublication(fm.venue, fm.year, fullTitle);
      this.venueEl.setText(publication);
      this.info.toggleClass("has-publication", Boolean(publication && authors.length));
      this.info.empty();
      if (authors.length) this.info.createSpan({ text: paperAuthorByline(authors) });
    }

    async openInlineDirection() {
      if (this.busy || this.closed || !this.file || this.directionPicker) return;
      const file = this.file;
      try {
        const { catalog } = await this.plugin.paperDiscoveryInput();
        if (this.closed || this.file !== file || this.directionPicker) return;
        const current = catalog.byPaper.get(file.path);
        const picker = directionPicker(this.directionSlot, catalog, {
          value: current?.path, recents: this.plugin.settings.recentDirections,
          onChange: target => {
            if (target === current?.path) return;
            return this.run(async () => {
              await this.savePending({ quiet: true });
              await this.plugin.movePapersDirect([file.path], target, { afterMove: async results => {
                if (!this.closed && results.some(result => result.notePath === file.path)) {
                  this.plugin.directionCatalog = (await this.plugin.paperDiscoveryInput()).catalog;
                  await this.showPaper(file);
                  animateContent(this.breadcrumb, { distance: 2, duration: 180 });
                }
              } });
            });
          },
        }).element;
        this.directionPicker = picker;
        picker.addClass("pnx-paper-direction-picker");
        this.breadcrumb.hide();
        picker.addEventListener("toggle", () => {
          if (picker.open) return;
          this.directionPicker = null;
          picker.remove();
          this.breadcrumb.show();
          this.breadcrumb.focus();
        });
        picker.open = true;
      } catch (error) { this.status.setText(error.message); }
    }

    refreshPaperTags(file) {
      if (this.file === file && !this.closed) this.app.vault.read(file)
        .then(text => { if (!this.closed && this.file === file) this.renderPaperTags(parseFrontmatter(text).tags || []); })
        .catch(error => this.status.setText(error.message));
    }

    renderPaperTags(tags) {
      this.tagBar.empty();
      this.tagInput = null;
      for (const tag of tags) {
        const chip = this.tagBar.createDiv({ cls: "pnx-paper-tag" });
        chip.createEl("button", { text: tag, attr: { type: "button", "aria-label": "筛选标签 " + tag } })
          .addEventListener("click", () => this.run(async () => {
            await this.savePending({ quiet: true });
            await this.plugin.activateLibrary("papers", { tag });
            this.closed = true;
            super.close();
          }));
        const remove = this.button(chip, "移除标签 " + tag, () => this.run(async () => {
          const updated = await this.plugin.updatePaperTags(this.file.path, { remove: tag });
          this.renderPaperTags(updated);
        }));
        remove.empty();
        setIcon(remove, "x");
      }
      const plus = this.button(this.tagBar, "添加标签", () => this.openTagInput(plus, tags));
      plus.empty();
      setIcon(plus, "plus");
    }

    async openTagInput(plus, tags) {
      if (this.busy || !this.file || this.tagInput) return;
      const file = this.file;
      const editor = this.tagBar.createDiv({ cls: "pnx-paper-tag-editor" });
      const input = editor.createEl("input", { type: "text", placeholder: "输入标签", attr: { "aria-label": "添加标签" } });
      this.tagInput = input;
      plus.hide();
      const close = () => {
        if (this.tagInput !== input) return;
        this.tagInput = null;
        editor.remove();
        plus.show();
      };
      const submit = () => {
        const add = input.value.trim().split(/[\s,，;；]+/).map(tag => tag.replace(/^#/, "")).filter(Boolean);
        if (!add.length || add.every(tag => tags.includes(tag))) { close(); return; }
        return this.run(async () => {
          const updated = await this.plugin.updatePaperTags(file.path, { add });
          close();
          this.renderPaperTags(updated);
          animateContent(this.tagBar, { distance: 2, duration: 160 });
        });
      };
      input.addEventListener("keydown", event => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter" || event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (event.key === "Enter") return submit();
          close(); plus.focus();
        } else if (event.key === "Backspace" && !input.value && tags.length) {
          event.preventDefault();
          return this.run(async () => {
            const updated = await this.plugin.updatePaperTags(file.path, { remove: tags.at(-1) });
            close();
            this.renderPaperTags(updated);
          });
        }
      });
      input.addEventListener("blur", () => { if (!this.busy) close(); });
      input.focus();
      try {
        const { papers } = await this.plugin.paperDiscoveryInput();
        if (this.closed || this.tagInput !== input) return;
        const id = "pnx-card-tags-" + Math.random().toString(36).slice(2);
        const options = editor.createEl("datalist", { attr: { id } });
        const known = [...new Set(papers.flatMap(paper => paper.tags))].filter(tag => !tags.includes(tag));
        for (const tag of known.sort()) options.createEl("option", { attr: { value: tag } });
        input.setAttribute("list", id);
      } catch (_) { /* New tags can be entered without suggestions. */ }
    }

    queueNotesSave() {
      clearTimeout(this.notesTimer);
      if (this.editing === "notes") this.notesTimer = setTimeout(() => this.autosaveNotes(), 1100);
    }

    finishNotesEdit() {
      return this.run(async () => {
        await this.savePending({ quiet: true });
        this.editing = null;
        await this.renderBody();
        this.updateEditor();
      });
    }

    async autosaveNotes() {
      clearTimeout(this.notesTimer);
      if (this.closed || this.busy || this.editing !== "notes" || this.conflict || !this.isDirty()) return;
      const input = this.sections.notes.input;
      const focused = input.ownerDocument.activeElement === input;
      const start = input.selectionStart, end = input.selectionEnd;
      this.status.setText("正在保存…");
      await this.run(() => this.savePending({ quiet: true }));
      if (focused && !this.closed && this.editing === "notes" && !input.ownerDocument.activeElement?.closest?.("button")) {
        input.focus({ preventScroll: true });
        if (Number.isFinite(start)) input.setSelectionRange?.(start, end);
      }
    }

    showSelectionTools() {
      if (!this.file || this.closed || this.selectionTools.contains(this.reader.ownerDocument.activeElement)) return;
      const selected = this.reader.ownerDocument.getSelection?.();
      const selectedSection = Object.entries(this.sections).find(([, section]) => selected?.anchorNode && selected?.focusNode &&
        section.content.contains(selected.anchorNode) && section.content.contains(selected.focusNode));
      const input = this.sections.notes.input;
      const inputSelected = this.editing === "notes" && input === input.ownerDocument.activeElement
        ? input.value.slice(input.selectionStart, input.selectionEnd) : "";
      const text = (inputSelected || (selected?.anchorNode && selected?.focusNode && this.reader.contains(selected.anchorNode) &&
        this.reader.contains(selected.focusNode) ? selected.toString() : "")).trim();
      this.selectionTools.empty();
      this.selectionTools.toggle(Boolean(text));
      if (!text) return;
      const fromNotes = !!inputSelected || selectedSection?.[0] === "notes";
      const parent = selectedSection?.[1].section || (fromNotes ? this.sections.notes.section : this.reader);
      parent.appendChild(this.selectionTools);
      const add = (label, action) => {
        const button = this.button(this.selectionTools, label, action);
        button.addEventListener("pointerdown", event => event.preventDefault());
      };
      add("复制", () => navigator.clipboard.writeText(text));
      add("问 AI", () => this.askPaper({ selection: text, draft: fromNotes ? "帮我完善这段阅读随记。" : "" }));
      if (fromNotes) add("记录想法", () => this.run(async () => {
        await this.savePending({ quiet: true });
        const heading = this.base.notesSection?.title || "阅读随记";
        const source = `[[${this.file.path.replace(/\.md$/, "")}#${heading}|来源随记]]`;
        this.plugin.openResearchNoteForm("idea", "", { paperPaths: [this.file.path],
          readingNotes: [text, source, this.breadcrumb.textContent].filter(Boolean).join("\n\n") });
      }));
      else add("添加到随记", async () => {
        await this.editSection("notes");
        if (this.editing !== "notes") return;
        input.value = [input.value.trimEnd(), text].filter(Boolean).join("\n\n");
        this.resizeEditor(input);
        this.updateDirty();
        this.queueNotesSave();
        input.focus();
      });
    }

    resizeEditor(input) {
      if (!input.style) return;
      input.style.height = "auto";
      input.style.height = Math.max(160, input.scrollHeight + 4) + "px";
    }

    clearRenderer() {
      if (this.renderComponent) this.plugin.removeChild(this.renderComponent);
      this.renderComponent = null;
    }

    readingPosition() {
      const top = Number(this.article.scrollTop) || 0;
      const max = Math.max(0, (this.article.scrollHeight || 0) - (this.article.clientHeight || 0));
      return { kind: "browse", top, max, ratio: max ? top / max : 0 };
    }

    rememberPosition() {
      if (!this.file || this.editing || this.restoringPosition) return Promise.resolve();
      return readingSession(this.plugin).remember(this.file.path, this.title.textContent, this.readingPosition());
    }

    async renderDetails() {
      if (!this.detail.open || !this.renderComponent || !this.base?.details || this.detailRendered === this.renderComponent) return;
      this.detailRendered = this.renderComponent;
      await MarkdownRenderer.render(this.app, this.base.details, this.detailBody, this.file.path, this.renderComponent);
    }

    revealReadingSection(leaf, file, section) {
      const root = leaf?.view?.contentEl;
      const win = root?.ownerDocument?.defaultView;
      if (!section || !win?.requestAnimationFrame) return;
      // Obsidian may render properties and resize the editor after the sidebar opens.
      const reveal = () => {
        if (leaf.view.file !== file) return;
        const area = root.querySelector(leaf.view.getMode?.() === "preview" ? ".markdown-preview-view" : ".cm-scroller");
        if (!area?.clientHeight) return;
        const target = [...area.querySelectorAll("h1, h2, h3, h4, h5, h6, .HyperMD-header")]
          .find(el => el.textContent.trim().replace(/^#+\s*/, "") === section);
        if (!target) return;
        const offset = target.getBoundingClientRect().top - area.getBoundingClientRect().top;
        if (offset < 0 || offset > area.clientHeight * 0.4) area.scrollTop += offset - 28;
      };
      win.requestAnimationFrame(() => win.requestAnimationFrame(reveal));
    }

    async askPaper({ selection, draft } = {}) {
      return this.run(async () => {
        const context = this.plugin.readAiContext();
        await this.savePending();
        await this.rememberPosition();
        const file = this.file;
        const line = this.article.getBoundingClientRect().top + 64;
        const headings = [...this.reader.querySelectorAll("h1, h2, h3, h4, h5, h6")];
        const visible = headings.findLast(el => el.getBoundingClientRect().top <= line && el.getBoundingClientRect().height);
        const section = visible === this.sections.notes.titleEl ? this.base.notesSection?.title
          : visible === this.sections.overview.titleEl ? this.base.overviewSection?.title
          : visible?.textContent?.trim();
        const heading = section || this.base.overviewSection?.title || this.base.notesSection?.title;
        const leaf = await this.plugin.openPaperNote(file, false, this.readingPosition(), null, heading);
        this.aiKeepContext = true;
        this.closed = true;
        super.close();
        const chat = await this.plugin.revealAiChat({ ...context, section: heading, ...(selection ? { selection } : {}),
          type: "paper", path: file.path, title: context.title || this.title.textContent });
        this.revealReadingSection(leaf, file, heading);
        if (draft) chat?.draftQuestion(draft);
      });
    }

    async renderEvidence() {
      if (!this.evidence.open || !this.renderComponent || this.evidenceRendered === this.renderComponent) return;
      const component = this.evidenceRendered = this.renderComponent;
      const path = this.file.path;
      for (const { target, label, page } of this.references) {
        if (this.renderComponent !== component) return;
        const row = this.evidenceRows.createDiv({ cls: "pnx-evidence-row" });
        const link = row.createDiv({ cls: "markdown-rendered" });
        row.createSpan({ cls: "pnx-evidence-page", text: `第 ${page} 页` });
        await MarkdownRenderer.render(this.app, `[[${target}|${label}]]`, link, path, component);
      }
    }

    async renderBody() {
      this.selectionTools.hide();
      this.clearRenderer();
      this.renderComponent = this.plugin.addChild(new Component());
      this.detail.toggle(hasReadableSection(this.base.details));
      const headings = markdownHeadings(this.base.details || "");
      this.detailCount.setText(headings.length ? `${headings.length} 个章节` : "");
      this.detailToc.empty();
      this.detailToc.toggle(headings.length > 0);
      for (const [index, heading] of headings.entries()) {
        this.detailToc.createEl("button", { text: heading.title, attr: { type: "button" } }).addEventListener("click", async () => {
          await this.renderDetails();
          const target = this.detailBody.querySelectorAll("h1, h2, h3, h4, h5, h6")[index];
          target?.scrollIntoView?.({ block: "start" });
        });
      }
      this.detailBody.empty();
      await this.renderDetails();
      this.evidenceRows.empty();
      this.evidence.toggle(Boolean(this.references?.length));
      this.evidenceCount.setText(String(this.references?.length || ""));
      await this.renderEvidence();
      for (const key of ["overview", "notes"]) {
        const section = this.sections[key];
        section.content.empty();
        const hasContent = hasReadableSection(this.base[key]);
        if (key === "notes") {
          section.section.toggleClass("has-notes", hasContent);
          section.editLabel.setText(hasContent ? "编辑" : "添加");
        }
        if (hasContent) {
          await MarkdownRenderer.render(this.app, this.base[key], section.content, this.file.path, this.renderComponent);
        } else {
          if (key === "notes") {
            if (this.base.legacyDetailedNotes)
              section.content.createEl("p", { cls: "pnx-browse-missing", text: "旧 Notes 的论文细节保留在完整笔记中。" });
            section.content.createEl("button", { cls: "pnx-paper-note-placeholder", text: "记录你的想法…", attr: { type: "button" } })
              .addEventListener("click", () => this.editSection("notes"));
          } else section.content.createEl("p", { cls: "pnx-browse-missing", text: "还没有论文综述。" });
          if (key === "overview") {
            const actions = section.content.createDiv({ cls: "pnx-paper-empty-actions" });
            this.button(actions, "使用 AI 补全", () => this.askPaper({ draft: "根据论文证据，补充当前笔记的整体综述。" }));
            this.button(actions, "自己撰写", () => this.editSection("overview"));
          }
        }
      }
    }

    async showPaper(file, motionDirection = 0) {
      const switching = this.file && this.file.path !== file.path;
      const changedPaper = !this.file || switching;
      if (switching) await this.rememberPosition();
      if (this.positionTimer) { globalThis.clearTimeout(this.positionTimer); this.positionTimer = null; }
      const savedPosition = this.initialPosition || (this.resume ? readingSession(this.plugin).position(file.path) : null);
      this.initialPosition = null;
      const text = await this.app.vault.read(file);
      this.file = file;
      this.base = browseNoteSnapshot(text);
      this.references = pdfEvidence(splitFrontmatter(text)?.tail ?? text);
      if (changedPaper) this.detail.open = this.evidence.open = false;
      this.conflict = false;
      this.activeDraft = null;
      this.draftWrite = null;
      this.comparison.hide();
      this.storedDraft = await paperDrafts(this.plugin).get(file.path).catch(error => {
        console.warn("Pinakes: could not load draft", error);
        return null;
      });
      const parentFolder = posixDirname(posixDirname(file.path));
      const graphIndex = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view.index;
      const direction = graphIndex?.nodes.get(graphIndex.nodes.get(file.path)?.parent);
      const domain = graphIndex?.nodes.get(direction?.parent);
      const folder = parentFolder.split("/").pop();
      const fallback = folder ? entityLabel({ basename: folder, kind: folder === "_unfiled" ? "partition" : "direction" }) : "";
      const known = this.plugin.directionCatalog?.byPaper.get(file.path);
      this.breadcrumb.style.setProperty("--pnx-direction-color", known?.color || "var(--pnx-brand)");
      this.breadcrumb.setText(known?.fullLabel || [domain?.kind === "domain" ? entityLabel(domain) : "", direction ? entityLabel(direction) : fallback]
        .filter(Boolean).join(" / ") || "论文卡片");
      const fm = parseFrontmatter(text);
      this.metadataBase = this.readMetadata(fm);
      this.renderPaperIdentity(fm);
      this.renderPaperTags(fm.tags || []);
      this.selectionTools.hide();
      this.plugin.setAiContext({ type: "paper", path: file.path, title: fm.title || file.basename });
      this.loadEditors();
      this.editing = false;
      this.meta.empty();
      const reading = this.meta.createEl("details", { cls: "pnx-paper-reading" });
      reading.createEl("summary", { text: fm.reading || READING_UNREAD, attr: { "aria-label": "阅读状态" } });
      const choices = reading.createDiv({ cls: "pnx-paper-reading-choices" });
      const states = this.plugin.readingOptions();
      if (fm.reading && !states.some(state => state.value === fm.reading)) states.push({ label: fm.reading, value: fm.reading });
      for (const state of states) {
        const button = this.button(choices, state.label, () => this.run(() => this.setField("reading", state.value)));
        button.setAttribute("aria-pressed", String(state.value === (fm.reading || READING_UNREAD)));
      }
      const stars = this.meta.createDiv({ cls: "pnx-paper-stars", attr: { role: "group", "aria-label": "重要度" } });
      for (let value = 1; value <= 5; value++) {
        const button = stars.createEl("button", { text: value <= (fm.importance || 0) ? "★" : "☆",
          attr: { "aria-label": String(value), title: value === fm.importance ? "清除重要度" : `重要度 ${value}` },
        });
        button.toggleClass("is-on", value <= (fm.importance || 0));
        button.setAttribute("aria-pressed", String(fm.importance === value));
        button.addEventListener("click", () => this.run(() => this.setField("importance", fm.importance === value ? null : value)));
      }
      this.pdfPath = fm.pdf && posixDirname(file.path) + "/" + fm.pdf;
      const hasPdf = Boolean(this.pdfPath && this.app.vault.getAbstractFileByPath(this.pdfPath));
      this.actionLabel(this.pdfButton, hasPdf ? "PDF" : "添加 PDF");
      this.pdfButton.toggle(true);
      this.replacePdfButton.toggle(hasPdf);
      this.reviewButton.toggle(await this.plugin.hasPaperAiChanges(file.path).catch(() => false));
      this.restoringPosition = true;
      try { await this.renderBody(); }
      catch (error) { this.restoringPosition = false; throw error; }
      this.updateEditor();
      this.status.setText("");
      if (changedPaper) {
        const max = Math.max(0, (this.article.scrollHeight || 0) - (this.article.clientHeight || 0));
        this.article.scrollTop = savedPosition?.kind === "browse" ? Math.min(max,
          savedPosition.max && Math.abs(max - savedPosition.max) > 100 ? savedPosition.ratio * max : savedPosition.top || 0) : 0;
        const motion = motionDirection ? { axis: "X", distance: motionDirection * 18, duration: 240 } : undefined;
        if (switching) animateContent(this.heading, motion);
        animateContent(this.reader, motion);
      }
      this.resume = false;
      this.restoringPosition = false;
      await this.rememberPosition();
    }

    async savePending({ quiet = false } = {}) {
      if (!this.file) return;
      const dirty = this.dirty();
      await this.persistDraft();
      if (this.metadataChanges().length || this.pendingIndexDir) await this.saveMetadata();
      if (this.isDirty()) {
        const draft = this.draft();
        const saved = await this.app.vault.process(this.file, (text) => patchBrowseNote(text, this.base, draft));
        this.base = browseNoteSnapshot(saved);
        this.references = pdfEvidence(splitFrontmatter(saved)?.tail ?? saved);
        this.loadEditors();
        await this.plugin.trackActivityFile(this.file);
      }
      if (this.activeDraft) {
        await paperDrafts(this.plugin).clear(this.file.path, this.activeDraft);
        this.activeDraft = null;
        this.storedDraft = await paperDrafts(this.plugin).get(this.file.path);
      }
      this.conflict = false;
      this.comparison.hide();
      if (!dirty) return;
      await this.plugin.refreshBrowseViews();
      if (!this.editing) await this.renderBody();
      this.status.setText(quiet ? "" : "已保存");
    }

    async setField(field, value) {
      await this.savePending();
      await this.app.vault.process(this.file, (text) => patchScalarField(
        splitFrontmatter(text) ? text : "---\n\n---\n" + text, field, value));
      await this.plugin.trackActivityFile(this.file);
      await this.plugin.refreshBrowseViews();
      await this.showPaper(this.file);
      this.status.setText("已保存");
    }

    nextQueuedFile() {
      const queue = this.context.queue || [];
      for (const path of queue.slice(queue.indexOf(this.file?.path) + 1)) {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (file instanceof TFile) return file;
      }
      return null;
    }

    async showDiscovery(options) {
      const input = await this.plugin.paperDiscoveryInput();
      const selection = this.plugin.discovery.select(input, { scope: this.context.scope, ...options });
      this.context.scope = selection.scope;
      this.discoverySelection = selection;
      const { paper, related, scope } = selection;
      const label = input.catalog.byPath.get(scope)?.fullLabel || input.catalog.byDomain.get(scope)?.label || "";
      this.poolEl.setText(label);
      const relatedTitle = related ? paperDisplayTitle(related.title) : "";
      this.poolEl.setAttribute("title", relatedTitle ? `与《${relatedTitle}》有论文关系` : label);
      this.previousButton.toggle(selection.canNext);
      this.nextButton.toggle(selection.canNext);
      const file = paper && this.app.vault.getAbstractFileByPath(paper.path);
      if (file instanceof TFile) {
        if (file.path === this.file?.path) return;
        this.editing = null;
        await this.showPaper(file, options.step);
      } else {
        this.showEmpty();
      }
    }

    showEmpty() {
      this.file = null;
      this.base = null;
      this.clearRenderer();
      this.meta.empty();
      this.title.setText("还没有收录论文");
      this.info.setText("先在首页添加一篇论文，就可以开始刷一刷。");
      this.loadEditors();
      for (const section of Object.values(this.sections)) section.content.empty();
      this.editing = false;
      this.updateEditor();
    }

    async nextPaper(step = 1) {
      if (this.context.mode === "queue") {
        await this.savePending();
        let next = this.nextQueuedFile();
        while (next) {
          const reading = parseFrontmatter(await this.app.vault.read(next)).reading;
          if (!reading || reading === READING_UNREAD || reading === "在读") return this.showPaper(next);
          this.context.queue = this.context.queue.filter(path => path !== next.path);
          next = this.nextQueuedFile();
        }
        this.nextButton.disabled = true;
      } else if (this.context.mode === "shuffle") {
        await this.savePending();
        await this.showDiscovery({ step, path: this.file?.path });
      }
    }

    close() {
      if (this.closed) return;
      // Obsidian can dispatch Escape to its modal shortcut before the field receives it.
      const handledEscape = this.onCardEscape?.(this.keyWindow?.event);
      if (handledEscape) return handledEscape;
      if (this.busy) { this.closeRequested = true; return; }
      return this.run(async () => {
        await this.savePending();
        await this.rememberPosition();
        this.closed = true;
        super.close();
      });
    }

    onClose() {
      this.closed = true;
      this.keyWindow?.removeEventListener("keydown", this.onCardEscape, true);
      if (this.positionTimer) globalThis.clearTimeout(this.positionTimer);
      clearTimeout(this.draftTimer);
      clearTimeout(this.notesTimer);
      this.clearRenderer();
      this.plugin.browseModal = null;
      this.plugin.restoreAiAfterCard(this);
      if (this.context.mode === "shuffle") this.plugin.refreshDiscoveryHome();
      this.contentEl.empty();
    }
  };
}

module.exports = { createPaperCardModal };
