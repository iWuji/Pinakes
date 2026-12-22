"use strict";

const { bindInlineInput, bindPdfDrop } = require("../components/direct-actions.js");
const { directionPicker } = require("../components/directions.js");
const { entityLabel, paperDisplayTitle, paperPublication } = require("../components/entity-labels.js");
const { markdownHeadings } = require("../markdown-headings.js");
const { prepareSearchEntry, searchEntries, formatSearchEvidence } = require("../paper-search.js");
const { attachSegmentedIndicator } = require("../components/segmented-control.js");
const { buildResearchData, extractExcerpt, renderResearchTree, renderResearchOverview, renderResearchDocument } = require("./research-workspace.js");
const { dirname, join } = require("path").posix;

const readingStyles = {
  "未读": ["circle", "is-muted"], "在读": ["circle-dot", "is-active"],
  "已读": ["check", "is-done"], "精读": ["star", "is-strong"],
};

function createLibraryView({ ItemView, Notice, Modal, setIcon, LIBRARY_VIEW_TYPE, PINAKES_ICON_ID, READING_UNREAD, DEFAULT_SCHEMA, LibraryActions, libraryService, parseFrontmatter, kindOfPath, mkBtn, styleModal, viewDirectionCatalog, animateContent, Component, MarkdownRenderer, splitFrontmatter, patchScalarField, hasReadableSection, IDEA_STAGES }) {
  return class LibraryView extends ItemView {
    constructor(leaf, plugin) {
      super(leaf); this.plugin = plugin; this.mode = "papers"; this.filters = {}; this.version = 0; this.closed = false; this.selectedPapers = new Set(); this.docRenderer = null;
    }
    getViewType() { return LIBRARY_VIEW_TYPE; }
    getDisplayText() { return ({ papers: "论文库", queue: "阅读队列", topic: "专题研究", idea: "研究想法" })[this.mode]; }
    getIcon() { return "list"; }
    getState() { return { mode: this.mode, filters: { ...this.filters } }; }
    async setState(state) {
      if (state && ["papers", "queue", "topic", "idea"].includes(state.mode)) this.mode = state.mode;
      this.initialFilters = state?.filters || {};
      if (this.list) await this.showMode(this.mode, this.initialFilters);
    }
    async onOpen() {
      this.closed = false;
      this.presentedScope = null;
      const root = this.contentEl; root.empty(); root.addClass("pnx"); root.addClass("pnx-library");
      const top = root.createDiv({ cls: "pnx-library-toolbar" });
      mkBtn(top, PINAKES_ICON_ID, "返回首页", () => this.plugin.activateHome());
      this.tabs = top.createDiv({ cls: "pnx-library-tabs", attr: { role: "group", "aria-label": "研究页面" } });
      for (const [mode, label] of [["papers", "论文库"], ["topic", "专题研究"], ["idea", "研究想法"]]) {
        const tab = this.tabs.createEl("button", { text: label, attr: { type: "button", "data-mode": mode } });
        tab.addEventListener("click", () => this.showMode(mode));
      }
      this.tabsIndicator = attachSegmentedIndicator(this.tabs);
      this.add = top.createEl("button", { cls: "mod-cta pnx-library-add", attr: { type: "button" } });
      setIcon(this.add.createSpan({ attr: { "aria-hidden": "true" } }), "plus");
      this.addLabel = this.add.createSpan();
      this.add.addEventListener("click", () => this.run(async () => {
        if (["papers", "queue"].includes(this.mode)) {
          const actions = new LibraryActions(this.app, this.plugin);
          await actions.openAddPaper({ directionPath: this.catalog?.byPath.has(this.filters.scope) ? this.filters.scope : undefined, domainPath: this.catalog?.byDomain.has(this.filters.scope) ? this.filters.scope : undefined });
        } else this.plugin.openResearchNoteForm(this.mode, this.filters.scope || "");
      }));
      mkBtn(top, "message-square", "问 AI", () => this.run(() => this.plugin.revealAiChat()));
      this.layout = root.createDiv({ cls: "pnx-library-layout" });
      const navigationId = "pnx-library-directory-" + Math.random().toString(36).slice(2);
      this.navigation = this.layout.createEl("aside", { cls: "pnx-library-nav", attr: { id: navigationId } });
      this.tree = this.navigation.createEl("nav", { attr: { "aria-label": "浏览论文库" } });
      this.domainFold = new Set();
      this.archiveTreeExpanded = new Set();
      const pane = this.pane = this.layout.createDiv({ cls: "pnx-library-pane" });
      this.scopeHeader = pane.createDiv({ cls: "pnx-library-scope" });
      this.navigationToggle = this.scopeHeader.createEl("button", { cls: "pnx-library-nav-toggle", attr: {
        type: "button", "aria-expanded": "false", "aria-controls": navigationId, "aria-label": "浏览研究方向", title: "浏览研究方向",
      } });
      setIcon(this.navigationToggle, "panel-left");
      this.navigationToggle.addEventListener("click", () => this.setNavigation(!this.navOpen));
      root.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !this.navOpen) return;
        event.preventDefault();
        this.setNavigation(false);
        this.navigationToggle.focus();
      });
      this.layout.addEventListener("click", event => {
        if (this.navOpen && !this.navigation.contains(event.target) && !this.navigationToggle.contains(event.target)) this.setNavigation(false);
      });
      const heading = this.scopeHeader.createDiv({ cls: "pnx-library-scope-labels" });
      this.scopeHeading = heading.createEl("h2");
      this.result = heading.createSpan({ cls: "pnx-library-result", attr: { role: "status", "aria-live": "polite" } });
      this.scopeEdit = this.scopeHeader.createEl("button", { cls: "pnx-library-scope-edit", attr: { type: "button" } });
      setIcon(this.scopeEdit.createSpan({ attr: { "aria-hidden": "true" } }), "pencil");
      this.scopeEdit.createSpan({ text: "编辑" });
      this.scopeEdit.addEventListener("click", () => this.run(() => this.editScopeName()));
      this.scopeColor = this.scopeHeader.createEl("input", { type: "color", cls: "pnx-library-scope-color",
        attr: { "aria-label": "分类颜色", title: "分类颜色" } });
      this.scopeColor.addEventListener("change", () => this.run(() => this.plugin.saveClassificationColor(this.filters.scope, this.scopeColor.value)));
      this.scopeDiscovery = this.scopeHeader.createEl("button", { cls: "pnx-library-discovery", attr: { type: "button" } });
      setIcon(this.scopeDiscovery.createSpan({ attr: { "aria-hidden": "true" } }), "shuffle");
      this.scopeDiscovery.createSpan({ text: "刷一刷" });
      this.scopeDiscovery.addEventListener("click", () => this.run(() => this.plugin.discoverInScope(this.filters.scope)));
      this.scopeDiscovery.hide();
      this.scopeOverview = this.scopeHeader.createEl("details", { cls: "pnx-scope-overview" });
      this.scopeOverview.createEl("summary", { text: "概览", attr: { "aria-label": "方向概览" } });
      this.scopeOverviewBody = this.scopeOverview.createDiv({ cls: "pnx-scope-overview-body" });
      this.scopeOverview.hide();
      this.controls = pane.createDiv({ cls: "pnx-library-filters" });
      this.chips = pane.createDiv({ cls: "pnx-filter-chips" });
      this.batchBar = pane.createDiv({ cls: "pnx-library-batch" });
      this.selectionLabel = this.batchBar.createSpan();
      const selectVisible = this.selectResults = this.batchBar.createEl("button");
      selectVisible.addEventListener("click", () => { for (const entry of this.visibleEntries || []) if (entry.kind === "paper") this.selectedPapers.add(entry.path); this.renderResults(); });
      const clear = this.batchBar.createEl("button", { text: "取消选择" }); clear.addEventListener("click", () => this.setSelectionMode(false));
      this.keepVisible = this.batchBar.createEl("button"); this.keepVisible.setText("只保留当前结果");
      this.keepVisible.addEventListener("click", () => {
        const visible = new Set((this.visibleEntries || []).map(entry => entry.path));
        for (const path of this.selectedPapers) if (!visible.has(path)) this.selectedPapers.delete(path);
        this.renderResults();
      });
      this.archive = this.batchBar.createEl("button"); this.archive.setText("移动到方向");
      this.archive.addEventListener("click", () => this.openArchive());
      this.topicButton = this.batchBar.createEl("button", { text: "加入专题" });
      this.topicButton.addEventListener("click", () => this.run(() => this.plugin.openTopicForPapers([...this.selectedPapers])));
      this.compareButton = this.batchBar.createEl("button", { text: "AI 对比" });
      this.compareButton.addEventListener("click", () => this.run(() => this.plugin.openAiComparison([...this.selectedPapers])));
      this.list = pane.createDiv({ cls: "pnx-library-list" });
      bindPdfDrop(root, files => this.importDroppedPdfs(files, this.filters.scope), {
        enabled: () => !this.isResearchMode(), onError: error => new Notice(error.message),
      });
      await this.showMode(this.mode, this.initialFilters || {});
    }
    async run(action) {
      try { await action(); }
      catch (error) { if (!this.closed) new Notice(error.message); }
    }
    importDroppedPdfs(files, scope) {
      return new LibraryActions(this.app, this.plugin).openAddPaper({ files,
        directionPath: this.catalog?.byPath.has(scope) ? scope : undefined,
        domainPath: this.catalog?.byDomain.has(scope) ? scope : undefined,
      });
    }

    inlineName(parent, label, initial, save, onClose = () => {}) {
      if (this.nameEditor) return;
      const input = this.nameEditor = parent.createEl("input", { type: "text", cls: "pnx-name-inline", attr: { "aria-label": label, placeholder: label } });
      input.value = initial;
      let busy = false;
      const close = () => {
        if (this.nameEditor !== input) return;
        this.nameEditor = null;
        input.remove();
        onClose();
      };
      bindInlineInput(input, async () => {
        if (busy || this.nameEditor !== input) return;
        const value = input.value.trim();
        if (!value || value === initial) { close(); return; }
        busy = input.disabled = true;
        try { await save(value); close(); }
        catch (error) { input.disabled = false; new Notice(error.message); input.focus(); }
        finally { busy = false; }
      }, () => { if (!busy) close(); });
      input.focus();
      input.select?.();
    }

    async editScopeName() {
      if (this.nameEditor) return;
      const { scope } = this.filters;
      const entry = this.catalog.byDomain.get(scope) || this.catalog.byPath.get(scope);
      const file = entry && this.app.vault.getAbstractFileByPath(scope);
      if (!file || entry === this.catalog.unfiled) return;
      const original = parseFrontmatter(await this.app.vault.read(file)).title;
      if (this.closed || scope !== this.filters.scope || this.nameEditor) return;
      this.scopeHeading.hide();
      this.inlineName(this.scopeHeading.parentElement || this.scopeHeader, "显示名称", entry.label,
        title => this.plugin.saveClassificationName(file, title, original), () => this.scopeHeading.show());
    }

    bindPaperTarget(button, row, { path, topic = false }) {
      const cls = topic ? "is-topic-drop-target" : "is-drop-target";
      button.addEventListener("dragover", event => {
        if (!this.plugin.paperDrag?.paths.length) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = topic ? "copy" : "move";
        row.addClass(cls);
      });
      button.addEventListener("dragleave", () => row.removeClass(cls));
      button.addEventListener("drop", event => {
        const drag = this.plugin.paperDrag;
        row.removeClass(cls);
        if (!drag) return;
        event.preventDefault();
        event.stopPropagation();
        drag.clear();
        if (topic) return this.run(() => this.plugin.addPapersToTopic(path, drag.paths));
        return this.run(async () => {
          try {
            await this.plugin.movePapersDirect(drag.paths, path, { afterMove: moved => {
              for (const entry of moved) this.selectedPapers.delete(entry.path);
              if (!this.closed) return this.renderResults();
            } });
          } finally { if (!this.closed) animateContent(this.list, { distance: 3, duration: 220 }); }
        });
      });
    }

    bindDirectionDrop(element, styleTarget, action, effect = "move") {
      element.addEventListener("dragover", event => {
        if (!this.directionDrag) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.dataTransfer) event.dataTransfer.dropEffect = effect;
        styleTarget.addClass("is-direction-drop-target");
      });
      element.addEventListener("dragleave", () => styleTarget.removeClass("is-direction-drop-target"));
      element.addEventListener("drop", event => {
        const source = this.directionDrag;
        styleTarget.removeClass("is-direction-drop-target");
        if (!source) return;
        event.preventDefault();
        event.stopPropagation();
        this.directionDrag = null;
        return this.run(() => action(source));
      });
    }

    setNavigation(open) {
      this.navOpen = open;
      this.layout.toggleClass("is-nav-open", open);
      this.navigationToggle.setAttribute("aria-expanded", String(open));
      if (open) {
        animateContent(this.tree, { distance: 4, duration: 170 });
        (this.tree.querySelector?.('[aria-current="page"]') || this.tree.querySelector?.("button"))?.focus({ preventScroll: true });
      }
    }
    focusClassification() {
      const scope = this.filters.scope;
      const domainPath = this.catalog.byPath.get(scope)?.groupPath;
      if (domainPath && this.domainFold.delete(domainPath)) this.renderNavigation();
      this.setNavigation(true);
      const selected = scope && this.tree.querySelector?.('.pnx-library-direction [aria-current="page"], .pnx-library-domain [aria-current="page"]');
      (selected || this.addClassification)?.focus();
    }
    setSelectionMode(on) {
      this.selectionMode = on;
      if (!on) {
        this.selectedPapers.clear();
        for (const row of this.list.children) {
          row.removeClass("is-selected");
          for (const input of row.querySelectorAll("input")) input.checked = false;
        }
      }
      this.updateSelection();
    }
    setDocRenderer(comp) {
      if (this.docRenderer) this.plugin.removeChild(this.docRenderer);
      this.docRenderer = comp || null;
    }
    isResearchMode() { return this.mode === "topic" || this.mode === "idea"; }
    openResearchMenu(event, entry, anchor) {
      this.plugin.showMenu(event, [
        ["编辑", "pencil", () => this.plugin.openResearchAction(entry, "edit")],
        ["打开原文", "file-text", () => this.openFile(entry.path)],
        [entry.kind === "topic" ? "新建子专题" : "新建子想法", "plus", () => this.plugin.openResearchNoteForm(this.mode, entry.path)],
        [entry.fm.archived ? "取消归档" : "归档", entry.fm.archived ? "archive-restore" : "archive",
          () => this.run(() => this.plugin.openResearchAction(entry, "archive"))],
        ["删除", "trash-2", () => this.plugin.openResearchAction(entry, "delete")],
      ], anchor);
    }
    async showMode(mode, initialFilters = {}) {
      this.archiveOpen = false;
      this.setDocRenderer(null);
      this.mode = mode;
      if (this.navOpen) this.navigationToggle.focus();
      this.setNavigation(false);
      this.selectionMode = false;
      this.selectedPapers.clear();
      this.filters = { reading: mode === "queue" ? "active" : "", q: "", year: "", direction: "", importance: "", tag: "", sort: "year", ...initialFilters };
      const papers = mode === "papers" || mode === "queue";
      const isResearch = !papers;
      this.navigation.toggle(true);
      this.navigation.toggleClass("is-research", isResearch);
      if (this.pane) this.pane.toggleClass("is-research", isResearch);
      this.scopeHeading.setText(this.getDisplayText());
      const navigationLabel = papers ? "浏览研究方向" : mode === "topic" ? "浏览专题目录" : "浏览想法目录";
      this.navigationToggle.setAttribute("aria-label", navigationLabel);
      this.navigationToggle.setAttribute("title", navigationLabel);
      this.scopeEdit.toggle(papers);
      this.scopeColor.hide();
      this.scopeDiscovery.hide();
      this.tree.setAttribute("aria-label", papers ? "浏览论文库" : mode === "topic" ? "浏览专题目录" : "浏览想法目录");
      const addLabel = mode === "topic" ? "新建专题" : mode === "idea" ? "记录想法" : "添加论文";
      this.addLabel.setText(addLabel);
      this.add.setAttribute("aria-label", addLabel);
      this.add.setAttribute("title", addLabel);
      for (const tab of this.tabs.querySelectorAll("button")) {
        const current = tab.getAttribute("data-mode") === (mode === "queue" ? "papers" : mode);
        tab.toggleClass("is-on", current); tab.setAttribute("aria-pressed", String(current));
      }
      this.tabsIndicator?.sync(true);
      this.controls.empty();
      const placeholder = mode === "topic" ? "搜索专题" : mode === "idea" ? "搜索想法"
        : this.filters.scope ? "搜索当前方向" : "搜索标题、作者或标签";
      this.search = this.controls.createEl("input", { type: "search", placeholder, attr: { "aria-label": "搜索笔记" } });
      this.search.value = this.filters.q;
      this.search.addEventListener("input", () => { this.filters.q = this.search.value; this.applyFilters(); });
      const filters = this.filterControl = this.controls.createEl("details", { cls: "pnx-library-filter-control" });
      filters.createEl("summary", { text: "筛选" });
      const panel = filters.createDiv({ cls: "pnx-library-filter-panel" });
      this.selects = {};
      this.tagOptions = null;
      for (const [key, label] of [["reading", "阅读状态"], ["year", "年份"], ["importance", "重要度"], ["tag", "标签"]]) {
        if (!papers && key !== "tag") continue;
        const row = panel.createEl("label");
        row.createSpan({ text: label });
        if (key === "tag") {
          const id = "pnx-tags-" + Math.random().toString(36).slice(2);
          this.selects.tag = row.createEl("input", { type: "text", placeholder: "搜索标签", attr: { "aria-label": label, list: id } });
          this.tagOptions = row.createEl("datalist", { attr: { id } });
        } else this.selects[key] = row.createEl("select", { attr: { "aria-label": label } });
      }
      filters.addEventListener("toggle", () => {
        if (filters.open) for (const [key, select] of Object.entries(this.selects)) if (key !== "sort") select.value = this.filters[key];
      });
      const buttons = panel.createDiv({ cls: "pnx-form-actions" });
      buttons.createEl("button", { text: "重置" }).addEventListener("click", () => {
        for (const [key, select] of Object.entries(this.selects)) if (key !== "sort") select.value = "";
      });
      buttons.createEl("button", { text: "应用", cls: "mod-cta" }).addEventListener("click", () => {
        for (const [key, select] of Object.entries(this.selects)) if (key !== "sort") this.filters[key] = select.value.trim();
        filters.open = false;
        this.applyFilters();
      });
      const sort = this.selects.sort = this.controls.createEl("select", { attr: { "aria-label": "排序" } });
      sort.addEventListener("change", () => { this.filters.sort = sort.value; this.applyFilters(); });
      this.selectionToggle = null;
      if (papers) {
        this.selectionToggle = this.controls.createEl("button", { cls: "pnx-library-selection-toggle", attr: { type: "button", "aria-pressed": "false", title: "选择论文", "aria-label": "选择论文" } });
        setIcon(this.selectionToggle.createSpan({ attr: { "aria-hidden": "true" } }), "list-checks");
        this.selectionToggle.createSpan({ text: "选择" });
        this.selectionToggle.addEventListener("click", () => this.setSelectionMode(!this.selectionMode));
      }
      this.pageSize = 60;
      await this.refresh();
    }
    async refresh(snapshot) {
      if (this.closed) return;
      const version = ++this.version;
      return this.run(async () => {
        const state = snapshot || await libraryService(this.plugin).snapshot({ reuseRecords: true });
        const catalog = await viewDirectionCatalog(this.plugin, state);
        if (this.closed || version !== this.version) return;
        this.state = state;
        this.catalog = catalog;
        this.plugin.directionCatalog = this.catalog;
        const papers = this.mode === "papers" || this.mode === "queue";
        if (!papers) {
          this.research = buildResearchData(this.mode, state, { parseFrontmatter, kindOfPath });
          this.entries = this.research.entries;
        } else {
          this.research = null;
          const entries = [];
          for (const r of state.records) {
            const fm = parseFrontmatter(r.content);
            const kind = fm.kind || kindOfPath(state.schema, r.path);
            if (kind !== "paper") continue;
            const node = state.index.nodes.get(r.path);
            const title = fm.title || r.basename;
            const parent = state.index.nodes.get(node?.parent);
            const direction = this.catalog.byPaper.get(r.path)?.fullLabel || entityLabel(parent);
            entries.push({ ...r, fm, node, kind, title, direction });
          }
          this.entries = entries;
        }
        const years = [...new Set(this.entries.map(r => r.fm.year).filter(Boolean))].sort().reverse();
        const tags = [...new Set((this.research ? this.research.allDocs : this.entries).flatMap(r => r.fm.tags || []))].sort();
        this.filterControl.toggle(papers || tags.length > 0);
        this.selects.sort.toggle(papers || years.length > 0);
        const paths = new Set(this.entries.map((r) => r.path));
        for (const path of this.selectedPapers) if (!paths.has(path)) this.selectedPapers.delete(path);
        const options = {
          reading: [["", "全部状态"], ["active", "未读与在读"], ...this.plugin.readingOptions().map((s) => [s.value, s.label])],
          year: [["", "全部年份"], ...years.map(y => [String(y), String(y)])],
          importance: [["", "全部重要度"], ["none", "未评分"], ...[1, 2, 3, 4, 5].map((n) => [String(n), String(n)])],
          tag: [["", "全部标签"], ...tags.map(t => [t, t])],
          sort: [["year", "年份从新到旧"], ["importance", "重要度从高到低"], ["title", "按标题排序"]],
        };
        for (const [key, select] of Object.entries(this.selects)) {
          const choices = key === "tag" ? this.tagOptions : select;
          choices.empty();
          for (const [value, label] of options[key]) choices.createEl("option", { text: label, attr: { value } });
          select.value = this.filters[key];
        }
        const scroll = this.list.scrollTop;
        this.renderNavigation();
        await this.renderResults();
        this.list.scrollTop = scroll;
        const scope = `${this.mode}:${this.filters.scope || ""}`;
        if (this.presentedScope !== scope) {
          this.presentedScope = scope;
          animateContent(this.list, { distance: 4, duration: 200 });
        }
      });
    }
    applyFilters() {
      this.pageSize = 60;
      this.list.scrollTop = 0;
      return this.renderResults();
    }

    renderNavigation() {
      this.nameEditor?.remove();
      this.nameEditor = null;
      this.scopeHeading.show();
      this.tree.empty();
      const current = this.filters.scope || "";
      const select = (parent, title, count, scope, mode = "papers", icon) => {
        const on = current === scope && this.mode === mode;
        const button = parent.createEl("button", { cls: "pnx-library-scope-button", attr: { "aria-current": on ? "page" : "false", title } });
        button.toggleClass("is-on", on);
        if (icon) setIcon(button.createSpan({ cls: "pnx-library-scope-icon", attr: { "aria-hidden": "true" } }), icon);
        button.createSpan({ cls: "pnx-library-scope-label", text: title });
        if (count !== "" && count != null) button.createSpan({ cls: "pnx-direction-count", text: String(count) });
        button.addEventListener("click", () => this.run(() => this.showMode(mode, { scope })));
        return button;
      };
      if (this.isResearchMode() && this.research) {
        renderResearchTree(this.tree, this.research, {
          currentScope: current,
          domainFold: this.domainFold,
          archiveExpanded: this.archiveTreeExpanded,
          onSelect: path => this.run(() => this.showMode(this.mode, { scope: path })),
          onToggleFold: path => {
            const opening = this.domainFold.delete(path);
            if (!opening) this.domainFold.add(path);
            return opening;
          },
          onToggleArchive: () => {
            const opening = !this.archiveTreeExpanded.delete(this.mode);
            if (opening) this.archiveTreeExpanded.add(this.mode);
            return opening;
          },
          onCreate: (parentPath, row) => {
            if (!row || !parentPath) return this.plugin.openResearchNoteForm(this.mode, parentPath);
            const kind = this.mode;
            this.inlineName(row, kind === "topic" ? "新专题名称" : "新想法名称", "", async name => {
              const path = await libraryService(this.plugin).createResearchNote(kind, name, { parentPath });
              await this.showMode(kind, { scope: path });
            });
          },
          bindTopicDrop: (button, row, path) => this.bindPaperTarget(button, row, { path, topic: true }),
          mkBtn, setIcon, animateContent,
        });
        return;
      }
      const { domains, other, unfiled } = this.catalog;
      select(this.tree, "全部论文", this.entries.length, "", "papers", "library");
      select(this.tree, "阅读队列", this.entries.filter(entry => [undefined, "", READING_UNREAD, "在读"].includes(entry.fm.reading)).length, "", "queue", "list-todo");
      if (unfiled) {
        const row = this.tree.createDiv();
        const button = select(row, "待归档", unfiled.count, unfiled.path, "papers", "inbox");
        this.bindPaperTarget(button, row, { path: unfiled.path });
        bindPdfDrop(row, files => this.importDroppedPdfs(files, unfiled.path), { onError: error => new Notice(error.message) });
      }
      const title = this.tree.createDiv({ cls: "pnx-library-tree-heading" });
      title.createSpan({ text: "研究方向" });
      this.addClassification = title.createEl("button", { cls: "pnx-library-classify-add", text: "新建", attr: {
        type: "button", "aria-label": "新建研究方向", title: "新建研究方向",
      } });
      this.addClassification.addEventListener("click", () => this.plugin.openPaperClassification());
      const renderDir = (parent, dir) => {
        const row = parent.createDiv({ cls: "pnx-library-direction" });
        const button = select(row, dir.label, dir.count, dir.path);
        if (dir.color) button.style.setProperty("--pnx-direction-color", dir.color);
        const more = mkBtn(row, "ellipsis", "管理" + dir.label, event => this.plugin.openDirectionMenu(event, dir, more));
        more.addClass("pnx-library-tree-add");
        button.addEventListener("contextmenu", event => {
          event.preventDefault(); this.plugin.openDirectionMenu(event, dir);
        });
        this.bindPaperTarget(button, row, { path: dir.path });
        if (dir.groupPath) {
          button.setAttribute("draggable", "true");
          button.addEventListener("dragstart", event => {
            this.directionDrag = dir;
            if (event.dataTransfer) {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", dir.label);
            }
          });
          button.addEventListener("dragend", () => { this.directionDrag = null; });
          this.bindDirectionDrop(row, row, async from => {
            if (from.groupPath !== dir.groupPath || from.path === dir.path) return;
            const undo = await libraryService(this.plugin).reorderDirections(dir.groupPath, from.path, dir.path);
            if (undo) this.plugin.offerUndo("已调整方向顺序", async () => { await undo(); await this.plugin.refreshBrowseViews(); });
            await this.plugin.refreshBrowseViews();
          });
        }
        bindPdfDrop(row, files => this.importDroppedPdfs(files, dir.path), { onError: error => new Notice(error.message) });
        return row;
      };
      for (const domain of domains) {
        const row = this.tree.createDiv({ cls: "pnx-library-domain" });
        const group = this.tree.createDiv({ cls: "pnx-library-domain-children" });
        const folded = this.domainFold.has(domain.path);
        group.toggle(!folded);
        const fold = mkBtn(row, "chevron-down", "展开或收起" + domain.label, () => {
          const opening = this.domainFold.delete(domain.path);
          if (!opening) this.domainFold.add(domain.path);
          group.toggle(opening);
          fold.setAttribute("aria-expanded", String(opening));
          if (opening) animateContent(group, { distance: 4, duration: 180 });
        });
        fold.setAttribute("aria-expanded", String(!folded));
        const button = select(row, domain.label, domain.count, domain.path, "papers", "layers");
        this.bindDirectionDrop(button, row, async from => {
          if (from.groupPath === domain.path) return;
          const service = libraryService(this.plugin);
          const oldPeers = this.catalog.byDomain.get(from.groupPath)?.directions || [];
          const originalNext = oldPeers[oldPeers.findIndex(dir => dir.path === from.path) + 1]?.path;
          await service.moveDirection(from.path, domain.path);
          this.plugin.offerUndo(`已将方向移至「${domain.label}」`, async () => {
            await service.moveDirection(from.path, from.groupPath, domain.path);
            if (originalNext && this.app.vault.getAbstractFileByPath(originalNext))
              await service.reorderDirections(from.groupPath, from.path, originalNext);
            await this.plugin.refreshBrowseViews();
          });
          await this.plugin.refreshBrowseViews();
        });
        if (domain.color) button.style.setProperty("--pnx-direction-color", domain.color);
        button.addEventListener("contextmenu", event => {
          event.preventDefault(); this.plugin.openDomainMenu(event, domain);
        });
        const add = mkBtn(row, "plus", "在" + domain.label + "新建方向", () =>
          this.inlineName(group, "新研究方向名称", "", direction => this.plugin.createPaperClassification({ domainPath: domain.path, direction })));
        add.addClass("pnx-library-domain-add");
        const showChildren = () => {
          this.domainFold.delete(domain.path);
          group.show();
          fold.setAttribute("aria-expanded", "true");
        };
        add.addEventListener("click", showChildren);
        let expand;
        row.addEventListener("dragover", () => {
          if (!this.plugin.paperDrag || !this.domainFold.has(domain.path) || expand) return;
          expand = setTimeout(showChildren, 430);
        });
        row.addEventListener("dragleave", () => { clearTimeout(expand); expand = null; });
        const more = mkBtn(row, "ellipsis", "管理" + domain.label, event => this.plugin.openDomainMenu(event, domain, more));
        more.addClass("pnx-library-tree-add");
        for (const dir of domain.directions) renderDir(group, dir);
      }
      for (const dir of other) renderDir(this.tree, dir);
      this.topicDropGroup = this.tree.createDiv({ cls: "pnx-library-topic-drop" });
      this.topicDropGroup.hide();
      const domain = this.catalog.byDomain.get(current);
      const direction = this.catalog.byPath.get(current);
      this.scopeHeading.setText(this.mode === "queue" ? "阅读队列" : direction?.fullLabel || domain?.label || "全部论文");
      const editable = this.mode === "papers" && Boolean(domain || (direction && direction !== unfiled));
      this.scopeEdit.toggle(editable);
      this.scopeColor.toggle(editable);
      const color = (domain || direction)?.color;
      if (editable) this.scopeColor.value = /^#[a-f0-9]{6}$/i.test(color || "") ? color : "#557b68";
    }

    renderChips() {
      this.chips.empty();
      const filters = Object.keys(this.selects).filter(key => key !== "sort" && this.filters[key]);
      for (const key of filters) {
        const value = this.filters[key];
        const label = Array.from(this.selects[key].querySelectorAll("option")).find(option => option.getAttribute("value") === value)?.textContent || value;
        this.chips.createEl("button", { text: label + " ×", attr: { "aria-label": "移除筛选 " + label } })
          .addEventListener("click", () => { this.filters[key] = ""; this.selects[key].value = ""; this.applyFilters(); });
      }
      if (filters.length > 1) this.chips.createEl("button", { text: "清除全部" }).addEventListener("click", () => {
        for (const key of filters) { this.filters[key] = ""; this.selects[key].value = ""; }
        this.applyFilters();
      });
    }

    updateSelection() {
      const visible = new Set((this.visibleEntries || []).filter(entry => entry.kind === "paper").map(entry => entry.path));
      const hidden = [...this.selectedPapers].filter(path => !visible.has(path)).length;
      this.selectionLabel.setText(this.selectedPapers.size ? `已选 ${this.selectedPapers.size} 篇` + (hidden ? `，其中 ${hidden} 篇不在当前结果中` : "") : "选择论文");
      const active = Boolean(this.selectionMode || this.selectedPapers.size);
      this.batchBar.toggle(active);
      this.batchBar.toggleClass("is-active", active);
      this.list.toggleClass("is-selecting", active);
      this.selectionToggle?.setAttribute("aria-pressed", String(active));
      this.selectResults.setText(`选择全部 ${visible.size} 条结果`);
      this.selectResults.disabled = !visible.size;
      this.keepVisible.toggle(hidden > 0);
      this.archive.disabled = !this.selectedPapers.size;
      this.topicButton.disabled = !this.selectedPapers.size;
      this.compareButton.disabled = this.selectedPapers.size < 2;
    }

    renderScopeOverview(scoped) {
      const path = this.filters.scope;
      const direction = path && this.catalog.byPath.get(path);
      this.scopeDiscovery.toggle(this.mode === "papers" && !!path && !!scoped.length &&
        (Boolean(direction) || this.catalog.byDomain.has(path)));
      const show = this.mode === "papers" && !!direction && path !== this.catalog.unfiled?.path;
      this.scopeOverview.toggle(show);
      if (!show) return;
      if (this.overviewPath !== path) this.scopeOverview.open = false;
      this.overviewPath = path;
      const body = this.scopeOverviewBody;
      body.empty();
      const tagCounts = new Map();
      for (const paper of scoped) for (const tag of paper.fm.tags || []) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
      const tags = [...tagCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6);
      const years = scoped.map(paper => Number(paper.fm.year)).filter(year => year > 0);
      const unread = scoped.filter(paper => !paper.fm.reading || paper.fm.reading === READING_UNREAD).length;
      const dateRange = years.length && (Math.min(...years) === Math.max(...years) ? String(years[0]) : Math.min(...years) + "–" + Math.max(...years));
      body.createEl("p", { text: [`${scoped.length} 篇论文`, `${unread} 篇未读`, dateRange].filter(Boolean).join(" · ") });
      const raw = this.state.records.find(record => record.path === path)?.content || "";
      const text = splitFrontmatter(raw)?.tail || raw;
      const headings = markdownHeadings(text);
      for (const [index, heading] of headings.entries()) {
        if (heading.level !== 2 || !/^(研究问题|主要技术路线|当前关注的问题|方向综述|研究综述)$/.test(heading.name)) continue;
        const next = headings.slice(index + 1).find(candidate => candidate.level <= 2);
        const passage = text.slice(heading.contentStart, next?.start).replace(/<!--[\s\S]*?-->/g, "").trim();
        if (passage) {
          const overview = /^(方向综述|研究综述)$/.test(heading.name);
          const preview = overview ? extractExcerpt(passage.replace(/^ {0,3}#{3,6}[ \t]+.*$/gm, "")) :
            passage.length > 240 ? passage.slice(0, 240) + "…" : passage;
          if (!preview) continue;
          body.createEl("strong", { text: heading.title });
          body.createEl("p", { text: preview });
        }
      }
      if (tags.length) {
        const row = body.createDiv({ cls: "pnx-library-info" });
        for (const [tag, count] of tags) {
          row.createEl("button", { cls: "pnx-pill-tag", text: `${tag} · ${count}` })
            .addEventListener("click", () => { this.filters.tag = tag; this.selects.tag.value = tag; this.applyFilters(); });
        }
      }
      const actions = body.createDiv({ cls: "pnx-scope-overview-actions" });
      actions.createEl("button", { text: "问 AI", attr: { type: "button" } })
        .addEventListener("click", () => this.run(() => this.plugin.openAiChat(path)));
      actions.createEl("button", { text: "打开方向索引", attr: { type: "button" } })
        .addEventListener("click", () => this.openFile(path));
    }

    async renderResults() {
      if (!this.entries) return;
      if (this.isResearchMode()) {
        if (!this.research) return;
        this.scopeOverview.hide();
        this.scopeEdit.hide();
        this.batchBar.toggle(false);
        const selected = this.filters.scope ? this.research.byPath.get(this.filters.scope) : null;
        const filtering = Boolean(this.filters.q.trim() || this.filters.tag);
        this.controls.toggle(!selected);
        this.chips.toggle(!selected);
        this.result.toggle(!selected);
        this.list.empty();
        this.list.toggleClass("is-doc", Boolean(selected));
        if (selected) {
          this.visibleEntries = [selected];
          await renderResearchDocument(this.list, selected, this.research, {
            app: this.app, plugin: this.plugin, Component, MarkdownRenderer, splitFrontmatter,
            patchScalarField, hasReadableSection, IDEA_STAGES, setIcon, Notice,
            onNavigate: path => this.run(() => this.showMode(this.mode, { scope: path })),
            onCreateChild: parentPath => this.plugin.openResearchNoteForm(this.mode, parentPath),
            onOpenFile: path => this.openFile(path),
            onOpenAction: (entry, action) => this.plugin.openResearchAction(entry, action),
            onOpenMenu: (event, entry, anchor) => this.openResearchMenu(event, entry, anchor),
            onRefresh: () => this.refresh(),
            setRenderer: comp => this.setDocRenderer(comp),
          });
        } else {
          this.setDocRenderer(null);
          this.renderChips();
          this.visibleEntries = renderResearchOverview(this.list, this.research, {
            query: this.filters.q,
            tag: this.filters.tag,
            archiveOpen: this.archiveOpen,
            onToggleArchive: open => { this.archiveOpen = open; },
            onOpenDoc: path => this.run(() => this.showMode(this.mode, { scope: path })),
            onOpenMenu: (event, entry, anchor) => this.openResearchMenu(event, entry, anchor),
            setIcon,
          });
          const countLabel = this.mode === "topic" ? "个专题" : "条想法";
          this.result.setText(filtering
            ? `${this.visibleEntries.length} ${countLabel}`
            : `${this.research.activeRoots.length} 个${this.mode === "topic" ? "专题" : "项目"} · 共 ${this.entries.length} ${countLabel}`);
        }
        this.plugin.trackAiLeaf(this.leaf, false);
        return;
      }
      this.list.toggleClass("is-doc", false);
      this.controls.toggle(true);
      this.chips.toggle(true);
      this.result.toggle(true);
      this.setDocRenderer(null);
      this.renderChips();
      const f = this.filters;
      const q = f.q.trim().toLowerCase();
      const scoped = f.scope
        ? this.entries.filter(entry => this.catalog.byPaper.get(entry.path)?.path === f.scope || this.catalog.byPaper.get(entry.path)?.groupPath === f.scope)
        : this.entries;
      this.renderScopeOverview(scoped);
      const ranked = q ? searchEntries(scoped.map(entry => {
        if (!entry.search) entry.search = prepareSearchEntry(entry).search;
        return entry;
      }), q) : [];
      const matches = new Map(ranked.map(result => [result.entry.path, result]));
      const entries = scoped.filter((r) => {
        const reading = r.fm.reading || READING_UNREAD;
        return (!q || matches.has(r.path)) &&
          (!f.reading || (f.reading === "active" ? [READING_UNREAD, "在读"].includes(reading) : reading === f.reading)) &&
          (!f.year || String(r.fm.year) === f.year) && (!f.direction || [r.direction, this.state.index.nodes.get(r.node?.parent)?.title].includes(f.direction)) &&
          (!f.importance || (f.importance === "none" ? r.fm.importance == null : String(r.fm.importance) === f.importance)) &&
          (!f.tag || (r.fm.tags || []).some(tag => tag.toLowerCase() === f.tag.toLowerCase()));
      }).sort((a, b) => (q ? (matches.get(b.path)?.score || 0) - (matches.get(a.path)?.score || 0) : 0) || (f.sort === "title" ? a.title.localeCompare(b.title) :
        (f.sort === "importance" ? (b.fm.importance || 0) - (a.fm.importance || 0) : Number(b.fm.year || 0) - Number(a.fm.year || 0)) || a.title.localeCompare(b.title)));
      this.visibleEntries = entries;
      this.plugin.trackAiLeaf(this.leaf, false);
      this.updateSelection();
      this.list.empty();
      const unread = entries.filter(entry => entry.kind === "paper" && (!entry.fm.reading || entry.fm.reading === READING_UNREAD)).length;
      this.result.setText(`${entries.length} 篇`);
      this.result.setAttribute("title", `${entries.length} 篇论文${unread ? `，${unread} 篇未读` : ""}`);
      if (!entries.length) {
        this.list.createDiv({ cls: "pnx-library-empty" }).createEl("p", {
          text: this.entries.length ? "没有找到匹配的论文。" : "暂无论文",
        });
        return;
      }
      for (const entry of entries.slice(0, this.pageSize)) {
        const evidence = q ? formatSearchEvidence(matches.get(entry.path).matches) : null;
        this.renderPaperRow(entry, evidence);
      }
      if (entries.length > this.pageSize) {
        this.list.createEl("button", { cls: "pnx-library-next-page", text: `再显示 ${Math.min(60, entries.length - this.pageSize)} 篇` })
          .addEventListener("click", () => {
            const top = this.list.scrollTop;
            this.pageSize += 60; this.renderResults(); this.list.scrollTop = top;
          });
      }
    }

    renderPaperRow(entry, evidence) {
      const row = this.list.createEl("article", { cls: "pnx-library-row", attr: { draggable: "true" } });
      row.addEventListener("dragstart", event => {
        const paths = this.selectionMode && this.selectedPapers.has(entry.path) ? [...this.selectedPapers] : [entry.path];
        const drop = this.topicDropGroup;
        const clear = () => {
          if (this.plugin.paperDrag?.clear === clear) this.plugin.paperDrag = null;
          row.removeClass("is-dragging");
          drop?.hide();
          drop?.empty();
        };
        this.plugin.paperDrag?.clear();
        this.plugin.paperDrag = { paths, clear, from: this };
        row.addClass("is-dragging");
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = "copyMove";
          event.dataTransfer.setData("text/plain", paths.length === 1 ? entry.title : `${paths.length} 篇论文`);
        }
        if (drop) {
          const topics = this.state.records.filter(record => {
            const node = this.state.index.nodes.get(record.path);
            return node?.kind === "topic" && !parseFrontmatter(record.content).archived;
          });
          if (topics.length) {
            drop.show();
            drop.createDiv({ cls: "pnx-library-tree-heading", text: "拖入以加入专题" });
            for (const topic of topics) {
              const target = drop.createEl("button", { text: entityLabel(this.state.index.nodes.get(topic.path)), attr: { type: "button" } });
              this.bindPaperTarget(target, target, { path: topic.path, topic: true });
            }
          }
        }
      });
      row.addEventListener("dragend", () => this.plugin.paperDrag?.clear());
      const choose = row.createEl("input", { type: "checkbox", cls: "pnx-library-row-select", attr: { "aria-label": `选择 ${entry.title}` } });
      choose.checked = this.selectedPapers.has(entry.path);
      row.toggleClass("is-selected", choose.checked);
      const updateCheck = () => {
        if (choose.checked) this.selectedPapers.add(entry.path); else this.selectedPapers.delete(entry.path);
        row.toggleClass("is-selected", choose.checked);
        this.updateSelection();
      };
      choose.addEventListener("change", updateCheck);
      const title = row.createEl("button", { cls: "pnx-library-title", text: paperDisplayTitle(entry.title),
        attr: { type: "button" } });
      const open = event => {
        if (this.selectionMode || event?.shiftKey) {
          if (event?.shiftKey) this.selectionMode = true;
          choose.checked = !choose.checked;
          updateCheck();
          return;
        }
        if (evidence?.destination) {
          const queue = this.mode === "queue" ? this.visibleEntries.map(item => item.path) : null;
          return this.run(() => this.plugin.openSearchMatch(entry.path, evidence.destination, queue ? { mode: "queue", queue } : {}, entry.kind));
        }
        return this.openCard(entry.path);
      };
      title.addEventListener("click", open);
      row.addEventListener("click", event => {
        if (!event.target.closest?.('button, input, a, [role="button"]') && !row.ownerDocument?.getSelection?.()?.toString()) return open(event);
      });
      const info = row.createDiv({ cls: "pnx-library-info" });
      const publication = paperPublication(entry.fm.venue, entry.fm.year, entry.title);
      if (publication) info.createSpan({ cls: "pnx-library-meta-text", text: publication });
      const direction = this.catalog.byPaper.get(entry.path);
      if (direction?.label && direction.path !== this.filters.scope) {
        const category = info.createSpan({ cls: "pnx-library-paper-direction", text: direction.label, attr: { title: direction.fullLabel || direction.label } });
        if (direction.color) category.style.setProperty("--pnx-direction-color", direction.color);
      }
      const status = entry.fm.reading || READING_UNREAD;
      const [icon, tone] = readingStyles[status] || readingStyles["未读"];
      const badge = info.createSpan({ cls: `pnx-pill-status pnx-library-reading ${tone}` });
      setIcon(badge.createSpan({ attr: { "aria-hidden": "true" } }), icon);
      badge.createSpan({ text: status });
      if (evidence?.label) row.createDiv({ cls: "pnx-library-info pnx-library-evidence", text: "命中" + evidence.label });
      const summary = evidence?.excerpt || entry.fm.summary;
      if (summary) row.createEl("p", { cls: "pnx-library-summary", text: summary });

      const tags = entry.fm.tags || [];
      if (tags.length) this.renderPaperTags(row, tags);
      const toolbar = row.createDiv({ cls: "pnx-library-row-tools" });
      const quick = toolbar.createDiv({ cls: "pnx-library-row-quick" });
      const pdf = entry.fm.pdf && this.app.vault.getAbstractFileByPath(join(dirname(entry.path), entry.fm.pdf));
      if (pdf?.extension === "pdf") mkBtn(quick, "file-type", "打开 PDF", () => this.run(() => this.app.workspace.getLeaf("tab").openFile(pdf)));
      mkBtn(quick, "message-square", "问 AI", () => this.run(() => this.plugin.revealAiChat({ type: "paper", path: entry.path, title: entry.title })));
      const more = toolbar.createEl("button", { cls: "pnx-library-row-more", attr: { type: "button", "aria-label": "论文操作", title: "论文操作" } });
      setIcon(more, "ellipsis");
      more.addEventListener("click", event => this.plugin.openPaperMenu(event, entry.path, more));
      row.addEventListener("contextmenu", event => {
        event.preventDefault();
        this.plugin.openPaperMenu(event, entry.path);
      });
    }

    renderPaperTags(row, tags) {
      const bar = row.createDiv({ cls: "pnx-library-tags" });
      for (const tag of tags) bar.createSpan({ cls: "pnx-pill-tag", text: tag, attr: { title: tag } });
      if (tags.length < 2) return;
      const toggle = bar.createEl("button", { cls: "pnx-library-tag-toggle", attr: { type: "button", "aria-label": "展开全部标签", "aria-expanded": "false" } });
      for (const count of [3, 2, 1]) {
        if (tags.length > count) toggle.createSpan({ cls: `pnx-tags-more-${count}`, text: `+${tags.length - count}` });
      }
      toggle.createSpan({ cls: "pnx-tags-less", text: "收起" });
      toggle.addEventListener("click", () => {
        const expanded = toggle.getAttribute("aria-expanded") !== "true";
        toggle.setAttribute("aria-expanded", String(expanded));
        toggle.setAttribute("aria-label", expanded ? "收起标签" : "展开全部标签");
        bar.toggleClass("is-expanded", expanded);
      });
    }

    openCard(path) {
      const queue = this.mode === "queue" ? this.visibleEntries.map(entry => entry.path) : null;
      return this.plugin.openBrowse(path, false, null, { mode: queue ? "queue" : "library", queue });
    }

    openFile(path) { return this.run(async () => { const file = this.app.vault.getAbstractFileByPath(path); if (!file) throw new Error("文件已移动，请刷新列表。" );
      if (file.extension === "md") {
        const fm = parseFrontmatter(await this.app.vault.read(file));
        if ((fm.kind || kindOfPath(this.state?.schema || DEFAULT_SCHEMA, file.path)) === "paper") this.plugin.openBrowse(file.path);
        else await this.plugin.openPaperNote(file);
      }
      else await this.app.workspace.getLeaf("tab").openFile(file);
    }); }
    async openArchive() {
      if (!this.selectedPapers.size) return;
      return this.run(async () => {
        const paths = [...this.selectedPapers];
        const state = await libraryService(this.plugin).snapshot();
        const catalog = await viewDirectionCatalog(this.plugin, state);
        const modal = new Modal(this.app); styleModal(modal); modal.setTitle("移动到方向");
        modal.contentEl.createEl("p").setText(`将 ${paths.length} 篇论文及附件移动到同一个研究方向。`);
        const list = modal.contentEl.createDiv({ cls: "pnx-resource-list" });
        for (const path of paths) list.createEl("p").setText(state.index.nodes.get(path)?.title || path);
        const dirRow = modal.contentEl.createDiv({ cls: "pnx-field" });
        dirRow.createSpan({ cls: "pnx-form-key" }).setText("方向");
        const select = directionPicker(dirRow, catalog, {
          label: "目标研究方向", recents: this.plugin.settings.recentDirections,
          onChange: value => { apply.disabled = !value; },
        });
        const status = modal.contentEl.createDiv({ cls: "pnx-form-error", attr: { role: "status", "aria-live": "polite" } });
        const formActions = modal.contentEl.createDiv({ cls: "pnx-form-actions" });
        const close = formActions.createEl("button"); close.setText("取消"); close.addEventListener("click", () => modal.close());
        const apply = formActions.createEl("button", { cls: "mod-cta" }); apply.setText("确认移动"); apply.disabled = true;
        let busy = false;
        const nativeClose = modal.close.bind(modal); modal.close = () => { if (!busy) nativeClose(); };
        apply.addEventListener("click", async () => {
          if (busy || !select.value) return; busy = true; apply.disabled = true; select.element.hide(); close.disabled = true;
          status.setText("正在归档…");
          try {
            const results = await libraryService(this.plugin).movePapers(paths, select.value);
            list.empty();
            for (const result of results) {
              const row = list.createDiv({ cls: "pnx-resource-row" });
              row.createSpan().setText(`${state.index.nodes.get(result.path)?.title || result.path}：${result.ok ? result.skipped ? "已在这个方向" : "已归档" : result.error}`);
              if (result.ok) this.selectedPapers.delete(result.path);
            }
            status.setText(`完成 ${results.filter((r) => r.ok).length} 篇，未完成 ${results.filter((r) => !r.ok).length} 篇。未完成项可从首页恢复。`);
            try { await this.plugin.refreshBrowseViews(); this.renderResults(); }
            catch (error) { status.setText(status.textContent + " 文件结果已保存，列表刷新失败，请重新打开列表。"); }
          } catch (error) { status.setText(error.message); }
          finally { busy = false; close.disabled = false; close.setText("关闭"); }
        });
        modal.open();
      });
    }
    onClose() {
      this.closed = true;
      ++this.version;
      this.tabsIndicator?.dispose();
      if (this.plugin.paperDrag?.from === this) this.plugin.paperDrag.clear();
      this.setDocRenderer(null);
      this.state = null;
      this.entries = null;
      this.visibleEntries = null;
      this.research = null;
      this.catalog = null;
      this.selectedPapers.clear();
      this.contentEl.empty();
    }
  };
}

module.exports = { createLibraryView };
