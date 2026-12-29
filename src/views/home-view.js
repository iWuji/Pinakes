"use strict";

const { activityCalendar, localDay, shiftDay } = require("../activity-log.js");
const { searchExcerpt, paperOverviewExcerpt } = require("../paper-search.js");
const { bindPdfDrop } = require("../components/direct-actions.js");
const { directionPicker } = require("../components/directions.js");
const { transitionDiscovery } = require("../components/discovery-motion.js");
const { paperDisplayTitle, paperPublication } = require("../components/entity-labels.js");

function createHomeView({ ItemView, Notice, setIcon, HOME_VIEW_TYPE, PINAKES_ICON_ID, READING_UNREAD, homeArtwork, LibraryActions, libraryService, paperSearch, activityLog, animateContent, viewDirectionCatalog, discoveryInput, readOverview }) {
  const previewByRecord = new WeakMap();
  return class HomeView extends ItemView {
    constructor(leaf, plugin) {
      super(leaf);
      this.plugin = plugin;
      this.refreshVersion = 0;
      this.featuredPath = null;
      this.expandedDomains = new Set();
      this.closed = false;
    }
    getViewType() { return HOME_VIEW_TYPE; }
    getDisplayText() { return "Pinakes 首页"; }
    getIcon() { return PINAKES_ICON_ID; }

    async onOpen() {
      this.closed = false;
      this.contentEl.empty();
      this.contentEl.addClass("pnx");
      this.contentEl.addClass("pnx-home");
      this.page = this.contentEl.createDiv({ cls: "pnx-home-page" });
      this.page.addEventListener("focusin", event => {
        const title = event.target.matches?.(".pnx-home-title-tip") && event.target.querySelector("b");
        if (title) event.target.toggleClass("is-truncated", title.scrollWidth > title.clientWidth);
      });
      const header = this.page.createEl("header", { cls: "pnx-home-header" });
      const brand = header.createDiv({ cls: "pnx-home-brand" });
      setIcon(brand.createSpan({ cls: "pnx-logo-mark pnx-logo-mark-lg", attr: { "aria-hidden": "true" } }), PINAKES_ICON_ID);
      brand.createEl("h1", { text: "Pinakes" });
      const actions = header.createDiv({ cls: "pnx-home-library-actions" });
      const ai = this.askButton = actions.createEl("button", { cls: "pnx-home-ai", text: "问 AI", attr: { type: "button", title: "打开 AI 对话" } });
      ai.addEventListener("click", () => this.perform(() => this.plugin.revealAiChat()));
      const create = actions.createDiv({ cls: "pnx-home-create", attr: { role: "group", "aria-label": "新建" } });
      const addPaper = options => this.perform(() => new LibraryActions(this.app, this.plugin).openAddPaper(options));
      bindPdfDrop(this.contentEl, files => addPaper({ files }), { onError: error => new Notice(error.message) });
      const add = create.createEl("button", { cls: "mod-cta pnx-home-add",
        attr: { type: "button", "aria-label": "新建论文" } });
      setIcon(add.createSpan({ attr: { "aria-hidden": "true" } }), "plus");
      add.createSpan({ text: "添加论文" });
      add.addEventListener("click", () => addPaper());
      const more = create.createEl("button", { attr: { type: "button", title: "新建", "aria-label": "新建" } });
      setIcon(more, "chevron-down");
      more.addEventListener("click", event => this.plugin.showMenu(event, [
        ["新建研究方向", "folder-plus", () => this.plugin.openPaperClassification()],
        ["新建专题", "book-open", () => this.plugin.openResearchNoteForm("topic")],
        ["新建想法", "lightbulb", () => this.plugin.openResearchNoteForm("idea")],
      ], more));
      const management = actions.createEl("button", { cls: "pnx-home-manage", attr: { "aria-label": "管理论文库", title: "管理论文库" } });
      setIcon(management, "ellipsis");
      management.addEventListener("click", event => this.plugin.openManagementMenu(event, management, () => this.refreshHome()));
      this.stats = this.page.createDiv({ cls: "pnx-home-stats" });
      const search = this.searchForm = this.page.createEl("form", { cls: "pnx-home-search" });
      this.searchWrap = search.createDiv({ cls: "pnx-home-search-field" });
      setIcon(this.searchWrap.createSpan({ cls: "pnx-search-icon", attr: { "aria-hidden": "true" } }), "search");
      const searchId = "pnx-search-" + Math.random().toString(36).slice(2);
      this.search = this.searchWrap.createEl("input", { type: "search", placeholder: "搜索论文、作者、标签或研究方向", attr: {
        "aria-label": "搜索论文库", role: "combobox", "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": searchId, autocomplete: "off",
      } });
      const clear = this.searchWrap.createEl("button", { cls: "pnx-home-search-clear", attr: { type: "button", "aria-label": "清空搜索", title: "清空搜索" } });
      setIcon(clear, "x");
      const find = this.searchWrap.createEl("button", { cls: "pnx-home-submit", attr: { type: "submit", "aria-label": "搜索", title: "搜索" } });
      setIcon(find, "corner-down-left");
      const syncSearchControls = () => {
        const hasQuery = Boolean(this.search.value.trim());
        clear.toggle(hasQuery);
        find.toggle(hasQuery);
      };
      syncSearchControls();
      clear.addEventListener("click", () => {
        this.search.value = "";
        this.closeSuggestions();
        syncSearchControls();
        this.search.focus();
      });
      this.suggestions = this.searchWrap.createDiv({ cls: "pnx-search-suggestions", attr: { id: searchId, role: "listbox", "aria-label": "推荐论文" } });
      this.suggestions.hide();
      this.searchAnnouncement = this.searchWrap.createDiv({ cls: "pnx-search-announcement", attr: { role: "status", "aria-live": "polite" } });
      this.searchResults = []; this.searchActive = -1; this.searchVersion = 0; this.composing = false;
      this.search.addEventListener("input", () => { syncSearchControls(); if (!this.composing) this.scheduleSuggestions(); });
      this.search.addEventListener("focus", () => { if (this.search.value.trim()) this.scheduleSuggestions(); });
      this.search.addEventListener("compositionstart", () => { this.composing = true; this.closeSuggestions(); });
      this.search.addEventListener("compositionend", () => { this.composing = false; syncSearchControls(); this.scheduleSuggestions(); });
      this.searchWrap.addEventListener("focusout", event => {
        if (!this.searchWrap.contains(event.relatedTarget)) this.closeSuggestions();
      });
      this.contentEl.addEventListener("scroll", () => {
        if (this.search.getAttribute("aria-expanded") === "true") this.fitSuggestions();
      });
      this.search.addEventListener("keydown", (event) => {
        if (event.isComposing || this.composing || event.keyCode === 229) return;
        if (event.key === "Escape") { event.preventDefault(); this.closeSuggestions(); }
        else if (["ArrowDown", "ArrowUp"].includes(event.key) && this.searchResults.length) {
          event.preventDefault();
          this.searchActive = event.key === "ArrowDown" ? (this.searchActive + 1) % this.searchResults.length
            : (this.searchActive < 0 ? this.searchResults.length - 1 : (this.searchActive - 1 + this.searchResults.length) % this.searchResults.length);
          this.updateSearchActive();
        } else if (event.key === "Enter" && this.searchActive >= 0 && this.searchResults[this.searchActive]) {
          event.preventDefault(); this.openSearchResult(this.searchResults[this.searchActive]);
        }
      });
      search.addEventListener("submit", (event) => {
        event.preventDefault(); if (this.composing) return;
        this.closeSuggestions();
        return this.perform(() => this.plugin.activateLibrary("papers", { q: this.search.value.trim() }));
      });
      const grid = this.toolGrid = this.page.createDiv({ cls: "pnx-home-grid" });
      this.continueEl = this.page.createDiv({ cls: "pnx-home-continue" });
      this.featured = this.page.createEl("section", { cls: "pnx-home-featured", attr: {
        tabindex: "0", "aria-label": "刷一刷", "aria-keyshortcuts": "Enter",
      } });
      this.featured.addEventListener("keydown", event => {
        if (event.altKey || event.metaKey || event.ctrlKey || event.isComposing) return;
        if (event.key === "Enter" && event.target === this.featured && this.featuredPath) {
          event.preventDefault();
          this.openDiscovery();
        }
      });
      this.directionEl = this.page.createEl("section", { cls: "pnx-home-directions" });
      this.recentPapersEl = this.page.createEl("section", { cls: "pnx-home-recent-papers" });
      this.featuredBody = null;
      this.presentedHome = false;
      const toolDefs = [
        { id: "papers", icon: "layout-list", title: "论文库", action: () => this.plugin.activateLibrary("papers") },
        { id: "graph", icon: "network", title: "关系图谱", action: () => this.plugin.activateView() },
        { id: "queue", icon: "list-todo", title: "阅读队列", action: () => this.plugin.activateLibrary("queue") },
        { id: "topic", icon: "book-open", title: "专题研究", action: () => this.plugin.activateLibrary("topic") },
        { id: "idea", icon: "lightbulb", title: "研究想法", action: () => this.plugin.activateLibrary("idea") },
      ];
      const byId = new Map(toolDefs.map((item) => [item.id, item]));
      const orderedIds = () => {
        const saved = Array.isArray(this.plugin.settings.homeToolOrder) ? this.plugin.settings.homeToolOrder : [];
        const list = saved.filter((id, idx) => byId.has(id) && saved.indexOf(id) === idx);
        for (const item of toolDefs) if (!list.includes(item.id)) list.push(item.id);
        return list;
      };
      let draggingId = null;
      const clearDragMarks = () => {
        for (const node of grid.querySelectorAll("button")) {
          node.removeClass("is-dragging");
          node.removeClass("is-drop-target");
        }
      };
      const renderToolGrid = () => {
        grid.empty();
        for (const id of orderedIds()) {
          const item = byId.get(id);
          const button = grid.createEl("button", { cls: "pnx-home-tool", attr: { type: "button", draggable: "true", "data-tool-id": item.id, title: `${item.title}（可拖拽调整顺序）` } });
          const head = button.createDiv({ cls: "pnx-home-tool-head" });
          setIcon(head.createSpan({ cls: "pnx-home-tool-icon", attr: { "aria-hidden": "true" } }), item.icon);
          head.createEl("b").setText(item.title);
          button.addEventListener("click", () => this.perform(item.action));
          button.addEventListener("dragstart", (event) => {
            draggingId = item.id;
            button.addClass("is-dragging");
            if (event.dataTransfer) {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", item.id);
            }
          });
          button.addEventListener("dragover", (event) => {
            if (!draggingId || draggingId === item.id) return;
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
            button.addClass("is-drop-target");
          });
          button.addEventListener("dragleave", () => button.removeClass("is-drop-target"));
          button.addEventListener("drop", async (event) => {
            event.preventDefault();
            const sourceId = draggingId || event.dataTransfer?.getData?.("text/plain");
            draggingId = null;
            clearDragMarks();
            if (!sourceId || sourceId === item.id || !byId.has(sourceId)) return;
            const order = orderedIds();
            const from = order.indexOf(sourceId);
            const to = order.indexOf(item.id);
            if (from < 0 || to < 0) return;
            order.splice(from, 1);
            order.splice(to, 0, sourceId);
            this.plugin.settings.homeToolOrder = order;
            renderToolGrid();
            try { await this.plugin.saveData(this.plugin.settings); }
            catch (error) { new Notice("卡片顺序暂未保存：" + error.message); }
          });
          button.addEventListener("dragend", () => {
            draggingId = null;
            clearDragMarks();
          });
        }
      };
      renderToolGrid();
      this.activityEl = this.page.createEl("section", { cls: "pnx-activity", attr: { "aria-label": "研究活跃度" } });
      this.activityVersion = 0;
      this.message = this.page.createDiv({ cls: "pnx-home-message", attr: { role: "status" } });
      this.recovery = this.page.createDiv({ cls: "pnx-home-recovery" });
      this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf && leaf.view === this) {
          this.checkActivityDate();
          if (!this.suppressFocusRefresh) this.refresh();
        }
      }));
      this.registerInterval(globalThis.setInterval(() => this.checkActivityDate(), 30000));
      const doc = this.contentEl.ownerDocument;
      if (typeof this.registerDomEvent === "function") {
        this.registerDomEvent(doc, "visibilitychange", () => {
          if (!doc.hidden) this.checkActivityDate();
        });
        this.registerDomEvent(doc.defaultView, "focus", () => this.checkActivityDate());
      }
      await this.refresh();
      await this.refreshActivity();
    }

    async perform(action) {
      try { await action(); }
      catch (error) { if (!this.closed) this.message.setText(error.message); new Notice("Pinakes:" + error.message); }
    }

    async refreshHome() {
      try { await activityLog(this.plugin).flush(); }
      catch (error) { this.plugin.reportActivityError(error); }
      paperSearch(this.plugin).invalidate();
      await Promise.all([this.refresh(undefined, { reconsider: true }), this.refreshActivity()]);
      if (!this.closed && this.search?.getAttribute("aria-expanded") === "true") await this.refreshSuggestions();
    }

    checkActivityDate(now = new Date()) {
      if (!this.closed && this.activityDay !== localDay(now)) return this.refreshActivity(now);
    }

    async refreshActivity(now = new Date()) {
      const version = ++this.activityVersion;
      if (this.closed || !this.activityEl || this.hasPapers === false) return;
      try {
        const data = await activityLog(this.plugin).snapshot();
        if (this.closed || version !== this.activityVersion) return;
        const calendar = activityCalendar(data, now);
        this.activityDay = calendar.today;
        this.activityEl.empty();
        const details = this.activityEl.createEl("details", { cls: "pnx-activity-expand" });
        const header = details.createEl("summary", { cls: "pnx-activity-header" });
        header.createEl("h2").setText("研究足迹");
        header.createSpan({ cls: "pnx-activity-subline", text: `今天 ${calendar.todayCount} 次` +
          (calendar.streak ? ` · 连续 ${calendar.streak} 天` : "") });
        setIcon(header.createSpan({ cls: "pnx-activity-toggle", attr: { "aria-hidden": "true" } }), "chevron-down");
        const summary = details.createDiv({ cls: "pnx-activity-summary" });
        summary.setText(`近一年 ${calendar.total} 次记录 · ${calendar.activeDays} 天活跃`);
        details.open = this.activityExpanded ?? false;
        details.addEventListener("toggle", () => {
          this.activityExpanded = details.open;
          if (details.open) scroll.scrollLeft = scroll.scrollWidth;
        });
        const scroll = details.createDiv({ cls: "pnx-activity-scroll" });
        const chart = scroll.createDiv({ cls: "pnx-activity-chart", attr: { role: "group", "aria-label": "最近一年每天的活跃记录" } });
        chart.style.setProperty("--pnx-activity-columns", String(calendar.weeks.length));
        const weekdays = chart.createDiv({ cls: "pnx-activity-weekdays", attr: { "aria-hidden": "true" } });
        for (const text of ["一", "", "三", "", "五", "", "日"]) weekdays.createSpan().setText(text);
        const buttons = new Map();
        const textFor = cell => !cell.tracked ? `${cell.day}：尚无统计，从 ${calendar.startedOn} 开始记录。` :
          `${cell.day}：${cell.count} 次记录（添加论文 ${cell.added}，修改状态 ${cell.status}，编辑笔记 ${cell.edited}）`;
        for (const [index, month] of calendar.months.entries()) {
          const next = calendar.months[index + 1];
          if (index === 0 && next && next.column - month.column < 3) continue;
          const label = chart.createSpan({ cls: "pnx-activity-month", attr: { "aria-hidden": "true", title: `${month.year}年${month.month}月` } });
          label.setText(month.month + "月");
          const nearEnd = calendar.weeks.length - month.column < 3;
          label.style.gridColumn = nearEnd ? `${month.column + 2} / -1` : String(month.column + 2);
          if (nearEnd) label.style.justifySelf = "end";
        }
        for (const [index, week] of calendar.weeks.entries()) {
          const column = chart.createDiv({ cls: "pnx-activity-week" });
          column.style.gridColumn = String(index + 2);
          for (const cell of week) {
            if (!cell.inRange) { column.createSpan({ cls: "pnx-activity-day is-outside", attr: { "aria-hidden": "true" } }); continue; }
            const button = column.createEl("button", { cls: "pnx-activity-day", attr: {
              type: "button", "data-level": String(cell.level), "data-date": cell.day,
              "aria-label": textFor(cell), title: textFor(cell), tabindex: cell.day === calendar.today ? "0" : "-1",
            } });
            if (cell.day === calendar.today) { button.addClass("is-today"); button.setAttribute("aria-current", "date"); }
            buttons.set(cell.day, button);
            const select = () => {
              for (const [day, item] of buttons) item.setAttribute("tabindex", day === cell.day ? "0" : "-1");
            };
            button.addEventListener("focus", select); button.addEventListener("click", select);
            button.addEventListener("keydown", event => {
              const delta = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[event.key];
              const next = event.key === "Home" ? calendar.first : event.key === "End" ? calendar.today :
                delta !== undefined ? shiftDay(cell.day, delta) : null;
              if (next) { event.preventDefault(); buttons.get(next)?.focus(); }
            });
          }
        }
        scroll.scrollLeft = scroll.scrollWidth;
      } catch (error) {
        if (!this.closed && version === this.activityVersion) {
          this.activityEl.empty(); this.activityEl.createEl("p").setText("活跃度暂时无法读取：" + error.message);
        }
      }
    }

    scheduleSuggestions() {
      this.closeSuggestions();
      if (!this.search.value.trim()) return;
      this.searchTimer = setTimeout(() => { this.searchTimer = null; this.refreshSuggestions(); }, 100);
    }

    async refreshSuggestions() {
      const query = this.search.value.trim(), version = ++this.searchVersion;
      const current = () => !this.closed && !this.composing && version === this.searchVersion && query === this.search.value.trim();
      if (!query) { this.closeSuggestions(); return; }
      try {
        const engine = paperSearch(this.plugin);
        const local = await engine.suggest(query, 6, false);
        if (!current()) return;
        this.renderSuggestions(local, query);
        const enhanced = await engine.suggest(query, 6, true);
        if (current() && enhanced.source === "omnisearch") this.renderSuggestions(enhanced, query);
      } catch (error) {
        if (current()) {
          this.searchResults = []; this.searchActive = -1; this.suggestions.empty();
          this.suggestions.createDiv({ cls: "pnx-search-empty" }).setText("搜索暂时不可用，可以点击搜索进入论文库重试。");
          this.suggestions.show(); this.search.setAttribute("aria-expanded", "true");
        }
      }
    }

    renderSuggestions(response, query) {
      const selectedPath = this.searchResults[this.searchActive]?.path;
      const normalized = query.normalize("NFKC").toLowerCase();
      const catalog = this.plugin.directionCatalog;
      const directions = [...(catalog?.domains || []), ...(catalog?.directions || [])]
        .filter(dir => dir.searchLabel.normalize("NFKC").toLowerCase().includes(normalized))
        .slice(0, 3).map(dir => ({ path: dir.path, title: dir.fullLabel || dir.label, year: null, tags: [], directionResult: true }));
      this.searchResults = [...directions, ...response.results].slice(0, 8);
      this.searchActive = selectedPath ? this.searchResults.findIndex((entry) => entry.path === selectedPath) : -1;
      this.suggestions.empty();
      const label = this.suggestions.createDiv({ cls: "pnx-search-heading", attr: { role: "presentation" } });
      label.setText(response.source === "omnisearch" ? "搜索结果 · Omnisearch" : "搜索结果");
      if (!this.searchResults.length) this.suggestions.createDiv({ cls: "pnx-search-empty", attr: { role: "presentation" } })
        .setText("没有找到匹配内容，试试标题、方向或方法关键词。");
      for (let index = 0; index < this.searchResults.length; index++) {
        const entry = this.searchResults[index];
        const row = this.suggestions.createEl("button", { cls: "pnx-search-option", attr: {
          type: "button", role: "option", id: this.suggestions.id + "-" + index, "aria-selected": "false", tabindex: "-1",
        } });
        row.createEl("b").setText(entry.kind === "paper" ? paperDisplayTitle(entry.title) : entry.title);
        const infoLine = [entry.directionResult ? "研究方向" : entry.kind === "topic" ? "专题研究" : entry.kind === "idea" ? "研究想法" : "", entry.year, entry.reading, ...entry.tags.slice(0, 3), entry.evidence?.label ? "命中" + entry.evidence.label : ""].filter(Boolean).join(" · ");
        row.createSpan({ cls: "pnx-search-option-meta" }).setText(infoLine);
        if (entry.excerpt) row.createSpan({ cls: "pnx-search-option-excerpt" }).setText(entry.excerpt);
        row.addEventListener("pointerdown", (event) => event.preventDefault());
        row.addEventListener("mouseenter", () => { this.searchActive = index; this.updateSearchActive(); });
        row.addEventListener("click", () => this.openSearchResult(entry));
      }
      this.suggestions.show(); this.search.setAttribute("aria-expanded", "true");
      this.fitSuggestions();
      this.searchAnnouncement.setText(`${this.searchResults.length} 条结果，可用上下键选择，回车打开。`);
      this.updateSearchActive();
    }

    fitSuggestions() {
      const win = this.search.ownerDocument?.defaultView;
      if (!win || !this.search.getBoundingClientRect || !this.contentEl.getBoundingClientRect) return;
      const input = this.search.getBoundingClientRect(), page = this.contentEl.getBoundingClientRect();
      const bottom = Math.min(page.bottom, win.innerHeight || page.bottom);
      const below = bottom - input.bottom - 16;
      const above = input.top - Math.max(0, page.top) - 16;
      const upwards = below < 130 && above > below;
      this.suggestions.style.top = upwards ? "auto" : "calc(100% + 7px)";
      this.suggestions.style.bottom = upwards ? "calc(100% + 7px)" : "auto";
      this.suggestions.style.maxHeight = Math.max(80, Math.min(420, upwards ? above : below)) + "px";
    }

    updateSearchActive() {
      const rows = this.suggestions.querySelectorAll("button");
      rows.forEach((row, index) => { row.toggleClass("is-active", index === this.searchActive); row.setAttribute("aria-selected", String(index === this.searchActive)); });
      const row = rows[this.searchActive];
      if (row) { this.search.setAttribute("aria-activedescendant", row.id); row.scrollIntoView?.({ block: "nearest" }); }
      else this.search.removeAttribute("aria-activedescendant");
    }

    openSearchResult(entry) {
      this.closeSuggestions();
      if (entry.directionResult) return this.perform(() => this.plugin.activateLibrary("papers", { scope: entry.path }));
      if (!this.app.vault.getAbstractFileByPath(entry.path)) { this.message.setText("这篇论文已移动或删除，请重新搜索。"); paperSearch(this.plugin).invalidate(); return; }
      return this.perform(() => this.plugin.openSearchMatch(entry.path, entry.evidence?.destination, {}, entry.kind));
    }

    closeSuggestions() {
      ++this.searchVersion;
      if (this.searchTimer) { clearTimeout(this.searchTimer); this.searchTimer = null; }
      this.searchResults = []; this.searchActive = -1;
      this.suggestions?.hide(); this.search?.setAttribute("aria-expanded", "false");
      this.search?.removeAttribute("aria-activedescendant");
    }

    async libraryAction(action) {
      if (this.libraryBusy) return;
      this.libraryBusy = true;
      try {
        const library = new LibraryActions(this.app, this.plugin);
        await library.reindex();
        return await action(library);
      } finally { this.libraryBusy = false; }
    }

    async openNote(path) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) throw new Error("还没找到这个页面，可以先到关系图谱中看看。" );
      await this.app.workspace.getLeaf("tab").openFile(file);
    }

    renderDirections(catalog, paperCount) {
      this.clearDomainDrag?.();
      this.directionEl.empty();
      const heading = this.directionEl.createDiv({ cls: "pnx-section-heading" });
      heading.createEl("h2", { text: "研究方向" });
      heading.createEl("button", { text: "管理分类" }).addEventListener("click", () => this.perform(async () => {
        const library = await this.plugin.activateLibrary("papers");
        library.focusClassification();
      }));
      const groups = catalog.domains.map(domain => ({ ...domain }));
      if (catalog.other.length) groups.push({ label: groups.length ? "其他方向" : "", directions: catalog.other });
      const rank = new Map((this.plugin.settings.recentDirections || []).map((path, index) => [path, index]));
      const order = direction => rank.get(direction.path) ?? Infinity;
      const tiles = this.directionEl.createDiv({ cls: "pnx-home-direction-grid" });
      const groupRank = group => Math.min(...group.directions.map(order));
      const domainId = group => group.path || ":other";
      const saved = this.plugin.settings.homeDomainOrder;
      const domainRank = new Map((Array.isArray(saved) ? saved : []).map((id, index) => [id, index]));
      groups.sort((a, b) => (domainRank.get(domainId(a)) ?? Infinity) - (domainRank.get(domainId(b)) ?? Infinity) ||
        groupRank(a) - groupRank(b) || (b.count || 0) - (a.count || 0));
      const sortable = groups.length > 1;
      const announcement = sortable && this.directionEl.createDiv({ cls: "pnx-home-order-announcement",
        attr: { role: "status", "aria-live": "polite" } });
      const cards = [];
      let gesture = null, dropTarget = null, suppressedClick = null, scrollFrame;
      const markTarget = card => {
        dropTarget?.tile.removeClass("is-drop-target");
        dropTarget = card;
        dropTarget?.tile.addClass("is-drop-target");
      };
      const endDrag = () => {
        if (scrollFrame) tiles.ownerDocument.defaultView.cancelAnimationFrame(scrollFrame);
        scrollFrame = null;
        gesture?.card.tile.removeClass("is-dragging");
        gesture = null;
        markTarget(null);
      };
      this.clearDomainDrag = endDrag;
      const updateTarget = ({ x, y, card }) => {
        const tile = tiles.ownerDocument.elementFromPoint(x, y)?.closest(".pnx-home-domain");
        const target = cards.find(item => item !== card && item.tile === tile);
        if (dropTarget !== target) markTarget(target);
      };
      const scroll = () => {
        scrollFrame = null;
        if (!gesture?.active) return;
        const { top, bottom, left, right } = this.contentEl.getBoundingClientRect();
        if (gesture.x < left || gesture.x > right) return;
        const delta = gesture.y > bottom - 36 ? 12 : gesture.y < top + 36 ? -12 : 0;
        if (!delta) return;
        const before = this.contentEl.scrollTop;
        this.contentEl.scrollTop += delta;
        updateTarget(gesture);
        if (this.contentEl.scrollTop !== before) scrollFrame = tiles.ownerDocument.defaultView.requestAnimationFrame(scroll);
      };
      tiles.addEventListener("pointermove", event => {
        if (gesture?.pointer !== event.pointerId) return;
        gesture.x = event.clientX;
        gesture.y = event.clientY;
        if (!gesture.active) {
          if (Math.hypot(gesture.x - gesture.startX, gesture.y - gesture.startY) < 6) return;
          gesture.active = true;
          suppressedClick = gesture.card;
          gesture.card.tile.addClass("is-dragging");
        }
        event.preventDefault();
        updateTarget(gesture);
        if (!scrollFrame) scroll();
      });
      tiles.addEventListener("pointerup", event => {
        if (gesture?.pointer !== event.pointerId) return;
        const { card, active } = gesture;
        if (active) updateTarget({ card, x: event.clientX, y: event.clientY });
        const target = dropTarget;
        endDrag();
        if (active && target) return moveCard(card, cards.indexOf(target));
      });
      for (const event of ["pointercancel", "lostpointercapture"]) tiles.addEventListener(event, endDrag);
      const moveCard = async (card, to, focus = false) => {
        const from = cards.indexOf(card);
        if (from === to || from < 0 || to < 0 || to >= cards.length) return;
        tiles.insertBefore(card.tile, tiles.children[to + (from < to ? 1 : 0)] || null);
        cards.splice(from, 1);
        cards.splice(to, 0, card);
        if (focus) card.handle.focus();
        announcement.setText(`${card.label}已移到第 ${to + 1} 位`);
        try { await this.plugin.saveHomeDomainOrder(cards.map(item => item.id)); }
        catch (error) { new Notice("首页分类顺序暂未保存：" + error.message); }
      };
      const previewLimit = 4;
      for (const group of groups) {
        const tile = tiles.createEl("article", { cls: "pnx-home-domain",
          attr: sortable ? { "data-domain-id": domainId(group) } : undefined });
        let handle;
        if (group.path) {
          const title = handle = tile.createEl("button", { cls: "pnx-home-domain-title", attr: { type: "button", title: group.label } });
          if (group.color) tile.style.setProperty("--pnx-domain-color", group.color);
          const mark = title.createSpan({ cls: "pnx-home-domain-icon", attr: { "aria-hidden": "true" } });
          setIcon(mark, "layers");
          title.createSpan({ cls: "pnx-home-domain-name", text: group.label });
          title.createSpan({ cls: "pnx-direction-count", text: String(group.count), attr: { "aria-label": group.count + " 篇论文" } });
          title.addEventListener("click", () => this.plugin.activateLibrary("papers", { scope: group.path }));
        } else if (group.label) handle = tile.createEl("h3", { cls: "pnx-home-other-title", text: group.label });
        if (sortable && handle) {
          const grip = handle.createSpan({ cls: "pnx-home-domain-grip", attr: { "aria-hidden": "true" } });
          setIcon(grip, "grip-vertical");
          if (!group.path) handle.setAttribute("tabindex", "0");
          handle.setAttribute("title", `${group.label}（可拖动排序）`);
          handle.setAttribute("aria-keyshortcuts", "Alt+ArrowUp Alt+ArrowDown");
          const card = { id: domainId(group), label: group.label, tile, handle };
          cards.push(card);
          handle.addEventListener("keydown", event => {
            if (!event.altKey || event.isComposing || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
            event.preventDefault();
            return moveCard(card, cards.indexOf(card) + (event.key === "ArrowUp" ? -1 : 1), true);
          });
          tile.addEventListener("pointerdown", event => {
            if (event.button !== 0 || !event.isPrimary || gesture) return;
            suppressedClick = null;
            if (event.pointerType === "touch" && !grip.contains(event.target)) return;
            if (event.target.closest("button") && !handle.contains(event.target)) return;
            gesture = { card, pointer: event.pointerId, startX: event.clientX, startY: event.clientY };
            event.target.setPointerCapture(event.pointerId);
          });
          tile.addEventListener("click", event => {
            if (suppressedClick !== card || !event.detail) return;
            suppressedClick = null;
            event.preventDefault();
            event.stopImmediatePropagation();
          }, true);
        }
        const directions = [...group.directions].sort((a, b) => order(a) - order(b) || b.count - a.count);
        const addDirection = (parent, dir) => {
          const link = parent.createEl("button", { cls: "pnx-home-direction-link", attr: { title: dir.label } });
          if (dir.customColor) link.style.setProperty("--pnx-direction-color", dir.customColor);
          link.createSpan({ text: dir.label });
          link.createSpan({ cls: "pnx-direction-count", text: String(dir.count) });
          link.addEventListener("click", () => this.plugin.activateLibrary("papers", { scope: dir.path }));
        };
        for (const dir of directions.slice(0, previewLimit)) addDirection(tile, dir);
        const remaining = directions.length - previewLimit;
        if (remaining <= 0) continue;
        const extra = tile.createDiv({ cls: "pnx-home-extra" });
        const list = extra.createDiv();
        for (const dir of directions.slice(previewLimit)) addDirection(list, dir);
        const toggle = tile.createEl("button", { cls: "pnx-home-expand", attr: { type: "button" } });
        const caption = toggle.createSpan();
        setIcon(toggle.createSpan({ attr: { "aria-hidden": "true" } }), "chevron-down");
        const update = () => {
          const expanded = this.expandedDomains.has(group.path);
          extra.inert = !expanded;
          extra.toggleClass("is-expanded", expanded);
          toggle.setAttribute("aria-expanded", String(expanded));
          caption.setText(expanded ? "收起" : `展开其余 ${remaining} 个`);
        };
        toggle.addEventListener("click", () => {
          if (!this.expandedDomains.delete(group.path)) this.expandedDomains.add(group.path);
          update();
        });
        update();
      }
      if (catalog.unfiled?.count) {
        const backlog = heading.createEl("button", { text: `待归档 ${catalog.unfiled.count}` });
        backlog.addEventListener("click", () => this.plugin.activateLibrary("papers", { scope: catalog.unfiled.path }));
      }
      if (!groups.length && paperCount) {
        tiles.createEl("button", { text: "新建研究方向" }).addEventListener("click", () => this.plugin.openPaperClassification());
      }
    }

    renderEmpty() {
      const intro = this.featured.createDiv({ cls: "pnx-home-empty-copy" });
      intro.createEl("h2", { text: "你想研究什么？" });
      const form = intro.createEl("form", { cls: "pnx-home-question" });
      const input = this.firstQuestion = form.createEl("input", { type: "text",
        placeholder: "和 AI 聊聊你的研究方向",
        attr: { "aria-label": "向 AI 提问", autocomplete: "off" } });
      const ask = form.createEl("button", { cls: "mod-cta", text: "问 AI", attr: { type: "submit", title: "输入问题开始新对话" } });
      form.addEventListener("submit", event => {
        event.preventDefault();
        if (ask.disabled || event.isComposing) return;
        const question = input.value.trim();
        ask.disabled = true;
        return this.perform(async () => {
          try {
            const chat = await this.plugin.revealAiChat();
            if (chat && question && !this.closed) {
              chat.askFromHome(question);
              if (input.value.trim() === question) input.value = "";
            }
          } finally { ask.disabled = false; }
        });
      });
      const actions = intro.createDiv({ cls: "pnx-home-paper-actions" });
      actions.createEl("button", { text: "新建研究方向" }).addEventListener("click", () => this.plugin.openPaperClassification());
      actions.createEl("button", { text: "导入知识库" }).addEventListener("click", () => this.plugin.openLibraryAttachment({ importMode: true }));
      if (homeArtwork) this.featured.createEl("img", { cls: "pnx-home-art", attr: { src: homeArtwork, alt: "" } });
    }

    async refresh(snapshot, discoveryOptions) {
      if (this.closed) return;
      const version = ++this.refreshVersion;
      try {
        const service = libraryService(this.plugin);
        const [state, pending] = await Promise.all([snapshot || service.snapshot({ reuseRecords: true }), service.pendingOperations()]);
        const catalog = await viewDirectionCatalog(this.plugin, state);
        const papers = [...state.index.nodes.values()].filter(node => node.kind === "paper");
        const byPath = new Map(papers.map(node => [node.path, node]));
        const recent = (this.plugin.settings.readingHistory || []).find(entry => byPath.has(entry.path));
        const next = recent && byPath.get(recent.path);
        if (this.closed || version !== this.refreshVersion) return;
        if (papers.length && this.hasPapers === false) { this.hasPapers = true; this.refreshActivity(); }
        this.hasPapers = !!papers.length;
        this.noSearchTargets = !papers.length && !catalog.domains.length && !catalog.other.length;
        this.searchForm.toggle(!this.noSearchTargets);
        this.askButton.toggle(this.hasPapers);
        this.plugin.directionCatalog = catalog;
        this.activityEl.toggle(this.hasPapers);
        this.continueEl.empty();
        if (next) {
          const title = paperDisplayTitle(next.title);
          const button = this.continueEl.createEl("button", { cls: "pnx-home-continue-button pnx-home-title-tip", attr: {
            type: "button", title, "data-full-title": title,
          } });
          setIcon(button.createSpan({ cls: "pnx-home-continue-icon", attr: { "aria-hidden": "true" } }), "book-open");
          const position = recent.position;
          const resume = position?.kind === "markdown" ? position.state?.scroll > 0 : position?.top > 0;
          button.createSpan({ cls: "pnx-home-continue-label", text: resume ? "继续阅读" : "上次阅读" });
          button.createEl("b", { text: title });
          setIcon(button.createSpan({ cls: "pnx-home-row-arrow", attr: { "aria-hidden": "true" } }), "chevron-right");
          button.addEventListener("click", () => this.perform(() => recent?.position?.kind === "markdown"
            ? this.plugin.openPaperNote(this.app.vault.getAbstractFileByPath(next.path), true) : this.plugin.openBrowse(next.path, true)));
        }
        this.recovery.empty();
        if (pending.length) this.recovery.createEl("button", { text: `恢复未完成操作（${pending.length}）` })
          .addEventListener("click", () => this.plugin.openRecovery());
        const unread = papers.filter(paper => paper.reading === READING_UNREAD).length;
        const inProgress = papers.filter(paper => paper.reading === "在读").length;
        this.stats.setText(papers.length ? [`${papers.length} 篇论文`, unread && `${unread} 篇未读`,
          inProgress && `${inProgress} 篇在读`].filter(Boolean).join(" · ") : "");
        this.renderDirections(catalog, papers.length);
        this.directionEl.toggle(!this.noSearchTargets);
        this.renderRecentPapers(papers, next?.path, catalog);
        this.discoveryInput = discoveryInput(state, catalog, this.app.vault);
        const previews = new Map();
        for (const record of state.records) {
          if (!byPath.has(record.path)) continue;
          let preview = previewByRecord.get(record);
          if (preview === undefined) {
            const excerpt = paperOverviewExcerpt(readOverview(record.content));
            // Copy the short string so a slice cannot keep the original Markdown alive.
            preview = Buffer.from(excerpt, "utf16le").toString("utf16le");
            previewByRecord.set(record, preview);
          }
          previews.set(record.path, preview);
        }
        this.discoveryPreviews = previews;
        this.selectDiscovery(discoveryOptions);
        if (this.closed || version !== this.refreshVersion) return;
        if (!this.presentedHome) {
          this.presentedHome = true;
          if (catalog.directions.length || catalog.domains.length || papers.length) animateContent(this.directionEl);
        }
        this.message.setText("");
      } catch (error) {
        if (!this.closed && version === this.refreshVersion) this.message.setText("暂时无法加载首页：" + error.message);
      }
    }

    renderRecentPapers(papers, readingPath, catalog) {
      const entries = papers.filter(paper => paper.path !== readingPath)
        .map(paper => ({ paper, created: this.app.vault.getAbstractFileByPath(paper.path)?.stat?.ctime || 0 }))
        .filter(entry => entry.created > 0).sort((a, b) => b.created - a.created).slice(0, 3);
      this.recentPapersEl.empty();
      this.recentPapersEl.toggle(entries.length > 0);
      if (!entries.length) return;
      const header = this.recentPapersEl.createDiv({ cls: "pnx-section-heading" });
      header.createEl("h2", { text: "最近添加" });
      const all = header.createEl("button", { cls: "pnx-home-all-papers", text: "全部论文", attr: { type: "button" } });
      setIcon(all.createSpan({ cls: "pnx-home-row-arrow", attr: { "aria-hidden": "true" } }), "chevron-right");
      all.addEventListener("click", () => this.perform(() => this.plugin.activateLibrary("papers", {})));
      const list = this.recentPapersEl.createDiv({ cls: "pnx-home-recent-list" });
      for (const { paper } of entries) {
        const title = paperDisplayTitle(paper.title);
        const button = list.createEl("button", { cls: "pnx-home-title-tip", attr: { type: "button", title, "data-full-title": title } });
        const direction = catalog.byPaper.get(paper.path);
        const mark = button.createSpan({ cls: "pnx-home-recent-mark", attr: { "aria-hidden": "true" } });
        if (direction?.color) mark.style.setProperty("--pnx-direction-color", direction.color);
        setIcon(mark, "file-text");
        button.createEl("b", { text: title });
        if (direction) button.createSpan({ cls: "pnx-home-recent-direction", text: direction.fullLabel });
        setIcon(button.createSpan({ cls: "pnx-home-row-arrow", attr: { "aria-hidden": "true" } }), "chevron-right");
        button.addEventListener("click", () => this.perform(() => this.plugin.openBrowse(paper.path, false, null, { mode: "library" })));
      }
    }

    openDiscovery() {
      return this.plugin.openBrowse(this.featuredPath, false, null, { mode: "shuffle", scope: this.discoverySelection.scope });
    }

    stepDiscovery(step) {
      const available = step < 0 ? this.discoverySelection?.canBack : this.discoverySelection?.canNext;
      if (available) this.selectDiscovery({ step, skipped: step > 0 });
    }

    selectDiscovery(options = {}) {
      if (this.closed || !this.discoveryInput) return;
      const selection = this.plugin.discovery.select(this.discoveryInput, options);
      this.discoverySelection = selection;
      this.renderFeatured(selection, options.step);
    }

    updateDiscoveryScope(scope) {
      this.discoveryScope.setCatalog(this.discoveryInput.catalog);
      this.discoveryScope.value = scope;
    }

    buildDiscoveryCard() {
      this.featured.empty();
      const head = this.featured.createEl("header", { cls: "pnx-shuffle-head" });
      const title = head.createEl("h2", { cls: "pnx-shuffle-kicker" });
      setIcon(title.createSpan({ cls: "pnx-shuffle-emblem", attr: { "aria-hidden": "true" } }), "shuffle");
      title.createSpan({ text: "刷一刷" });
      this.discoveryScope = directionPicker(head, this.discoveryInput.catalog, {
        label: "刷一刷的研究方向", includeDomains: true, emptyLabel: "全部方向", resetLabel: "全部方向", side: "left",
        onChange: scope => this.selectDiscovery({ scope }),
      });
      this.discoveryScope.element.addClass("pnx-discovery-scope");
      const card = this.featured.createDiv({ cls: "pnx-discovery-card" });
      const viewport = card.createDiv({ cls: "pnx-discovery-viewport" });
      const body = this.featuredBody = viewport.createDiv({ cls: "pnx-home-featured-body", attr: { "aria-live": "polite", "aria-atomic": "true" } });
      const meta = body.createDiv({ cls: "pnx-home-featured-meta" });
      this.featuredDirection = meta.createSpan({ cls: "pnx-home-featured-direction" });
      this.featuredVenue = meta.createSpan({ cls: "pnx-home-featured-source" });
      this.featuredTitle = body.createEl("button", { cls: "pnx-home-paper-title", attr: { type: "button" } });
      this.featuredTitle.addEventListener("click", () => this.openDiscovery());
      this.featuredLead = body.createEl("p", { cls: "pnx-discovery-lead" });
      this.featuredSummary = body.createEl("p", { cls: "pnx-home-featured-excerpt" });
      this.discoveryTags = body.createDiv({ cls: "pnx-discovery-tags" });
      this.discoveryRelation = body.createEl("p", { cls: "pnx-discovery-relation" });
      const actions = this.discoveryActions = card.createDiv({ cls: "pnx-shuffle-actions" });
      const action = (label, icon, callback, cls = "") => {
        const button = actions.createEl("button", { cls, attr: { type: "button" } });
        setIcon(button.createSpan({ attr: { "aria-hidden": "true" } }), icon);
        button.createSpan({ text: label });
        button.addEventListener("click", callback);
        return button;
      };
      this.previousDiscovery = action("上一篇", "chevron-left", () => this.stepDiscovery(-1), "pnx-home-shuffle");
      this.shuffleButton = action("换一篇", "refresh-cw", () => this.stepDiscovery(1), "pnx-home-shuffle");
      action("读这一篇", "arrow-right", () => this.openDiscovery(), "mod-cta pnx-shuffle-read");
    }

    renderFeatured(selection, motionDirection = 0) {
      const { paper, scope, canBack, canNext, related } = selection;
      const changed = this.featuredPath !== (paper?.path || null);
      const entering = !this.featuredBody;
      this.featuredPath = paper?.path || null;
      const emptyLibrary = !this.discoveryInput.papers.length;
      this.featured.toggleClass("is-empty", emptyLibrary);
      this.featured.setAttribute("aria-label", emptyLibrary ? "开始研究" : "刷一刷");
      this.featured.setAttribute("tabindex", emptyLibrary ? "-1" : "0");
      if (emptyLibrary) this.featured.removeAttribute("aria-keyshortcuts");
      else this.featured.setAttribute("aria-keyshortcuts", "Enter");
      if (emptyLibrary) {
        if (this.featuredBody || !this.presentedHome) {
          this.featured.empty();
          this.featuredBody = null;
          this.renderEmpty();
          animateContent(this.featured);
        }
        return;
      }
      if (entering) this.buildDiscoveryCard();
      this.updateDiscoveryScope(scope);
      this.previousDiscovery.disabled = !canBack;
      this.shuffleButton.disabled = !canNext;
      const focused = this.featured.ownerDocument.activeElement;
      if ((focused === this.previousDiscovery || focused === this.shuffleButton) && focused.disabled)
        this.featured.focus({ preventScroll: true });
      this.discoveryActions.toggle(!!paper);
      const setLine = (el, value) => {
        if (el.textContent !== value) el.setText(value);
        el.toggle(Boolean(value));
      };
      const update = () => {
        const direction = this.discoveryInput.catalog.byPaper.get(paper?.path);
        setLine(this.featuredDirection, direction?.fullLabel || "");
        this.featuredDirection.style.setProperty("--pnx-direction-color", direction?.color || "var(--pnx-brand)");
        setLine(this.featuredVenue, paper ? paperPublication(paper.venue, paper.year, paper.title) : "");
        const title = paper ? paperDisplayTitle(paper.title) : "这个方向还没有论文";
        this.featuredTitle.setText(title);
        this.featuredTitle.setAttribute("title", title);
        this.featuredTitle.disabled = !paper;
        const lead = searchExcerpt({ overview: paper?.summary || "" }, "");
        const preview = paper ? this.discoveryPreviews.get(paper.path) || "" : "";
        setLine(this.featuredLead, lead);
        setLine(this.featuredSummary, preview === lead ? "" : preview);
        this.discoveryTags.empty();
        for (const tag of paper?.tags.slice(0, 3) || []) this.discoveryTags.createSpan({ text: tag, cls: "pnx-pill-tag" });
        const source = related ? paperDisplayTitle(related.title) : "";
        setLine(this.discoveryRelation, source ? `相关论文 · ${source}` : "");
        this.discoveryRelation.setAttribute("title", source);
      };
      const transitioned = transitionDiscovery(this.featuredBody, changed ? motionDirection : 0, update);
      if (!transitioned && (changed || entering)) animateContent(this.featuredBody,
        motionDirection ? { distance: motionDirection * 10, axis: "X", duration: 250 } : undefined);
    }

    onClose() {
      this.closed = true;
      this.clearDomainDrag?.();
      this.closeSuggestions();
      this.searchResults = [];
      this.discoveryPreviews = null;
      this.discoveryInput = null;
      this.discoverySelection = null;
      ++this.refreshVersion;
      this.contentEl.empty();
    }
  };
}

module.exports = { createHomeView };
