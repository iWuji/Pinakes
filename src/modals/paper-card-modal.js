"use strict";

const { entityLabel } = require("../components/entity-labels.js");

function createPaperCardModal({ Modal, Notice, Component, TFile, MarkdownRenderer, setIcon, styleModal, VIEW_TYPE, READING_UNREAD, readingSession, animateContent, hasReadableSection, browseNoteSnapshot, patchBrowseNote, parseFrontmatter, splitFrontmatter, patchScalarField, posixDirname, pickBrowsePaper, libraryService, yamlValue, saveTitle }) {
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
      const { mode } = this.context;
      const shuffling = mode === "shuffle" || (!mode && !this.initialPath);
      el.toggleClass("is-shuffle", shuffling);
      const top = el.createDiv({ cls: "pnx-browse-top" });
      const topLeft = top.createDiv({ cls: "pnx-browse-top-left" });
      if (shuffling) {
        const label = topLeft.createDiv({ cls: "pnx-browse-shuffle-label" });
        setIcon(label.createSpan({ attr: { "aria-hidden": "true" } }), "shuffle");
        label.createSpan({ text: "刷一刷" });
      }
      this.breadcrumb = topLeft.createDiv({ cls: "pnx-browse-breadcrumb", text: "论文卡片" });
      this.poolEl = topLeft.createDiv({ cls: "pnx-browse-pool" });
      const topTools = top.createDiv({ cls: "pnx-browse-top-tools", attr: { role: "group", "aria-label": "论文工具" } });
      this.article = el.createEl("article", { cls: "pnx-browse-article" });
      this.article.addEventListener("scroll", () => {
        if (this.editing || this.restoringPosition || !this.file) return;
        if (this.positionTimer) globalThis.clearTimeout(this.positionTimer);
        this.positionTimer = globalThis.setTimeout(() => {
          this.positionTimer = null;
          this.rememberPosition().catch((error) => this.status.setText("阅读位置暂未保存：" + error.message));
        }, 350);
      });
      const heading = this.heading = this.article.createEl("header", { cls: "pnx-browse-heading" });
      this.title = heading.createEl("h3", { cls: "pnx-browse-title" });
      this.venueEl = heading.createDiv({ cls: "pnx-browse-venue" });
      this.info = heading.createDiv({ cls: "pnx-card-authors" });
      const controls = heading.createDiv({ cls: "pnx-paper-controls" });
      this.meta = controls.createDiv({ cls: "pnx-browse-meta" });
      this.links = controls.createDiv({ cls: "pnx-paper-links" });
      const metadata = this.article.createDiv({ cls: "pnx-paper-metadata-editor" });
      const field = (label, placeholder, tag = "input") => {
        const row = metadata.createEl("label", { cls: "pnx-field" });
        row.createSpan({ cls: "pnx-field-label", text: label });
        const input = row.createEl(tag, { cls: "pnx-form-input", attr: { "aria-label": label, placeholder } });
        input.addEventListener("input", () => this.updateDirty());
        return input;
      };
      this.titleInput = field("论文标题", "论文原题");
      this.authorsInput = field("作者", "用逗号分隔");
      this.venueInput = field("录用状态", "期刊或会议，如 KDD 2026");
      this.summaryInput = field("一句话简介", "概括论文的问题与方法", "textarea");
      this.metadata = metadata;
      this.reader = this.article.createDiv({ cls: "pnx-browse-reader" });
      this.sections = {};
      for (const [key, title] of [["overview", "整体综述"], ["notes", "阅读随记"]]) {
        const section = this.reader.createEl("section", { cls: "pnx-browse-section pnx-browse-" + key });
        const header = section.createDiv({ cls: "pnx-section-heading" });
        const titleEl = header.createEl("h4", { cls: "pnx-browse-section-title" });
        const edit = this.button(header, "编辑" + title, () => this.editSection(key));
        edit.createSpan({ cls: "pnx-block-edit-label", text: "编辑" });
        titleEl.setText(title);
        const content = section.createDiv({ cls: "pnx-browse-prose markdown-rendered" });
        const input = section.createEl("textarea", {
          cls: "pnx-browse-editor", attr: { "aria-label": title + " Markdown 内容", spellcheck: "false" },
        });
        input.addEventListener("input", () => { this.resizeEditor(input); this.updateDirty(); });
        this.sections[key] = { titleEl, content, input, edit };
      }
      const footer = el.createDiv({ cls: "pnx-browse-footer" });
      const actions = footer.createDiv({ cls: "pnx-browse-actions" });
      const primary = actions.createDiv({ cls: "pnx-paper-primary", attr: { role: "group", "aria-label": "阅读操作" } });
      this.editActions = actions.createDiv({ cls: "pnx-browse-edit-actions" });
      this.saveButton = this.button(this.editActions, "保存修改", () => this.run(async () => {
        const section = this.sections[this.editing];
        await this.savePending(); this.editing = null; await this.renderBody(); this.updateEditor();
        if (section) animateContent(section.content, { distance: 4, duration: 180 });
      }));
      this.saveButton.addClass("mod-cta");
      this.button(this.editActions, "重新载入", () => {
        if (this.file) return this.run(() => this.showPaper(this.file));
      }).title = "重新读取笔记，当前未保存的修改会丢弃";
      this.discardButton = this.button(this.editActions, "放弃修改", () => this.run(async () => {
        this.loadEditors();
        this.editing = false;
        await this.renderBody();
        this.updateEditor();
        this.status.setText("已放弃未保存的修改");
      }));
      this.openButton = this.button(primary, "打开完整笔记", () => this.run(async () => {
        await this.savePending();
        const top = Number(this.article.scrollTop) || 0;
        const max = Math.max(0, (this.article.scrollHeight || 0) - (this.article.clientHeight || 0));
        await this.plugin.openPaperNote(this.file, false, { kind: "browse", top, max, ratio: max ? top / max : 0 });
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
      this.nextButton = this.button(primary, mode === "queue" ? "阅读下一篇" : "再刷一篇", () => this.run(() => this.nextPaper()));
      this.nextButton.addClass("pnx-paper-next");
      this.returnGraph = this.button(primary, "返回图谱", () => this.close());
      this.openButton.addClass("pnx-paper-open");
      this.openButton.toggleClass("mod-cta", ["library", "search"].includes(mode));
      this.nextButton.toggleClass("mod-cta", !mode || mode === "shuffle" || mode === "queue");
      this.nextButton.toggle(!mode || mode === "shuffle" || mode === "queue");
      this.returnGraph.toggle(mode === "graph");
      this.returnGraph.addClass("mod-cta");
      this.pdfButton = this.button(this.links, "PDF", () => this.run(async () => {
        await this.savePending();
        const pdf = this.pdfPath && this.app.vault.getAbstractFileByPath(this.pdfPath);
        if (pdf) await this.app.workspace.getLeaf("tab").openFile(pdf);
        else await this.plugin.openPdfDialog(this.file.path);
      }));
      this.moreButton = this.button(topTools, "更多操作", (event) => {
        if (!this.file) return;
        const actions = this.plugin.paperActions(this.file.path, {
          openNote: () => this.openButton.click(),
          edit: () => this.editSection("metadata"),
          remove: () => this.run(async () => {
            await this.savePending();
            await this.plugin.openDeletePaper(this.file.path, () => { this.closed = true; super.close(); });
          }),
        });
        this.plugin.showMenu(event, actions.map(([label, icon, action]) => [label, icon, async () => {
          if (label === "打开完整笔记" || label === "编辑" || label === "删除论文") return action();
          await this.run(async () => { await this.savePending(); await action(); });
        }]), this.moreButton);
      });
      this.status = footer.createDiv({ cls: "pnx-browse-status", attr: { role: "status", "aria-live": "polite" } });
      return this.run(async () => {
        if (this.initialPath) {
          const file = this.app.vault.getAbstractFileByPath(this.initialPath);
          if (file instanceof TFile) {
            this.poolEl.setText(""); await this.showPaper(file);
            if (this.context.editMetadata) { this.editing = "metadata"; this.updateEditor(); this.titleInput.focus(); }
            return;
          }
        }
        await this.nextPaper();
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
        "放弃修改": "undo-2", "打开完整笔记": "book-open", "图谱": "network", "再刷一篇": "shuffle", "PDF": "file-text", "更多操作": "ellipsis", "编辑整体综述": "pencil", "编辑阅读随记": "pencil",
        "补充／替换 PDF": "file-plus", "删除论文": "trash-2" };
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
        new Notice("论文卡片：" + error.message);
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
        section.input.value = this.base && hasReadableSection(this.base[key]) ? this.base[key].trim() : "";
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

    updateDirty() {
      this.status.setText((this.isDirty() || this.metadataChanges().length) ? "修改还没保存，换篇或关闭时会自动保存。" : "");
      this.updateControls();
    }

    updateControls() {
      for (const button of this.contentEl.querySelectorAll("button")) button.disabled = this.busy;
      for (const button of [this.openButton, this.graphButton, this.discardButton, this.pdfButton, this.moreButton, ...Object.values(this.sections).map(section => section.edit)])
        button.disabled = this.busy || !this.file;
      this.saveButton.disabled = this.busy || !this.file || !(this.isDirty() || this.metadataChanges().length || this.pendingIndexDir);
      if (this.context.mode === "queue") this.nextButton.disabled = this.busy || !this.nextQueuedFile();
      for (const input of Object.values(this.metadataInputs())) input.disabled = this.busy;
      for (const section of Object.values(this.sections)) section.input.disabled = this.busy || !this.file;
      this.contentEl.setAttribute("aria-busy", String(this.busy));
    }

    async editSection(key) {
      let input;
      await this.run(async () => {
        if (this.editing === key) return;
        if (this.editing) { await this.savePending(); await this.renderBody(); }
        else await this.rememberPosition();
        this.editing = key;
        this.updateEditor();
        input = key === "metadata" ? this.titleInput : this.sections[key].input;
        animateContent(key === "metadata" ? this.metadata : input, { distance: 4, duration: 180 });
      });
      input?.focus();
    }

    updateEditor() {
      for (const [key, section] of Object.entries(this.sections)) {
        const active = this.editing === key;
        section.input.toggle(active);
        section.content.toggle(!active);
        section.edit.toggle(!active && !!this.file);
        if (active) this.resizeEditor(section.input);
      }
      this.editActions.toggle(!!this.editing);
      this.openButton.toggleClass("mod-cta", !this.editing && ["library", "search"].includes(this.context.mode));
      this.nextButton.toggleClass("mod-cta", !this.editing && [undefined, "shuffle", "queue"].includes(this.context.mode));
      this.returnGraph.toggleClass("mod-cta", !this.editing);
      this.metadata.toggle(this.editing === "metadata");
    }

    metadataInputs() {
      return { title: this.titleInput, authors: this.authorsInput, venue: this.venueInput, summary: this.summaryInput };
    }

    readMetadata(fm) {
      return { title: fm.title || "", authors: (fm.authors || []).join(", "), venue: fm.venue || "", summary: fm.summary || "" };
    }

    metadataChanges() {
      return Object.entries(this.metadataInputs()).map(([key, input]) => [key, input.value.trim()])
        .filter(([key, value]) => value !== (this.metadataBase?.[key] || "").trim());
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
            if (current[key] !== this.metadataBase[key]) throw new Error("论文信息已在其他地方修改，当前草稿已保留。");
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
        this.status.setText("已保存");
      }
    }

    renderPaperIdentity(fm) {
      this.title.setText(fm.title || this.file.basename);
      const byline = [...(fm.authors || []), ...(fm.venue ? [] : [fm.year])].filter(Boolean).join(" · ");
      this.info.setText(byline);
      this.venueEl.empty();
      if (fm.venue) this.venueEl.createSpan({ cls: "pnx-venue", text: fm.venue });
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

    rememberPosition() {
      if (!this.file || this.editing || this.restoringPosition) return Promise.resolve();
      const top = Number(this.article.scrollTop) || 0;
      const max = Math.max(0, (this.article.scrollHeight || 0) - (this.article.clientHeight || 0));
      return readingSession(this.plugin).remember(this.file.path, this.title.textContent, { kind: "browse", top, max, ratio: max ? top / max : 0 });
    }

    async renderBody() {
      this.clearRenderer();
      this.renderComponent = this.plugin.addChild(new Component());
      for (const key of ["overview", "notes"]) {
        const section = this.sections[key];
        section.content.empty();
        if (hasReadableSection(this.base[key])) {
          await MarkdownRenderer.render(this.app, this.base[key], section.content, this.file.path, this.renderComponent);
        } else {
          section.content.createEl("p", { cls: "pnx-browse-missing" }).setText(key === "overview"
            ? "这篇还没有整体综述，可以打开笔记看看，或在这里补充。"
            : this.base.legacyDetailedNotes ? "旧 Notes 中保存了论文细节，请在完整笔记中阅读。这里可以另写自己的理解、疑问和启发。"
            : "还没写下想法。读到有启发的地方，就记在这里。" );
        }
      }
    }

    async showPaper(file) {
      const switching = this.file && this.file.path !== file.path;
      const changedPaper = !this.file || switching;
      if (switching) await this.rememberPosition();
      if (this.positionTimer) { globalThis.clearTimeout(this.positionTimer); this.positionTimer = null; }
      const savedPosition = this.initialPosition || (this.resume ? readingSession(this.plugin).position(file.path) : null);
      this.initialPosition = null;
      const text = await this.app.vault.read(file);
      this.file = file;
      this.base = browseNoteSnapshot(text);
      const parentFolder = posixDirname(posixDirname(file.path));
      const graphIndex = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view.index;
      const direction = graphIndex?.nodes.get(graphIndex.nodes.get(file.path)?.parent);
      const domain = graphIndex?.nodes.get(direction?.parent);
      const folder = parentFolder.split("/").pop();
      const fallback = folder ? entityLabel({ basename: folder, kind: folder === "_unfiled" ? "partition" : "direction" }) : "";
      const known = this.plugin.directionCatalog?.byPaper.get(file.path);
      this.breadcrumb.setText(known?.fullLabel || [domain?.kind === "domain" ? entityLabel(domain) : "", direction ? entityLabel(direction) : fallback]
        .filter(Boolean).join(" / ") || "论文卡片");
      const fm = parseFrontmatter(text);
      this.metadataBase = this.readMetadata(fm);
      this.renderPaperIdentity(fm);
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
      this.pdfButton.toggle(!!this.pdfPath);
      this.restoringPosition = true;
      try { await this.renderBody(); }
      catch (error) { this.restoringPosition = false; throw error; }
      this.updateEditor();
      this.status.setText("");
      if (changedPaper) {
        const max = Math.max(0, (this.article.scrollHeight || 0) - (this.article.clientHeight || 0));
        this.article.scrollTop = savedPosition?.kind === "browse" ? Math.min(max,
          savedPosition.max && Math.abs(max - savedPosition.max) > 100 ? savedPosition.ratio * max : savedPosition.top || 0) : 0;
        if (switching) animateContent(this.heading);
        animateContent(this.reader);
      }
      this.resume = false;
      this.restoringPosition = false;
      await this.rememberPosition();
    }

    async savePending() {
      if (!this.file) return;
      if (this.metadataChanges().length || this.pendingIndexDir) await this.saveMetadata();
      if (!this.isDirty()) return;
      if (this.isDirty()) {
        const draft = this.draft();
        const saved = await this.app.vault.process(this.file, (text) => patchBrowseNote(text, this.base, draft));
        this.base = browseNoteSnapshot(saved);
        this.loadEditors();
        await this.plugin.trackActivityFile(this.file);
      }
      await this.plugin.refreshBrowseViews();
      if (!this.editing) await this.renderBody();
      this.status.setText("已保存");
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

    async nextPaper() {
      const queued = this.context.mode === "queue";
      const next = queued && this.nextQueuedFile();
      if (queued && !next) return;
      await this.savePending();
      this.editing = null;
      if (next) { await this.showPaper(next); return; }
      await this.rememberPosition();
      const choice = pickBrowsePaper(await this.plugin.browsePapers(), this.file && this.file.path);
      this.poolEl.setText(`${choice.reason} · ${choice.count} 篇候选`);
      if (choice.paper) await this.showPaper(choice.paper.file);
      else {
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
    }

    close() {
      if (this.closed) return;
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
      if (this.positionTimer) globalThis.clearTimeout(this.positionTimer);
      this.clearRenderer();
      this.plugin.browseModal = null;
      this.contentEl.empty();
    }
  };
}

module.exports = { createPaperCardModal };
