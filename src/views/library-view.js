"use strict";

const { bindInlineInput, bindPdfDrop } = require("../components/direct-actions.js");
const { directionPicker } = require("../components/directions.js");
const { entityLabel, paperDisplayTitle, paperPublication } = require("../components/entity-labels.js");
const { replaceNextStep, replaceResearchSection } = require("../research-content.js");
const { splitFrontmatter } = require("../core/frontmatter.js");
const { markdownHeadings } = require("../markdown-headings.js");
const { prepareSearchEntry, searchEntries, formatSearchEvidence } = require("../paper-search.js");
const { attachSegmentedIndicator } = require("../components/segmented-control.js");
const { buildResearchData, extractExcerpt, renderResearchTree, renderResearchOverview, renderResearchDocument, researchStatusFilters, updateResearchStatus } = require("./research-workspace.js");
const { dirname, join } = require("path").posix;

const readingStyles = {
  "未读": ["circle", "is-muted"], "在读": ["circle-dot", "is-active"],
  "已读": ["check", "is-done"], "精读": ["star", "is-strong"],
};

function createLibraryView({ ItemView, Notice, Modal, setIcon, LIBRARY_VIEW_TYPE, PINAKES_ICON_ID, READING_UNREAD, DEFAULT_SCHEMA, LibraryActions, libraryService, parseFrontmatter, kindOfPath, mkBtn, styleModal, viewDirectionCatalog, animateContent, Component, Scope, MarkdownRenderer, hasReadableSection }) {
  return class LibraryView extends ItemView {
    constructor(leaf, plugin) {
      super(leaf); this.plugin = plugin; this.mode = "papers"; this.filters = {}; this.version = 0; this.closed = false; this.selectedPapers = new Set(); this.docRenderer = null;
      this.progressDrafts = new Map();
      this.todoDrafts = new Map();
      this.questionDrafts = new Map();
      this.researchDisclosures = new Set();
      this.pages = new Map();
      this.backStack = [];
    }
    getViewType() { return LIBRARY_VIEW_TYPE; }
    getDisplayText() { return ({ papers: "论文库", queue: "阅读队列", topic: "专题研究", idea: "研究想法" })[this.mode]; }
    getIcon() { return "list"; }
    getState() {
      return { mode: this.mode, filters: { ...this.filters }, scroll: this.list?.scrollTop || 0,
        pageSize: this.pageSize, archiveOpen: this.archiveOpen, backLabel: this.backLabel };
    }
    async setState(state, result) {
      if (!["papers", "queue", "topic", "idea"].includes(state?.mode)) return;
      if (result) result.history = true;
      if (!this.list) {
        this.initialState = state;
        return;
      }
      await this.restorePage(state);
    }
    async showMode(mode, initialFilters) {
      const page = initialFilters === undefined && mode !== this.mode ? this.pages.get(mode) : null;
      return this.navigate(page || { mode, filters: initialFilters || {} });
    }
    async navigate(page) {
      page = { ...page, backLabel: this.getDisplayText() };
      if (!this.leaf.history?.back) this.backStack.push(this.getState());
      if (this.leaf.getViewState) {
        return this.leaf.setViewState({ ...this.leaf.getViewState(), state: page });
      }
      return this.restorePage(page);
    }
    async goBack() {
      // Obsidian restores the view state on restart, but can discard the previous leaf history.
      const history = this.leaf.history;
      if (this.backLabel && history?.back && history.backHistory?.length !== 0) return history.back();
      const page = this.backStack.pop();
      if (page) return this.restorePage(page);
      return this.openResearchOverview();
    }
    async onOpen() {
      this.closed = false;
      this.presentedScope = null;
      const root = this.contentEl; root.empty(); root.addClass("pnx"); root.addClass("pnx-library");
      const top = this.toolbar = root.createDiv({ cls: "pnx-library-toolbar" });
      mkBtn(top, PINAKES_ICON_ID, "返回首页", () => this.plugin.activateHome());
      this.backButton = mkBtn(top, "chevron-left", "返回上一页", () => this.goBack());
      this.tabs = top.createDiv({ cls: "pnx-library-tabs", attr: { role: "group", "aria-label": "研究页面" } });
      for (const [mode, label] of [["papers", "论文库"], ["topic", "专题研究"], ["idea", "研究想法"]]) {
        const tab = this.tabs.createEl("button", { text: label, attr: { type: "button", "data-mode": mode } });
        tab.addEventListener("click", () => {
          const target = mode === "papers" ? this.lastPaperMode || mode : mode;
          if (target !== this.mode) return this.showMode(target);
        });
      }
      this.tabsIndicator = attachSegmentedIndicator(this.tabs);
      this.add = top.createEl("button", { cls: "mod-cta pnx-library-add", attr: { type: "button" } });
      setIcon(this.add.createSpan({ attr: { "aria-hidden": "true" } }), "plus");
      this.addLabel = this.add.createSpan();
      this.add.addEventListener("click", () => this.run(async () => {
        if (["papers", "queue"].includes(this.mode)) {
          const actions = new LibraryActions(this.app, this.plugin);
          await actions.openAddPaper({ directionPath: this.catalog?.byPath.has(this.filters.scope) ? this.filters.scope : undefined, domainPath: this.catalog?.byDomain.has(this.filters.scope) ? this.filters.scope : undefined });
        } else this.startResearchCreate(this.researchCreate);
      }));
      mkBtn(top, "message-square", "问 AI", () => this.run(() => this.plugin.revealAiChat()));
      this.layout = root.createDiv({ cls: "pnx-library-layout" });
      const navigationId = "pnx-library-directory-" + Math.random().toString(36).slice(2);
      this.navigation = this.layout.createEl("aside", { cls: "pnx-library-nav", attr: { id: navigationId } });
      this.tree = this.navigation.createEl("nav", { attr: { "aria-label": "浏览论文库" } });
      this.domainFold = new Set();
      this.documentFold = new Set();
      this.archiveTreeExpanded = new Set();
      const pane = this.pane = this.layout.createDiv({ cls: "pnx-library-pane" });
      this.scopeHeader = pane.createDiv({ cls: "pnx-library-scope" });
      const directory = this.scopeHeader.createDiv({ cls: "pnx-library-directory-control" });
      this.researchDirectory = directory.createEl("button", { cls: "pnx-research-directory-current", attr: {
        type: "button", "aria-controls": navigationId, "aria-expanded": "false",
      } });
      this.researchDirectoryName = this.researchDirectory.createSpan();
      setIcon(this.researchDirectory.createSpan({ attr: { "aria-hidden": "true" } }), "chevron-down");
      this.researchDirectory.addEventListener("click", () => this.setNavigation(!this.navOpen || this.navPreview));
      this.researchDirectory.addEventListener("pointerenter", event => {
        clearTimeout(this.researchNavTimer);
        if (this.isResearchMode() && event.pointerType === "mouse" && !this.navOpen)
          this.setNavigation(true, { preview: true });
      });
      const closePreview = () => {
        if (this.navPreview) this.researchNavTimer = setTimeout(() => this.setNavigation(false), 160);
      };
      directory.addEventListener("pointerleave", closePreview);
      this.navigation.addEventListener("pointerenter", () => clearTimeout(this.researchNavTimer));
      this.navigation.addEventListener("pointerleave", closePreview);
      this.navigation.addEventListener("focusin", () => { this.navPreview = false; clearTimeout(this.researchNavTimer); });
      this.navigationToggle = directory.createEl("button", { cls: "pnx-library-nav-toggle", attr: {
        type: "button", "aria-expanded": "false", "aria-controls": navigationId, "aria-label": "浏览研究方向", title: "浏览研究方向",
      } });
      setIcon(this.navigationToggle, "panel-left");
      this.navigationToggle.addEventListener("click", () => this.setNavigation(!this.navOpen));
      root.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !this.navOpen) return;
        event.preventDefault();
        this.setNavigation(false);
        (this.isResearchMode() ? this.researchDirectory : this.navigationToggle).focus();
      });
      this.layout.addEventListener("click", event => {
        if (this.navOpen && !this.navigation.contains(event.target) && !directory.contains(event.target)) this.setNavigation(false);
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
      this.researchCreate = pane.createDiv({ cls: "pnx-rw-create" });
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
      await this.restorePage(this.initialState || { mode: this.mode });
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

    inlineName(parent, label, initial, save, onClose = () => {}, inputOptions) {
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
      }, () => { if (!busy) close(); }, inputOptions);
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

    setNavigation(open, { preview = false } = {}) {
      clearTimeout(this.researchNavTimer);
      this.navOpen = open;
      this.navPreview = open && preview;
      this.layout.toggleClass("is-nav-open", open);
      this.navigationToggle.setAttribute("aria-expanded", String(open));
      this.researchDirectory.setAttribute("aria-expanded", String(open));
      if (open) {
        animateContent(this.tree, { distance: 4, duration: 170 });
        if (!preview) (this.tree.querySelector?.('[aria-current="page"]') || this.tree.querySelector?.("button"))?.focus({ preventScroll: true });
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
    async openResearchOverview() {
      if (!this.research) return;
      const filters = { ...this.filters, researchOverview: true };
      delete filters.scope;
      return this.navigate({ mode: this.mode, filters });
    }

    async openResearchDocument(path, { focusQuestion = false, showAdvancing = false } = {}) {
      if (!this.research?.byPath.has(path)) return;
      if (showAdvancing) this.researchDisclosures.add(path + ":advancing");
      this.focusResearchQuestion = focusQuestion;
      await this.navigate({ mode: this.mode, filters: { ...this.filters, scope: path } });
      if (!focusQuestion && this.filters.scope === path)
        this.list.querySelector(".pnx-rw-title")?.focus({ preventScroll: true });
    }

    startResearchCreate(host, parentPath = "") {
      const mode = this.mode;
      const label = mode === "topic" ? "输入专题名称，回车创建" : "写下想法，回车创建";
      this.inlineName(host, label, "", async title => {
        const path = await libraryService(this.plugin).createResearchNote(mode, title, { parentPath });
        if (this.closed || this.mode !== mode) return;
        await this.refresh();
        await this.openResearchDocument(path, { focusQuestion: mode === "topic" });
      }, () => {}, { commitOnBlur: false });
    }

    async writeResearchSection(entry, update, onSaved) {
      try {
        const file = this.app.vault.getAbstractFileByPath(entry.path);
        if (!file) throw new Error("找不到笔记。");
        await this.app.vault.process(file, text => {
          if (file.path !== entry.path || parseFrontmatter(text).archived) throw new Error("笔记已移动或归档。");
          return update(text);
        });
        libraryService(this.plugin).invalidateRecord(file);
      } catch (error) {
        new Notice(error.message);
        return false;
      }
      onSaved?.();
      await this.plugin.refreshBrowseViews().catch(console.warn);
      return true;
    }

    toggleResearchFold(path, folded = this.domainFold) {
      const opening = folded.delete(path);
      if (!opening) folded.add(path);
      return opening;
    }

    changeResearchNext(entry, expected, replacement, onSaved) {
      return this.writeResearchSection(entry, text => replaceNextStep(text, expected, replacement), onSaved);
    }

    clearResearchFilters() {
      for (const key of ["q", "tag", "status"]) this.filters[key] = "";
      this.search.value = this.selects.tag.value = this.selects.status.value = "";
      this.filterControl.open = false;
      this.search.focus();
      return this.applyFilters();
    }

    openResearchFile(path, heading) {
      if (heading && this.app.workspace.openLinkText) {
        return this.run(() => this.app.workspace.openLinkText(`${path}#${heading}`, path, true));
      }
      return this.openFile(path);
    }

    async changeResearchStatus(entry, field, expected, value) {
      try {
        const file = await updateResearchStatus(this.app, entry, field, expected, value);
        libraryService(this.plugin).invalidateRecord(file);
      } catch (error) {
        new Notice(error.message);
      }
      await this.plugin.refreshBrowseViews().catch(console.warn);
    }
    openResearchMenu(event, entry, anchor) {
      const inDetail = this.filters.scope === entry.path;
      const createChild = inDetail && !entry.isArchived && !this.research.directChildren(entry.path).length;
      this.plugin.showMenu(event, [
        ["编辑", "pencil", () => this.plugin.openResearchAction(entry, "edit")],
        ["打开原文", "file-text", () => this.openFile(entry.path)],
        createChild ? [this.mode === "topic" ? "新建子专题" : "新建子文档", "plus", () => {
          if (this.nameEditor) return;
          this.startResearchCreate(this.list.querySelector(".pnx-rw-doc").createDiv({ cls: "pnx-rw-create-child" }), entry.path);
        }] : null,
        inDetail ? ["问 AI", "message-square", () => this.plugin.revealAiChat()] : null,
        entry.kind === this.research?.leafKind ? ["批注", "message-square", () => this.plugin.openResearchAction(entry, "card")] : null,
        [entry.fm.archived ? "取消归档" : "归档", entry.fm.archived ? "archive-restore" : "archive",
          () => this.run(() => this.plugin.openResearchAction(entry, "archive"))],
        entry.kind === this.research?.leafKind ? ["删除", "trash-2", () => this.plugin.openResearchAction(entry, "delete")] : null,
      ], anchor);
    }
    async restorePage({ mode, filters: initialFilters = {}, scroll = 0, pageSize, archiveOpen = false, backLabel }) {
      if (this.entries) this.pages.set(this.mode, this.getState());
      this.backLabel = backLabel;
      this.archiveOpen = archiveOpen;
      this.focusResearchQuestion = this.focusResearchQuestion && mode === "topic" && !!initialFilters.scope;
      this.nameEditor?.remove();
      this.nameEditor = null;
      this.setDocRenderer(null);
      this.mode = mode;
      if (!this.isResearchMode()) this.lastPaperMode = mode;
      this.leaf.updateHeader?.();
      this.titleEl?.setText(this.getDisplayText());
      this.backButton.toggle(Boolean(backLabel));
      this.backButton.setAttribute("title", backLabel ? "返回" + backLabel : "返回上一页");
      this.setNavigation(false);
      this.selectionMode = false;
      this.selectedPapers.clear();
      this.filters = { reading: "", q: "", year: "", direction: "", importance: "", tag: "", status: "", sort: (mode === "idea" || mode === "topic") ? "recent" : "year", ...initialFilters };
      if (mode === "queue" && ![READING_UNREAD, "在读"].includes(this.filters.reading)) this.filters.reading = "";
      const papers = mode === "papers" || mode === "queue";
      const isResearch = !papers;
      if (isResearch && !["recent", "title", "relevance"].includes(this.filters.sort)) this.filters.sort = "recent";
      this.layout.toggleClass("is-research", isResearch);
      this.navigation.toggle(true);
      this.navigation.toggleClass("is-research", isResearch);
      this.tree.setAttribute("aria-label", isResearch ? (mode === "topic" ? "专题目录" : "想法目录") : "浏览论文库");
      if (this.pane) this.pane.toggleClass("is-research", isResearch);
      this.scopeHeading.setText(this.getDisplayText());
      this.navigationToggle.toggle(papers);
      this.add.show();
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
      this.search = this.controls.createEl("input", { type: "search", placeholder, attr: { "aria-label": isResearch ? placeholder : "搜索笔记" } });
      this.search.value = this.filters.q;
      this.search.addEventListener("input", () => { this.filters.q = this.search.value; this.applyFilters(); });
      const filters = this.filterControl = this.controls.createEl("details", { cls: "pnx-library-filter-control" });
      filters.createEl("summary", { text: papers ? "筛选" : "筛选与排序" });
      const panel = filters.createDiv({ cls: "pnx-library-filter-panel" });
      this.selects = {};
      this.tagOptions = null;
      for (const [key, label] of [["reading", "阅读状态"], ["year", "年份"], ["importance", "重要度"], ["tag", "标签"], ["status", mode === "topic" ? "调研状态" : "研究阶段"]]) {
        if (papers ? key === "status" : !["tag", "status"].includes(key)) continue;
        const row = panel.createEl("label");
        row.createSpan({ text: label });
        if (key === "tag") {
          const id = "pnx-tags-" + Math.random().toString(36).slice(2);
          this.selects.tag = row.createEl("input", { type: "text", placeholder: "搜索标签", attr: { "aria-label": label, list: id } });
          this.tagOptions = row.createEl("datalist", { attr: { id } });
        } else this.selects[key] = row.createEl("select", { attr: { "aria-label": label } });
      }
      filters.addEventListener("toggle", () => {
        if (filters.open) for (const [key, select] of Object.entries(this.selects)) if (!papers || key !== "sort") select.value = this.filters[key];
      });
      const sortHost = papers ? this.controls : panel.createEl("label");
      if (!papers) sortHost.createSpan({ text: "排序" });
      const sort = this.selects.sort = sortHost.createEl("select", { attr: { "aria-label": "排序" } });
      if (papers) sort.addEventListener("change", () => { this.filters.sort = sort.value; this.applyFilters(); });
      const buttons = panel.createDiv({ cls: "pnx-form-actions" });
      buttons.createEl("button", { text: "重置" }).addEventListener("click", () => {
        for (const [key, select] of Object.entries(this.selects)) {
          if (key !== "sort") select.value = "";
          else if (!papers) select.value = "recent";
        }
      });
      buttons.createEl("button", { text: "应用", cls: "mod-cta" }).addEventListener("click", () => {
        for (const [key, select] of Object.entries(this.selects)) if (!papers || key !== "sort") this.filters[key] = select.value.trim();
        filters.open = false;
        this.applyFilters();
      });
      this.selectionToggle = null;
      if (papers) {
        this.selectionToggle = this.controls.createEl("button", { cls: "pnx-library-selection-toggle", attr: { type: "button", "aria-pressed": "false", title: "选择论文", "aria-label": "选择论文" } });
        setIcon(this.selectionToggle.createSpan({ attr: { "aria-hidden": "true" } }), "list-checks");
        this.selectionToggle.createSpan({ text: "选择" });
        this.selectionToggle.addEventListener("click", () => this.setSelectionMode(!this.selectionMode));
      }
      this.pageSize = pageSize || (mode === "queue" ? 6 : 60);
      const version = this.version + 1;
      await this.refresh();
      if (version === this.version) this.list.scrollTop = scroll;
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
        this.filterControl.toggle(papers || this.research.allDocs.length > 0);
        const paths = new Set(this.entries.map((r) => r.path));
        for (const path of this.selectedPapers) if (!paths.has(path)) this.selectedPapers.delete(path);
        const options = {
          reading: [["", "全部状态"], ["active", "未读与在读"], ...this.plugin.readingOptions().map((s) => [s.value, s.label])],
          year: [["", "全部年份"], ...years.map(y => [String(y), String(y)])],
          importance: [["", "全部重要度"], ["none", "未评分"], ...[1, 2, 3, 4, 5].map((n) => [String(n), String(n)])],
          tag: [["", "全部标签"], ...tags.map(t => [t, t])],
          status: papers ? [] : [["", "全部状态"], ...researchStatusFilters(this.research)],
          sort: papers ? [["year", "年份从新到旧"], ["importance", "重要度从高到低"], ["title", "按标题排序"]]
            : [["recent", this.mode === "idea" ? "最近进展" : "最近更新"], ["title", "按标题排序"], ["relevance", "匹配度"]],
        };
        if (this.mode === "queue") {
          options.reading = [["", "未读与在读"], [READING_UNREAD, READING_UNREAD], ["在读", "在读"]];
        }
        for (const [key, select] of Object.entries(this.selects)) {
          const choices = key === "tag" ? this.tagOptions : select;
          choices.empty();
          const values = options[key];
          if (key === "status" && this.filters.status && !values.some(([value]) => value === this.filters.status)) {
            values.push([this.filters.status, this.filters.status === "__unset" ? "未设置" : this.filters.status]);
          }
          for (const [value, label] of values) choices.createEl("option", { text: label, attr: { value } });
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
      this.pageSize = this.mode === "queue" ? 6 : 60;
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
        button.addEventListener("click", () => this.run(() => this.showMode(mode, mode === "queue" ? undefined : { scope })));
        return button;
      };
      if (this.isResearchMode() && this.research) {
        renderResearchTree(this.tree, this.research, {
          currentScope: current,
          overviewActive: Boolean(this.filters.researchOverview && !current),
          onOpenOverview: () => this.openResearchOverview(),
          domainFold: this.domainFold,
          archiveExpanded: this.archiveTreeExpanded,
          onSelect: path => this.run(() => this.openResearchDocument(path)),
          onToggleFold: path => this.toggleResearchFold(path),
          onToggleArchive: () => {
            const opening = !this.archiveTreeExpanded.delete(this.mode);
            if (opening) this.archiveTreeExpanded.add(this.mode);
            return opening;
          },
          onOpenIndex: path => this.openFile(path),
          bindTopicDrop: (button, row, path) => this.bindPaperTarget(button, row, { path, topic: true }),
          mkBtn, setIcon, animateContent,
        });
        return;
      }
      const { domains, other, unfiled } = this.catalog;
      select(this.tree, "全部论文", this.entries.length, "", "papers", "library");
      select(this.tree, "阅读队列", this.entries.filter(entry => [READING_UNREAD, "在读"].includes(entry.fm.reading || READING_UNREAD)).length, "", "queue", "list-todo");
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
        const overview = !selected && this.filters.researchOverview;
        const allLabel = this.mode === "topic" ? "全部专题" : "全部想法";
        this.toolbar.toggle(!selected);
        this.scopeHeader.toggle(!selected);
        this.researchDirectoryName.setText("研究目录");
        this.researchDirectory.setAttribute("title", "研究目录");
        this.scopeHeading.setText(overview ? allLabel : this.getDisplayText());
        const filtering = Boolean(this.filters.q.trim() || this.filters.tag || this.filters.status);
        this.add.toggle(!selected);
        this.researchCreate.toggle(!selected);
        this.controls.toggle(!selected);
        this.chips.toggle(!selected);
        this.result.toggle(!selected);
        const todoInput = this.list.querySelector(".pnx-rw-todo-form input");
        const resumeTodo = todoInput && todoInput === this.list.ownerDocument.activeElement &&
          this.list.querySelector(".pnx-rw-doc")?.getAttribute("data-research-path") === selected?.path;
        const focusTodo = path => {
          if (this.mode === "idea" && this.filters.scope === path)
            this.list.querySelector(".pnx-rw-todo-form input")?.focus({ preventScroll: true });
        };
        this.list.empty();
        this.list.toggleClass("is-doc", Boolean(selected));
        if (selected) {
          this.visibleEntries = [selected];
          const focusQuestion = this.focusResearchQuestion;
          this.focusResearchQuestion = false;
          await renderResearchDocument(this.list, selected, this.research, {
            app: this.app, plugin: this.plugin, Component, Scope, MarkdownRenderer, hasReadableSection, setIcon,
            onNavigate: path => this.run(() => this.openResearchDocument(path)),
            progressDrafts: this.progressDrafts,
            todoDrafts: this.todoDrafts,
            focusTodo,
            disclosures: this.researchDisclosures,
            domainFold: this.documentFold,
            onToggleFold: path => this.toggleResearchFold(path, this.documentFold),
            mkBtn, animateContent,
            onStatus: (...args) => this.changeResearchStatus(...args),
            onNext: (...args) => this.changeResearchNext(...args),
            questionDrafts: this.questionDrafts,
            onQuestion: (entry, value) => this.writeResearchSection(entry,
              text => replaceResearchSection(text, "question", "", value),
              () => this.questionDrafts.delete(entry.path)),
            focusQuestion,
            backLabel: this.backLabel || this.getDisplayText(),
            onOpenOverview: () => this.goBack(),
            onCreateChild: (host, parentPath) => this.startResearchCreate(host, parentPath),
            onOpenFile: (...args) => this.openResearchFile(...args),
            onOpenMenu: (event, entry, anchor) => this.openResearchMenu(event, entry, anchor),
            onRefresh: file => {
              libraryService(this.plugin).invalidateRecord(file);
              return this.plugin.refreshBrowseViews().catch(console.warn);
            },
            setRenderer: comp => this.setDocRenderer(comp),
          });
          if (resumeTodo) focusTodo(selected.path);
        } else {
          this.setDocRenderer(null);
          this.renderChips();
          this.visibleEntries = renderResearchOverview(this.list, this.research, {
            query: this.filters.q,
            tag: this.filters.tag,
            status: this.filters.status,
            sort: this.filters.sort,
            archiveOpen: this.archiveOpen,
            onToggleArchive: open => { this.archiveOpen = open; },
            onClear: () => this.clearResearchFilters(),
            onOpenFile: (...args) => this.openResearchFile(...args),
            onOpenDoc: (path, options) => this.run(() => this.openResearchDocument(path, options)),
            onStatus: (...args) => this.changeResearchStatus(...args),
            bindTopicDrop: (card, row, path) => this.bindPaperTarget(card, row, { path, topic: true }),
            onOpenMenu: (event, entry, anchor) => this.openResearchMenu(event, entry, anchor),
            setIcon,
          });
          const activeCount = this.visibleEntries.filter(entry => !entry.isArchived).length;
          const archivedMatches = this.filters.q.trim() ? this.visibleEntries.length - activeCount : 0;
          const countLabel = filtering ? "条结果" : this.mode === "topic" ? "个专题" : "个项目";
          this.result.setText(`${activeCount} ${countLabel}` + (archivedMatches ? ` · ${archivedMatches} 条已归档` : ""));
        }
        this.plugin.trackAiLeaf(this.leaf, false);
        return;
      }
      this.list.toggleClass("is-doc", false);
      this.toolbar.show();
      this.scopeHeader.show();
      this.researchCreate.hide();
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
        return (this.mode !== "queue" || [READING_UNREAD, "在读"].includes(reading)) &&
          (!q || matches.has(r.path)) &&
          (!f.reading || (f.reading === "active" ? [READING_UNREAD, "在读"].includes(reading) : reading === f.reading)) &&
          (!f.year || String(r.fm.year) === f.year) && (!f.direction || [r.direction, this.state.index.nodes.get(r.node?.parent)?.title].includes(f.direction)) &&
          (!f.importance || (f.importance === "none" ? r.fm.importance == null : String(r.fm.importance) === f.importance)) &&
          (!f.tag || (r.fm.tags || []).some(tag => tag.toLowerCase() === f.tag.toLowerCase()));
      }).sort((a, b) => (this.mode === "queue" ? Number(b.fm.reading === "在读") - Number(a.fm.reading === "在读") : 0) ||
        (q ? (matches.get(b.path)?.score || 0) - (matches.get(a.path)?.score || 0) : 0) || (f.sort === "title" ? a.title.localeCompare(b.title) :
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
      const queue = this.mode === "queue";
      const limit = queue ? entries.length - unread + this.pageSize : this.pageSize;
      for (const entry of entries.slice(0, limit)) {
        const evidence = q ? formatSearchEvidence(matches.get(entry.path).matches) : null;
        this.renderPaperRow(entry, evidence);
      }
      if (entries.length > limit) {
        const more = `再显示 ${Math.min(60, entries.length - limit)} 篇` + (queue ? ` · 剩余 ${entries.length - limit} 篇未读` : "");
        this.list.createEl("button", { cls: "pnx-library-next-page", text: more })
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
        const category = info.createEl("button", { cls: "pnx-library-paper-direction", text: direction.label,
          attr: { type: "button", title: "修改研究方向 · " + (direction.fullLabel || direction.label) } });
        category.addEventListener("click", () => this.run(() => this.plugin.openMovePaper(entry.path)));
        if (direction.color) category.style.setProperty("--pnx-direction-color", direction.color);
      }
      const status = entry.fm.reading || READING_UNREAD;
      const [icon, tone] = readingStyles[status] || readingStyles["未读"];
      const badge = info.createEl("button", { cls: `pnx-pill-status pnx-library-reading ${tone}`,
        attr: { type: "button", "aria-label": "修改阅读状态 · " + status } });
      badge.addEventListener("click", event => this.plugin.showMenu(event, this.plugin.readingOptions().map(({ label, value }) =>
        [label, value === status ? "check" : "circle", () => this.plugin.setNoteField(this.app.vault.getAbstractFileByPath(entry.path), "reading", value)]), badge));
      setIcon(badge.createSpan({ attr: { "aria-hidden": "true" } }), icon);
      badge.createSpan({ text: status });
      if (evidence?.label) row.createDiv({ cls: "pnx-library-info pnx-library-evidence", text: "命中" + evidence.label });
      const summary = evidence?.excerpt || entry.fm.summary;
      if (summary) row.createEl("p", { cls: "pnx-library-summary", text: evidence?.excerpt || extractExcerpt(summary) });

      const tags = entry.fm.tags || [];
      if (tags.length) this.renderPaperTags(row, tags);
      const toolbar = row.createDiv({ cls: "pnx-library-row-tools" });
      const quick = toolbar.createDiv({ cls: "pnx-library-row-quick" });
      const pdf = entry.fm.pdf && this.app.vault.getAbstractFileByPath(join(dirname(entry.path), entry.fm.pdf));
      if (pdf?.extension === "pdf") mkBtn(quick, "file-type", "打开 PDF", () => this.run(() => this.plugin.openPdfPage(pdf.path)));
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
      clearTimeout(this.researchNavTimer);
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
      this.pages.clear();
      this.backStack.length = 0;
      this.contentEl.empty();
    }
  };
}

module.exports = { createLibraryView };
