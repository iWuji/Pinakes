"use strict";

const { activityCalendar, localDay, shiftDay } = require("../activity-log.js");
const { searchExcerpt } = require("../paper-search.js");

function createHomeView({ ItemView, Notice, TFile, setIcon, HOME_VIEW_TYPE, PINAKES_ICON_ID, READING_UNREAD, homeArtwork, LibraryActions, libraryService, paperSearch, activityLog, pickBrowsePaper, animateContent, viewDirectionCatalog, readOverview }) {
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
      const header = this.page.createEl("header", { cls: "pnx-home-header" });
      const brand = header.createDiv({ cls: "pnx-home-brand" });
      setIcon(brand.createSpan({ cls: "pnx-logo-mark pnx-logo-mark-lg", attr: { "aria-hidden": "true" } }), PINAKES_ICON_ID);
      brand.createEl("h1", { text: "Pinakes" });
      const actions = header.createDiv({ cls: "pnx-home-library-actions" });
      const create = actions.createDiv({ cls: "pnx-home-create", attr: { role: "group", "aria-label": "新建" } });
      for (const [kind, icon, label] of [
        ["paper", "file-text", "新建论文"],
        ["topic", "book-open", "新建专题"],
        ["idea", "lightbulb", "新建想法"],
      ]) {
        const button = create.createEl("button", { attr: { type: "button", title: label, "aria-label": label } });
        setIcon(button.createSpan({ attr: { "aria-hidden": "true" } }), icon);
        setIcon(button.createSpan({ cls: "pnx-create-plus", attr: { "aria-hidden": "true" } }), "plus");
        button.addEventListener("click", () => this.perform(() => kind === "paper"
          ? new LibraryActions(this.app, this.plugin).openAddPaper()
          : this.plugin.openResearchNoteForm(kind)));
      }
      const management = actions.createEl("button", { cls: "pnx-home-manage", attr: { "aria-label": "管理论文库", title: "管理论文库" } });
      setIcon(management, "ellipsis");
      management.addEventListener("click", event => this.plugin.openManagementMenu(event, management, () => this.refreshHome()));
      this.stats = this.page.createDiv({ cls: "pnx-home-stats" });
      const search = this.page.createEl("form", { cls: "pnx-home-search" });
      this.searchWrap = search.createDiv({ cls: "pnx-home-search-field" });
      setIcon(this.searchWrap.createSpan({ cls: "pnx-search-icon", attr: { "aria-hidden": "true" } }), "search");
      const searchId = "pnx-search-" + Math.random().toString(36).slice(2);
      this.search = this.searchWrap.createEl("input", { type: "search", placeholder: "搜索论文、作者、标签或研究方向", attr: {
        "aria-label": "搜索论文库", role: "combobox", "aria-autocomplete": "list", "aria-expanded": "false", "aria-controls": searchId, autocomplete: "off",
      } });
      this.suggestions = this.searchWrap.createDiv({ cls: "pnx-search-suggestions", attr: { id: searchId, role: "listbox", "aria-label": "推荐论文" } });
      this.suggestions.hide();
      this.searchAnnouncement = this.searchWrap.createDiv({ cls: "pnx-search-announcement", attr: { role: "status", "aria-live": "polite" } });
      this.searchResults = []; this.searchActive = -1; this.searchVersion = 0; this.composing = false;
      this.search.addEventListener("input", () => { if (!this.composing) this.scheduleSuggestions(); });
      this.search.addEventListener("focus", () => { if (this.search.value.trim()) this.scheduleSuggestions(); });
      this.search.addEventListener("compositionstart", () => { this.composing = true; this.closeSuggestions(); });
      this.search.addEventListener("compositionend", () => { this.composing = false; this.scheduleSuggestions(); });
      this.search.addEventListener("blur", (event) => {
        if (!this.suggestions.contains(event.relatedTarget)) this.closeSuggestions();
      });
      this.suggestions.addEventListener("focusout", (event) => {
        if (event.relatedTarget !== this.search && !this.suggestions.contains(event.relatedTarget)) this.closeSuggestions();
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
      const find = search.createEl("button", { cls: "pnx-home-submit", attr: { type: "submit", "aria-label": "搜索", title: "搜索" } }); setIcon(find, "arrow-right");
      search.addEventListener("submit", (event) => {
        event.preventDefault(); if (this.composing) return;
        this.closeSuggestions();
        return this.perform(() => this.plugin.activateLibrary("papers", { q: this.search.value.trim() }));
      });
      this.continueEl = this.page.createDiv({ cls: "pnx-home-continue" });
      this.directionEl = this.page.createEl("section", { cls: "pnx-home-directions" });
      this.featured = this.page.createEl("section", { cls: "pnx-home-featured" });
      this.featuredVersion = 0;
      this.requestedFeature = null;
      this.featuredBody = null;
      this.presentedHome = false;
      const grid = this.toolGrid = this.page.createDiv({ cls: "pnx-home-grid" });
      const toolDefs = [
        { id: "papers", icon: "layout-list", title: "论文库", action: () => this.plugin.activateLibrary("papers", {}) },
        { id: "graph", icon: "network", title: "关系图谱", action: () => this.plugin.activateView() },
        { id: "queue", icon: "list-todo", title: "阅读队列", action: () => this.plugin.activateLibrary("queue", {}) },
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
      await Promise.all([this.refresh(), this.refreshActivity()]);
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
        const header = this.activityEl.createDiv({ cls: "pnx-activity-header" });
        header.createEl("h2").setText("研究足迹");
        const summary = header.createSpan({ cls: "pnx-activity-summary" });
        summary.setText(`近一年 ${calendar.total} 次记录 · ${calendar.activeDays} 天活跃`);
        const subline = this.activityEl.createDiv({ cls: "pnx-activity-subline" });
        subline.createSpan().setText(`今天 ${calendar.todayCount} 次 · 连续 ${calendar.streak} 天`);
        const scroll = this.activityEl.createDiv({ cls: "pnx-activity-scroll" });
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
        .setText("没有找到匹配论文，试试标题缩写或方法关键词。");
      for (let index = 0; index < this.searchResults.length; index++) {
        const entry = this.searchResults[index];
        const row = this.suggestions.createEl("button", { cls: "pnx-search-option", attr: {
          type: "button", role: "option", id: this.suggestions.id + "-" + index, "aria-selected": "false", tabindex: "-1",
        } });
        row.createEl("b").setText(entry.title);
        const infoLine = [entry.directionResult ? "研究方向" : "", entry.year, entry.reading, ...entry.tags.slice(0, 3), entry.evidence?.label ? "命中" + entry.evidence.label : ""].filter(Boolean).join(" · ");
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
      this.plugin.openBrowse(entry.path, false, null, { mode: "search" });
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
      this.directionEl.empty();
      const heading = this.directionEl.createDiv({ cls: "pnx-section-heading" });
      heading.createEl("h2", { text: "研究方向" });
      heading.createEl("button", { text: "管理分类" }).addEventListener("click", () => this.perform(() => this.plugin.activateLibrary("papers", {})));
      const groups = catalog.domains.map(domain => ({ ...domain }));
      if (catalog.other.length) groups.push({ label: groups.length ? "其他方向" : "", directions: catalog.other });
      const rank = new Map((this.plugin.settings.recentDirections || []).map((path, index) => [path, index]));
      const order = direction => rank.get(direction.path) ?? Infinity;
      const tiles = this.directionEl.createDiv({ cls: "pnx-home-direction-grid" });
      const groupRank = group => Math.min(...group.directions.map(order));
      groups.sort((a, b) => groupRank(a) - groupRank(b) || (b.count || 0) - (a.count || 0));
      const previewLimit = 4;
      for (const group of groups) {
        const tile = tiles.createEl("article", { cls: "pnx-home-domain" });
        if (group.path) {
          const title = tile.createEl("button", { cls: "pnx-home-domain-title" });
          const mark = title.createSpan({ cls: "pnx-home-domain-icon", attr: { "aria-hidden": "true" } });
          setIcon(mark, "layers");
          title.createSpan({ cls: "pnx-home-domain-name", text: group.label });
          title.createSpan({ cls: "pnx-direction-count", text: String(group.count), attr: { "aria-label": group.count + " 篇论文" } });
          title.addEventListener("click", () => this.plugin.activateLibrary("papers", { scope: group.path }));
        } else if (group.label) tile.createEl("h3", { text: group.label });
        const directions = [...group.directions].sort((a, b) => order(a) - order(b) || b.count - a.count);
        const addDirection = (parent, dir) => {
          const link = parent.createEl("button", { cls: "pnx-home-direction-link" });
          if (dir.color) link.style.setProperty("--pnx-direction-color", dir.color);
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
      intro.createEl("h2", { text: "开始建立你的研究库" });
      intro.createEl("p", { text: "收录第一篇论文，或导入已有的 Pinakes 知识库。" });
      const actions = intro.createDiv({ cls: "pnx-home-paper-actions" });
      actions.createEl("button", { text: "新建研究方向" }).addEventListener("click", () => this.plugin.openPaperClassification());
      actions.createEl("button", { text: "导入知识库" }).addEventListener("click", () => this.plugin.openLibraryAttachment({ importMode: true }));
      if (homeArtwork) this.featured.createEl("img", { cls: "pnx-home-art", attr: { src: homeArtwork, alt: "" } });
    }

    async refresh() {
      const version = ++this.refreshVersion;
      try {
        const service = libraryService(this.plugin);
        const [state, pending] = await Promise.all([service.snapshot(), service.pendingOperations()]);
        const catalog = await viewDirectionCatalog(this.plugin, state);
        const papers = [...state.index.nodes.values()].filter(node => node.kind === "paper");
        const byPath = new Map(papers.map(node => [node.path, node]));
        const recent = (this.plugin.settings.readingHistory || []).find(entry => byPath.has(entry.path));
        const next = recent ? byPath.get(recent.path) : papers.find(node => node.reading === "在读");
        if (this.closed || version !== this.refreshVersion) return;
        if (papers.length && this.hasPapers === false) { this.hasPapers = true; this.refreshActivity(); }
        this.hasPapers = !!papers.length;
        this.plugin.directionCatalog = catalog;
        this.activityEl.toggle(this.hasPapers);
        this.continueEl.empty();
        if (next) {
          const button = this.continueEl.createEl("button", { cls: "pnx-home-continue-button" });
          setIcon(button.createSpan({ cls: "pnx-home-continue-icon", attr: { "aria-hidden": "true" } }), "book-open");
          button.createSpan({ cls: "pnx-home-continue-label", text: "继续阅读" });
          button.createEl("b", { text: next.title });
          const direction = catalog.byPaper.get(next.path);
          button.createSpan({ cls: "pnx-home-continue-hint", text: direction ? direction.fullLabel + " →" : "继续阅读 →" });
          button.addEventListener("click", () => this.perform(() => recent?.position?.kind === "markdown"
            ? this.plugin.openPaperNote(this.app.vault.getAbstractFileByPath(next.path), true) : this.plugin.openBrowse(next.path, true)));
        }
        this.recovery.empty();
        if (pending.length) this.recovery.createEl("button", { text: `恢复未完成操作（${pending.length}）` })
          .addEventListener("click", () => this.plugin.openRecovery());
        const unread = papers.filter(paper => paper.reading === READING_UNREAD).length;
        const inProgress = papers.filter(paper => paper.reading === "在读").length;
        this.stats.setText(papers.length ? `${papers.length} 篇论文 · ${unread} 篇未读 · ${inProgress} 篇在读` : "");
        this.renderDirections(catalog, papers.length);
        this.directionEl.toggle(!!(catalog.domains.length || catalog.other.length || papers.length));
        const previous = byPath.get(this.requestedFeature || this.featuredPath);
        this.featuredPapers = papers;
        await this.renderFeatured(previous || pickBrowsePaper(papers).paper);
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

    async renderFeatured(paper) {
      const version = ++this.featuredVersion;
      this.requestedFeature = paper?.path || null;
      let preview = "";
      if (paper) {
        const file = this.app.vault.getAbstractFileByPath(paper.path);
        if (file instanceof TFile) {
          try { preview = searchExcerpt({ overview: readOverview(await this.app.vault.cachedRead(file)) }, ""); }
          catch (_) { /* A missing preview leaves the paper title available. */ }
        }
      }
      if (this.closed || version !== this.featuredVersion) return;
      const changed = this.featuredPath !== (paper?.path || null);
      const previousHeight = changed ? this.featuredBody?.getBoundingClientRect?.().height : undefined;
      this.featuredPath = paper?.path || null;
      this.featured.toggleClass("is-empty", !paper);
      if (!paper) {
        if (this.presentedHome && !changed) return;
        this.featured.empty();
        this.featuredBody = null;
        this.renderEmpty();
        animateContent(this.featured);
        return;
      }
      const entering = !this.featuredBody;
      if (entering) {
        this.featured.empty();
        const head = this.featured.createEl("header", { cls: "pnx-shuffle-head" });
        const kicker = head.createEl("h2", { cls: "pnx-shuffle-kicker" });
        setIcon(kicker.createSpan({ cls: "pnx-shuffle-emblem", attr: { "aria-hidden": "true" } }), "shuffle");
        kicker.createSpan({ text: "刷一刷" });
        this.shuffleButton = head.createEl("button", { cls: "pnx-home-shuffle" });
        setIcon(this.shuffleButton.createSpan({ attr: { "aria-hidden": "true" } }), "refresh-cw");
        this.shuffleButton.createSpan({ text: "换一篇" });
        this.shuffleButton.addEventListener("click", () => {
          const candidates = this.featuredPapers.filter(entry => entry.path !== this.featuredPath);
          const { paper: next } = pickBrowsePaper(candidates);
          if (next) return this.renderFeatured(next);
        });
        const open = () => this.plugin.openBrowse(this.featuredPath, false, null, { mode: "shuffle" });
        this.featuredBody = this.featured.createDiv({ cls: "pnx-home-featured-body", attr: { "aria-live": "polite", "aria-atomic": "true" } });
        this.featuredDirection = this.featuredBody.createDiv({ cls: "pnx-home-featured-direction" });
        this.featuredTitle = this.featuredBody.createEl("button", { cls: "pnx-home-paper-title" });
        this.featuredTitle.addEventListener("click", open);
        const meta = this.featuredMeta = this.featuredBody.createDiv({ cls: "pnx-home-featured-meta" });
        this.featuredVenue = meta.createSpan({ cls: "pnx-home-featured-source" });
        this.featuredAuthors = meta.createSpan();
        this.featuredSummary = this.featuredBody.createEl("p", { cls: "pnx-home-featured-excerpt" });
        const actions = this.featured.createDiv({ cls: "pnx-shuffle-actions" });
        const read = actions.createEl("button", { cls: "mod-cta pnx-shuffle-read" });
        read.createSpan({ text: "读这一篇" });
        setIcon(read.createSpan({ attr: { "aria-hidden": "true" } }), "arrow-right");
        read.addEventListener("click", open);
      }
      this.shuffleButton.disabled = this.featuredPapers.length < 2;
      const title = paper.title.replace(/^【\d{4}】\s*/, "") || paper.title;
      if (this.featuredTitle.textContent !== title) this.featuredTitle.setText(title);
      const direction = this.plugin.directionCatalog?.byPaper.get(paper.path);
      const authors = paper.authors || [];
      const byline = authors.length > 2 ? authors[0] + " 等" : authors.join("、");
      const setLine = (el, value) => {
        if (el.textContent !== value) el.setText(value);
        el.toggle(!!value);
      };
      setLine(this.featuredDirection, direction?.fullLabel || "");
      this.featuredDirection.style.setProperty("--pnx-direction-color", direction?.color || "var(--pnx-warm)");
      const source = paper.venue || String(paper.year || "");
      setLine(this.featuredVenue, source);
      setLine(this.featuredAuthors, byline);
      this.featuredMeta.toggle(!!(source || byline));
      setLine(this.featuredSummary, preview);
      if (changed || entering) animateContent(this.featuredBody, { previousHeight });
    }

    onClose() { this.closed = true; this.closeSuggestions(); this.searchResults = []; ++this.refreshVersion; this.contentEl.empty(); }
  };
}

module.exports = { createHomeView };
