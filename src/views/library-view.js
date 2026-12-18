"use strict";

const { directionCatalog, directionPicker } = require("../components/directions.js");
const { entityLabel } = require("../components/entity-labels.js");
const { prepareSearchEntry, searchEntries, formatSearchEvidence } = require("../paper-search.js");
const { buildResearchData, renderResearchTree, renderResearchOverview, renderResearchDocument } = require("./research-workspace.js");

function createLibraryView({ ItemView, Notice, Modal, debounce, setIcon, LIBRARY_VIEW_TYPE, PINAKES_ICON_ID, READING_UNREAD, DEFAULT_SCHEMA, LibraryActions, libraryService, parseFrontmatter, kindOfPath, mkBtn, styleModal, viewDirectionCatalog, animateContent, Component, MarkdownRenderer, splitFrontmatter, patchScalarField, hasReadableSection, IDEA_STAGES }) {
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
      const top = root.createDiv({ cls: "pnx-top" });
      mkBtn(top, PINAKES_ICON_ID, "返回首页", () => this.plugin.activateHome());
      this.heading = top.createEl("h2");
      this.add = top.createEl("button", { cls: "mod-cta" });
      this.add.addEventListener("click", () => this.run(async () => {
        if (["papers", "queue"].includes(this.mode)) {
          const actions = new LibraryActions(this.app, this.plugin);
          await actions.openAddPaper({ directionPath: this.catalog?.byPath.has(this.filters.scope) ? this.filters.scope : undefined, domainPath: this.catalog?.byDomain.has(this.filters.scope) ? this.filters.scope : undefined });
        } else this.plugin.openResearchNoteForm(this.mode, this.filters.scope || "");
      }));
      this.tabs = root.createDiv({ cls: "pnx-library-tabs" });
      for (const [mode, label] of [["papers", "论文库"], ["topic", "专题研究"], ["idea", "研究想法"]]) {
        const tab = this.tabs.createEl("button"); tab.setText(label); tab.setAttribute("data-mode", mode);
        tab.addEventListener("click", () => this.showMode(mode));
      }
      const layout = root.createDiv({ cls: "pnx-library-layout" });
      this.navigation = layout.createEl("aside", { cls: "pnx-library-nav" });
      this.navigationToggle = this.navigation.createEl("button", { cls: "pnx-library-nav-toggle", text: "浏览研究方向", attr: { "aria-expanded": "false" } });
      this.navigationToggle.addEventListener("click", () => {
        this.navOpen = !this.navOpen;
        this.navigation.toggleClass("is-expanded", this.navOpen);
        this.navigationToggle.setAttribute("aria-expanded", String(this.navOpen));
        if (this.navOpen) animateContent(this.tree, { distance: 4, duration: 180 });
      });
      this.tree = this.navigation.createEl("nav", { attr: { "aria-label": "浏览论文库" } });
      this.domainFold = new Set();
      this.archiveTreeExpanded = new Set();
      const pane = this.pane = layout.createDiv({ cls: "pnx-library-pane" });
      this.scopeHeader = pane.createDiv({ cls: "pnx-library-scope" });
      this.scopeHeading = this.scopeHeader.createEl("h3");
      this.scopeEdit = this.scopeHeader.createEl("button", { cls: "pnx-library-scope-edit", attr: { type: "button" } });
      setIcon(this.scopeEdit.createSpan({ attr: { "aria-hidden": "true" } }), "pencil");
      this.scopeEdit.createSpan({ text: "编辑" });
      this.scopeEdit.addEventListener("click", () => {
        const { scope } = this.filters;
        if (this.catalog.byDomain.has(scope)) this.plugin.openClassificationEdit(scope, "domain");
        else if (this.catalog.byPath.has(scope) && scope !== this.catalog.unfiled?.path) this.plugin.openClassificationEdit(scope, "direction");
      });
      this.controls = pane.createDiv({ cls: "pnx-library-filters" });
      this.chips = pane.createDiv({ cls: "pnx-filter-chips" });
      this.result = pane.createDiv({ cls: "pnx-library-result", attr: { role: "status", "aria-live": "polite" } });
      this.batchBar = pane.createDiv({ cls: "pnx-library-batch" });
      this.selectionLabel = this.batchBar.createSpan();
      const selectVisible = this.selectResults = this.batchBar.createEl("button");
      selectVisible.addEventListener("click", () => { for (const entry of this.visibleEntries || []) if (entry.kind === "paper") this.selectedPapers.add(entry.path); this.renderResults(); });
      const clear = this.batchBar.createEl("button"); clear.setText("取消选择"); clear.addEventListener("click", () => { this.selectedPapers.clear(); this.renderResults(); });
      this.keepVisible = this.batchBar.createEl("button"); this.keepVisible.setText("只保留当前结果");
      this.keepVisible.addEventListener("click", () => {
        const visible = new Set((this.visibleEntries || []).map(entry => entry.path));
        for (const path of this.selectedPapers) if (!visible.has(path)) this.selectedPapers.delete(path);
        this.renderResults();
      });
      this.archive = this.batchBar.createEl("button"); this.archive.setText("归档所选论文");
      this.archive.addEventListener("click", () => this.openArchive());
      this.list = pane.createDiv({ cls: "pnx-library-list" });
      const dirty = debounce(() => this.refresh(), 250, true);
      for (const event of ["create", "modify", "delete", "rename"]) this.registerEvent(this.app.vault.on(event, dirty));
      await this.showMode(this.mode, this.initialFilters || {});
    }
    async run(action) {
      try { await action(); }
      catch (error) { if (!this.closed) this.result.setText(error.message); new Notice(error.message); }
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
      this.mode = mode; this.selectedPapers.clear(); this.filters = { reading: mode === "queue" ? "active" : "", q: "", year: "", direction: "", importance: "", tag: "", sort: "year", ...initialFilters };
      const papers = mode === "papers" || mode === "queue";
      const isResearch = !papers;
      this.heading.setText(papers ? "论文库" : this.getDisplayText());
      this.navigation.toggle(true);
      this.navigation.toggleClass("is-research", isResearch);
      if (this.pane) this.pane.toggleClass("is-research", isResearch);
      this.scopeHeader.toggle(papers);
      this.navigationToggle.setText(papers ? "浏览研究方向" : mode === "topic" ? "浏览专题目录" : "浏览想法目录");
      this.tree.setAttribute("aria-label", papers ? "浏览论文库" : mode === "topic" ? "浏览专题目录" : "浏览想法目录");
      this.add.setText(mode === "topic" ? "新建专题" : mode === "idea" ? "记录想法" : "添加论文");
      for (const tab of this.tabs.querySelectorAll("button")) {
        const current = tab.getAttribute("data-mode") === (mode === "queue" ? "papers" : mode);
        tab.toggleClass("is-on", current); tab.setAttribute("aria-pressed", String(current));
      }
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
      this.pageSize = 60;
      await this.refresh();
    }
    async refresh() {
      const version = ++this.version;
      return this.run(async () => {
        const state = await libraryService(this.plugin).snapshot();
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
          this.entries = state.records.map((r) => {
            const fm = parseFrontmatter(r.content);
            const node = state.index.nodes.get(r.path);
            const kind = fm.kind || kindOfPath(state.schema, r.path);
            const title = fm.title || r.basename;
            const parent = state.index.nodes.get(node?.parent);
            const direction = this.catalog.byPaper.get(r.path)?.fullLabel || entityLabel(parent);
            return prepareSearchEntry({ ...r, fm, node, kind, title, direction });
          }).filter((r) => r.kind === "paper");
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
        this.renderNavigation();
        await this.renderResults();
        const scope = `${this.mode}:${this.filters.scope || ""}`;
        if (this.presentedScope !== scope) {
          this.presentedScope = scope;
          animateContent(this.list);
        }
      });
    }
    applyFilters() {
      this.pageSize = 60;
      this.list.scrollTop = 0;
      return this.renderResults();
    }

    renderNavigation() {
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
          onCreate: parentPath => this.plugin.openResearchNoteForm(this.mode, parentPath),
          mkBtn, setIcon, animateContent,
        });
        return;
      }
      const { domains, other, unfiled } = this.catalog;
      select(this.tree, "全部论文", this.entries.length, "", "papers", "library");
      select(this.tree, "阅读队列", this.entries.filter(entry => [undefined, "", READING_UNREAD, "在读"].includes(entry.fm.reading)).length, "", "queue", "list-todo");
      if (unfiled) select(this.tree, "待归档", unfiled.count, unfiled.path, "papers", "inbox");
      const title = this.tree.createDiv({ cls: "pnx-library-tree-heading" });
      title.createSpan({ text: "研究方向" });
      mkBtn(title, "plus", "新建研究方向", () => this.plugin.openPaperClassification());
      const renderDir = (parent, dir) => {
        const row = parent.createDiv({ cls: "pnx-library-direction" });
        const button = select(row, dir.label, dir.count, dir.path);
        if (dir.color) button.style.setProperty("--pnx-direction-color", dir.color);
        mkBtn(row, "plus", "添加到" + dir.label, () => this.run(() => new LibraryActions(this.app, this.plugin).openAddPaper({ directionPath: dir.path })));
        button.addEventListener("contextmenu", event => {
          event.preventDefault(); this.plugin.openDirectionMenu(event, dir);
        });
        button.addEventListener("dragover", event => {
          if (!this.draggedPaper) return;
          event.preventDefault(); row.addClass("is-drop-target");
        });
        button.addEventListener("dragleave", () => row.removeClass("is-drop-target"));
        button.addEventListener("drop", event => {
          if (!this.draggedPaper) return;
          event.preventDefault(); row.removeClass("is-drop-target");
          const path = this.draggedPaper;
          this.draggedPaper = null;
          this.run(() => this.plugin.openMovePaper(path, dir.path));
        });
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
        button.addEventListener("contextmenu", event => {
          event.preventDefault(); this.plugin.openDomainMenu(event, domain);
        });
        mkBtn(row, "plus", "在" + domain.label + "新建研究方向", () => this.plugin.openPaperClassification(domain.path));
        for (const dir of domain.directions) renderDir(group, dir);
      }
      for (const dir of other) renderDir(this.tree, dir);
      const domain = this.catalog.byDomain.get(current);
      const direction = this.catalog.byPath.get(current);
      this.scopeHeading.setText(this.mode === "queue" ? "阅读队列" : direction?.fullLabel || domain?.label || "全部论文");
      this.scopeEdit.toggle(this.mode === "papers" && Boolean(domain || (direction && direction !== unfiled)));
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
      this.selectionLabel.setText(`已选 ${this.selectedPapers.size} 篇` + (hidden ? `，其中 ${hidden} 篇不在当前结果中` : ""));
      this.batchBar.toggleClass("is-active", this.selectedPapers.size > 0);
      this.selectResults.setText(`选择全部 ${visible.size} 条结果`);
      this.selectResults.disabled = !visible.size;
      this.keepVisible.toggle(hidden > 0);
      this.archive.disabled = !this.selectedPapers.size;
    }

    async renderResults() {
      if (!this.entries) return;
      if (this.isResearchMode() && this.research) {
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
      const ranked = q ? searchEntries(scoped, q) : [];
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
      this.batchBar.toggle(["papers", "queue"].includes(this.mode) && !!(entries.length || this.selectedPapers.size));
      this.updateSelection();
      this.list.empty();
      const unread = entries.filter(entry => entry.kind === "paper" && (!entry.fm.reading || entry.fm.reading === READING_UNREAD)).length;
      const countLabel = this.mode === "topic" ? "个专题" : this.mode === "idea" ? "条想法" : "篇论文";
      this.result.setText(`${entries.length} ${countLabel}` + (unread ? ` · ${unread} 篇未读` : ""));
      if (!entries.length) {
        const empty = this.list.createDiv({ cls: "pnx-library-empty" });
        empty.createEl("p").setText(this.entries.length ? "没有找到匹配的笔记。" :
          this.mode === "topic" ? "暂无专题" : this.mode === "idea" ? "暂无想法" : "暂无论文");
        return;
      }
      const research = this.mode === "idea" || this.mode === "topic";
      const archived = research ? entries.filter(e => e.fm.archived) : [];
      const active = archived.length ? entries.filter(e => !e.fm.archived) : entries;
      const renderRow = (parent, entry) => {
        const row = parent.createEl("article", { cls: "pnx-library-row" });
        if (entry.kind === "paper") {
          row.setAttribute("draggable", "true");
          row.addEventListener("dragstart", event => {
            this.draggedPaper = entry.path;
            if (event.dataTransfer) {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", entry.path);
            }
          });
          row.addEventListener("dragend", () => { this.draggedPaper = null; });
          const choose = row.createEl("input", { type: "checkbox", attr: { "aria-label": `选择 ${entry.title}` } });
          choose.checked = this.selectedPapers.has(entry.path);
          choose.addEventListener("change", () => {
            if (choose.checked) this.selectedPapers.add(entry.path); else this.selectedPapers.delete(entry.path);
            this.updateSelection();
          });
        }
        const title = row.createEl("button", { cls: "pnx-library-title" }); title.setText(entry.title);
        title.addEventListener("click", () => entry.kind === "paper" ? this.openCard(entry.path) : this.plugin.openResearchAction(entry, "card"));
        const infoEl = row.createDiv({ cls: "pnx-library-info" });
        const metaParts = [entry.fm.year, entry.direction].filter(Boolean);
        if (metaParts.length) infoEl.createSpan({ cls: "pnx-library-meta-text" }).setText(metaParts.join(" · "));
        const badgeText = entry.kind === "idea" ? entry.fm.stage || "待做" : entry.kind === "paper" ? entry.fm.reading || READING_UNREAD : entry.fm.research_status || "待调研";
        if (badgeText) {
          const tone = badgeText === "精读" || badgeText === "已发表" ? "is-strong"
            : badgeText === "已完成" || badgeText === "已读" || badgeText === "已成稿" || badgeText === "已投稿" ? "is-done"
            : badgeText === "调研中" || badgeText === "在读" || badgeText === "在做" ? "is-active" : "is-muted";
          infoEl.createSpan({ cls: `pnx-pill-status ${tone}` }).setText(badgeText);
        }
        if (entry.kind === "paper" && entry.fm.venue) infoEl.createSpan({ cls: "pnx-venue" }).setText(entry.fm.venue);
        for (const tag of (entry.fm.tags || []).slice(0, 6)) {
          infoEl.createSpan({ cls: "pnx-pill-tag" }).setText(tag);
        }
        if (q) {
          const evidence = formatSearchEvidence(matches.get(entry.path).matches);
          if (evidence.label) row.createDiv({ cls: "pnx-library-info pnx-library-evidence" }).setText("命中" + evidence.label);
          if (evidence.excerpt || entry.fm.summary) row.createEl("p").setText(evidence.excerpt || entry.fm.summary);
        } else if (entry.fm.summary) row.createEl("p").setText(entry.fm.summary);
        const actionsLabel = entry.kind === "paper" ? "论文操作" : entry.kind === "topic" ? "专题操作" : "想法操作";
        const more = row.createEl("button", { cls: "pnx-library-row-more", attr: { "aria-label": actionsLabel, title: actionsLabel } });
        setIcon(more, "ellipsis");
        const openMenu = (event, anchor) => {
          if (entry.kind === "paper") return this.plugin.openPaperMenu(event, entry.path, anchor);
          this.plugin.showMenu(event, [
            ["编辑", "pencil", () => this.plugin.openResearchAction(entry, "edit")],
            ["打开原文", "file-text", () => this.openFile(entry.path)],
            [entry.kind === "topic" ? "新建子专题" : "新建子想法", "plus", () => this.plugin.openResearchNoteForm(entry.kind, entry.path)],
            [entry.fm.archived ? "取消归档" : "归档", entry.fm.archived ? "archive-restore" : "archive",
              () => this.run(() => this.plugin.openResearchAction(entry, "archive"))],
            ["删除", "trash-2", () => this.plugin.openResearchAction(entry, "delete")],
          ], anchor);
        };
        more.addEventListener("click", event => openMenu(event, more));
        row.addEventListener("contextmenu", event => {
          event.preventDefault();
          openMenu(event);
        });
      };
      for (const entry of active.slice(0, this.pageSize)) renderRow(this.list, entry);
      if (active.length > this.pageSize) {
        this.list.createEl("button", { cls: "pnx-library-next-page", text: `再显示 ${Math.min(60, active.length - this.pageSize)} 篇` })
          .addEventListener("click", () => {
            const top = this.list.scrollTop;
            this.pageSize += 60; this.renderResults(); this.list.scrollTop = top;
          });
      }
      if (archived.length) {
        const group = this.list.createEl("details", { cls: "pnx-research-archive" });
        group.createEl("summary", { text: `已归档 · ${archived.length}` });
        group.open = !!this.archiveOpen;
        group.addEventListener("toggle", () => { this.archiveOpen = group.open; });
        for (const entry of archived) renderRow(group, entry);
      }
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
        const catalog = directionCatalog(libraryService(this.plugin), state);
        const modal = new Modal(this.app); styleModal(modal); modal.setTitle("归档所选论文");
        modal.contentEl.createEl("p").setText(`将 ${paths.length} 篇论文及附件移动到同一个研究方向。`);
        const list = modal.contentEl.createDiv({ cls: "pnx-resource-list" });
        for (const path of paths) list.createEl("p").setText(state.index.nodes.get(path)?.title || path);
        const dirRow = modal.contentEl.createDiv({ cls: "pnx-form-row" });
        dirRow.createSpan({ cls: "pnx-form-key" }).setText("方向");
        const select = directionPicker(dirRow, catalog, {
          label: "目标研究方向", recents: this.plugin.settings.recentDirections,
          onChange: value => { apply.disabled = !value; },
        });
        const status = modal.contentEl.createDiv({ cls: "pnx-form-error", attr: { role: "status", "aria-live": "polite" } });
        const formActions = modal.contentEl.createDiv({ cls: "pnx-form-actions" });
        const close = formActions.createEl("button"); close.setText("取消"); close.addEventListener("click", () => modal.close());
        const apply = formActions.createEl("button", { cls: "mod-cta" }); apply.setText("确认归档"); apply.disabled = true;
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
    onClose() { this.closed = true; ++this.version; this.setDocRenderer(null); this.contentEl.empty(); }
  };
}

module.exports = { createLibraryView };
