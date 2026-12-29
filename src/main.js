"use strict";

const { engines: translationEngines, translationEngine } = require("./ai/pdf-translation.js");
const { clearTranslationCache } = require("./ai/pdf-study.js");
const { installPdfReader } = require("./views/pdf-reader.js");
const { directionCatalog, directionPicker } = require("./components/directions.js");
const { entityLabel, paperDisplayTitle, paperAuthorByline, paperPublication } = require("./components/entity-labels.js");
const { attachSegmentedIndicator } = require("./components/segmented-control.js");
const { bindPdfDrop } = require("./components/direct-actions.js");
const { createAddPaperModal } = require("./modals/add-paper-modal.js");
/*
 * Pinakes —— 逐层进入的关系图谱(左树右图;卡片里「进入」看下一层、「回到上层」返回)
 *
 * 左边一棵可点开的层级树(总览 → 域 → 方向 → 论文),右边画选中节点的子图:
 *  - 索引节点:整棵子树 + 树内的有类型关系边(子树模式)
 *  - 论文节点:ego 图 —— 它自己 + 与它有关系的论文(可跨方向)+ 到各自方向索引的归属线
 * 画布是手写的力导向布局(canvas 2D),不依赖任何外部库;层级从目录树推导,
 * 关系边从各篇 frontmatter 的 4 类字段解析,方向配色运行时读 .obsidian/graph.json。
 *
 * 纯数据层(buildWikiIndex / computeSubGraph)不依赖 obsidian,可以在 node 里单独测试:
 *   node -e "const m=require('./main.js'); …"   (没有 obsidian 时 module.exports 是测试面)
 */

let obsidian = null;
try { obsidian = require("obsidian"); } catch (e) { /* node 测试环境,没有 obsidian */ }

// locator adapters（不依赖 Obsidian；node 可单测）
let adapters = null;
try { adapters = require("./adapters.js"); } catch (e) { adapters = null; }
const { openBundleModal } = require("./modals/bundle-modal.js");
const { openAiGuide, openPaperAiTask } = require("./modals/ai-guide-modal.js");
const { paperAiContext } = require("./ai-instructions.js");
const { AI_CHAT_VIEW_TYPE, createAiChatView } = require("./views/ai-chat-view.js");
const { AI_EDIT_VIEW_TYPE, createAiEditView } = require("./views/ai-edit-view.js");
const { createAiProvider, aiProviderVersion } = require("./ai/provider.js");
const { GENERAL, contextKey, libraryContext, nodeContext, fileContext } = require("./ai/context.js");
const { createChatSessions } = require("./ai/sessions.js");
const { createTaskStorage, createScheduledTasks } = require("./ai/scheduled-tasks.js");
const { runScheduledTask } = require("./ai/scheduled-runner.js");
const { openScheduledTasks } = require("./ai/scheduled-tasks-modal.js");
const { buildChatTurn, researchDraftSources } = require("./ai/context-builder.js");
const { restoreResearchResult, digest } = require("./ai/research-checkpoint.js");
const { researchSections, ideaGoal } = require("./research-content.js");
const { researchDraftPlan } = require("./ai/note-edits.js");
const { noteEditPlan, wantsNoteEdit, wantsFullPaper, evidenceCleanupRequest, buildEvidenceCleanup } = require("./ai/note-edits.js");
const { indexPdf, renderPdfPageImage } = require("./ai/pdf-reading.js");
const { loadCustomSkills, mergeSkills } = require("./ai/skills.js");
const { openSaveAiReply } = require("./ai/save-reply.js");
const { openLibraryCheck } = require("./modals/library-check-modal.js");
const { openManagementDialog } = require("./modals/management-dialog.js");
const { openResearchAction } = require("./modals/research-note-modal.js");
const { createHomeView } = require("./views/home-view.js");
const { createLibraryView } = require("./views/library-view.js");
const { createPaperCardModal } = require("./modals/paper-card-modal.js");
const { createLibraryService } = require("./library-service.js");
const { createReadingSession } = require("./reading-session.js");
const { createPaperDiscovery, discoveryInput, pickBrowsePaper } = require("./paper-discovery.js");
const { createPaperDrafts, editConflict } = require("./paper-drafts.js");
const { GRAPH_VIEWS, graphPerspective, timelineLayout, repelNodes } = require("./graph-views.js");
const { markdownHeadings } = require("./markdown-headings.js");
const { createPaperSearch, findSearchLine, paperOverviewExcerpt } = require("./paper-search.js");
const { createActivityLog } = require("./activity-log.js");

// 主图仍以 docs/pinakes-cover.svg 为真源；构建时内嵌，安装不增加附件。
let homeArtwork = null;
try {
  const cover = require("../docs/pinakes-cover.svg");
  const illustration = cover.replace(/width="1280" height="480" viewBox="0 0 1280 480"/,
    'width="560" height="340" viewBox="675 80 560 340"')
    .replace(/<rect width="1280" height="480"[^>]*\/>/, "");
  homeArtwork = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(illustration);
} catch (e) { /* Node 源码测试没有 SVG loader；文字和首页操作仍可使用。 */ }

/* ======================= 纯数据内核(零 obsidian 依赖) ======================= */
const {
  REL_KEYS, REL_META, READING_DEFAULTS, READING_UNREAD,
  IMPORTANCE_MIN, IMPORTANCE_MAX, INDEX_COLUMNS, CHIP_PALETTE, INVERSE_LABEL,
  HIER_TYPE, ATTR_TYPE, HIER_COLOR, DEFAULT_IDEA_STAGE, IDEA_STAGES, STAGE_FIELD,
  NODE_SOFTEN, NODE_ALPHA, GHOST_SOFTEN, GHOST_ALPHA,
  EDGE_ALPHA, EDGE_WIDTH, EDGE_ALPHA_HIER, EDGE_WIDTH_HIER,
  REST_LEN, REPULSION, CENTER_PULL,
  PLAIN_TYPE, PLAIN_COLOR, INDEX_COLOR, ATTR_COLOR,
  SKIP_DIRS, SKIP_FILES, REP_RE, DEFAULT_SCHEMA,
  UNFILED_DIR, HIERARCHY_HEADINGS,
  FALLBACK_PALETTE, DEFAULT_DOMAIN_COLORS,
  SCAFFOLD_PALETTE, COLOR_MIN_DISTANCE,
  parseColor, mixHex, rgbIntToHex, colorDistance, pickGraphColor,
  posixDirname, baseName, dirOf, truncate,
  kindOfPath, isContainerNode, isPaperContainer,
  sectionsForKind, statusFieldOf, rootDirOf, rootDirsOf,
  FM_RE, FIELD_RE, ANCHOR_FIELDS,
  yamlValue, extractWikilinks, bodyNoteLinks, sectionNoteLinks,
  parseInlineList, grabField, parseFrontmatter, splitFrontmatter,
  groupFields, renderRelField, patchRelation, readRelation,
  patchScalarField, tagsOfGroup, patchTags, readTags,
  browseNoteSnapshot, hasReadableSection, patchBrowseNote, patchPdfReference,
  decodePdfString, readPdfMetaStrings, extractPdfText,
  parsePaperText, extractPaperInfo, guessFromPdf, buildPaperNote,
  tableCell, indexTableHeader, buildIndexSection,
  radiusForImportance, radiusForIndex, labelFits, layoutNodes,
  readWikiRecord, buildWikiIndex, computeSubGraph,
  createObsidianVaultPort,
} = require("./core/index.js");

/* ======================= 插件(依赖 obsidian) ======================= */

const VIEW_TYPE = "pinakes-explorer-view";
const HOME_VIEW_TYPE = "pinakes-home-view";
const LIBRARY_VIEW_TYPE = "pinakes-library-view";
const PINAKES_ICON_ID = "pinakes-logo";
// Monochrome 100x100 vector icon registered with Obsidian addIcon for the left ribbon & views.
const PINAKES_ICON_SVG = [
  '<path d="M50 26C41 19 24 18 12 22V77C24 73 41 74 50 81" fill="none" stroke="currentColor" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round"/>',
  '<path d="M50 26C59 19 76 18 88 22V77C76 73 59 74 50 81" fill="none" stroke="currentColor" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round"/>',
  '<path d="M50 26V34M50 73V81" fill="none" stroke="currentColor" stroke-width="6.5" stroke-linecap="round"/>',
  '<path d="M35 52C46 47 54 46 64 42.5" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round"/>',
  '<path d="M36 55.5C47 58.5 55 60.5 63.5 62" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="round"/>',
  '<circle cx="30" cy="54" r="6.5" fill="currentColor"/>',
  '<circle cx="69" cy="41" r="6.5" fill="currentColor"/>',
  '<circle cx="68" cy="63" r="4.8" fill="currentColor"/>',
].join("");

function createPlugin(obsidian) {
  const { ItemView, Plugin, PluginSettingTab, Setting, Notice, TFile, TFolder, SuggestModal, Menu, Modal, Component, Scope, MarkdownRenderer, setIcon, addIcon, requestUrl } = obsidian;

  const DEFAULT_SETTINGS = {
    aiProvider: "codex",
    aiExecutable: "",
    aiConfigDirectory: "",
    aiModel: "",
    aiApiBaseUrl: "",
    aiApiKey: "",
    aiApiModel: "",
    aiSaveChats: true,
    aiPrivacySeen: false,
    rootNote: "【索引】研究总览.md",
    // 只存用户自己加的阅读状态(内置的未读/在读/精读不落盘,改了默认值能跟着走)
    readingStates: [],
    // 标签 → 颜色;没记的按 CHIP_PALETTE 轮着分
    // 节点显示色覆盖:笔记路径 → hex。索引/容器节点默认统一灰,想给某个索引
    // 单独配色的在这里登记(右键菜单「节点颜色…」写进来);删掉条目即回到默认。
    nodeColors: {},
    // 兼容旧设置，用来识别首次进入首页。
    welcomed: false,
    // 详情卡被拖出来的尺寸(右下角手柄)与位置(顶部拖动条);null = 用默认
    cardSize: null,
    cardPos: null,
    readingHistory: [],
    homeToolOrder: [],
    homeDomainOrder: [],
    recentDirections: [],
  };

  function libraryService(plugin) {
    if (!plugin.library) plugin.library = createLibraryService({ app: plugin.app, plugin,
      model: { DEFAULT_SCHEMA, buildWikiIndex, buildIndexSection, buildPaperNote, isPaperContainer, REL_META, readRelation, patchRelation,
        parseFrontmatter, patchScalarField, patchPdfReference, kindOfPath, sectionNoteLinks } });
    return plugin.library;
  }

  function readingSession(plugin) {
    if (!plugin.readingSession) plugin.readingSession = createReadingSession(plugin);
    return plugin.readingSession;
  }

  function paperSearch(plugin) {
    if (!plugin.paperSearch) plugin.paperSearch = createPaperSearch({ vault: plugin.app.vault,
      schema: () => libraryService(plugin).schema(), parseFrontmatter, kindOfPath, fallbackSchema: DEFAULT_SCHEMA,
      extractOverview: content => browseNoteSnapshot(content).overview,
      directionLabels: () => new Map(plugin.directionCatalog?.directions.map(dir => [posixDirname(dir.path), dir.searchLabel])),
      getOmnisearch: () => globalThis.omnisearch || (typeof window !== "undefined" ? window.omnisearch : null) });
    return plugin.paperSearch;
  }

  function activityLog(plugin) {
    if (!plugin.activityLog) plugin.activityLog = createActivityLog({ vault: plugin.app.vault,
      schema: () => libraryService(plugin).schema(), model: { parseFrontmatter, kindOfPath },
      onChange: () => {
        for (const leaf of plugin.app.workspace.getLeavesOfType(HOME_VIEW_TYPE)) leaf.view.refreshActivity?.();
      }, onError: error => plugin.reportActivityError(error) });
    return plugin.activityLog;
  }

  function styleModal(modal) {
    modal.modalEl.addClass("pnx-modal");
    modal.containerEl.addClass("pnx-modal-container");
  }

  const managementDeps = { Modal, Notice, setIcon, styleModal, copyText: text => navigator.clipboard.writeText(text) };

  // 只在内容切换时动一下；动画不阻塞操作，也不在状态更新时重复播放。
  const contentAnimations = new WeakMap();
  function animateContent(el, { distance = 8, duration = 240, previousHeight, axis = "Y" } = {}) {
    const win = el.ownerDocument && el.ownerDocument.defaultView;
    contentAnimations.get(el)?.cancel();
    if (!el.animate || !win || win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const from = { opacity: 0, transform: `translate${axis}(${distance}px)` };
    const to = { opacity: 1, transform: `translate${axis}(0)` };
    if (previousHeight > 0 && el.getBoundingClientRect) {
      const height = el.getBoundingClientRect().height;
      if (Math.abs(height - previousHeight) > 1) {
        from.height = `${previousHeight}px`;
        to.height = `${height}px`;
      }
    }
    contentAnimations.set(el, el.animate([from, to], { duration, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }));
  }

  function mkBtn(parent, icon, title, onClick) {
    // 用 Obsidian 原生 clickable-icon 样式(和核心工具栏按钮一致),svg 尺寸交给主题管
    const b = parent.createEl("div", { cls: "clickable-icon pnx-btn", attr: { "aria-label": title, role: "button", tabindex: "0" } });
    setIcon(b, icon);
    if (onClick) b.addEventListener("click", onClick);
    b.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); b.click(); }
    });
    return b;
  }

  async function readDirectionPalette(vault) {
    const palette = { ...FALLBACK_PALETTE };
    try {
      const raw = await vault.adapter.read((vault.configDir || ".obsidian") + "/graph.json");
      for (const group of JSON.parse(raw).colorGroups || []) {
        const match = (group.query || "").match(/path:"([^"]+)"/);
        if (match && typeof group.color?.rgb === "number") palette[match[1]] = rgbIntToHex(group.color.rgb);
      }
    } catch (_) { /* A vault can use the default palette with no graph configuration. */ }
    return palette;
  }

  function colorForNode(node, index, settings, palette) {
    let domain;
    for (let current = node; current; current = index.nodes.get(current.parent)) {
      const custom = settings.nodeColors?.[current.path];
      if (custom) return custom;
      if (current.kind === "domain") domain = current;
    }
    if (palette[node.direction]) return palette[node.direction];
    const group = domain || (node.kind === "direction" ? node : null);
    if (!group) return !node.children.length ? "#9AA0A6" : "#7D8590";
    const indexInPalette = [...group.path].reduce((sum, char) => (sum * 31 + char.codePointAt(0)) % DEFAULT_DOMAIN_COLORS.length, 0);
    return DEFAULT_DOMAIN_COLORS[indexInPalette];
  }

  async function viewDirectionCatalog(plugin, state) {
    const catalog = directionCatalog(libraryService(plugin), state);
    const colors = await readDirectionPalette(plugin.app.vault);
    for (const group of [...catalog.domains, ...catalog.directions]) {
      const node = state.index.nodes.get(group.path);
      if (node) {
        group.color = colorForNode(node, state.index, plugin.settings, colors);
        group.customColor = plugin.settings.nodeColors?.[node.path];
      }
    }
    return catalog;
  }

  class ExplorerView extends ItemView {
    constructor(leaf, plugin) {
      super(leaf);
      this.plugin = plugin;
      this.index = null;
      this.selected = null;   // 当前子图的根
      this.focused = null;    // 详情卡显示的节点
      this.statusTimer = null; // 提示条的自动熄灭计时器
      this.hiddenTypes = new Set();
      this.graphMode = "structure";
      this.timelineYear = "";
      this.backStack = [];
      this.forwardStack = [];
      this.showGraphLegend = false;
      this.searchQ = "";
      this.sub = null;
      this.simNodes = [];
      this.simEdges = [];
      this.simById = new Map();
      this.posCache = new Map();
      this.alpha = 0;
      this.k = 1;
      this.tx = 0;
      this.ty = 0;
      this.hoverSim = null;
      this.dragSim = null;
      this.panStart = null;
      this.rafId = 0;
      this.reindexing = false;
      // 编辑模式状态
      this.editMode = false;
      this.linkSource = null;    // 已点选的连线源(sim node)
      this.mouseX = 0;           // 连线预览端点(canvas 坐标)
      this.mouseY = 0;
      this.selEdge = null;       // 选中的边(sim edge)
      this.menuEl = null;        // 鼠标旁的类型工具栏
      this.dragPath = null;      // 树里正在被拖动的论文(path)
      this.menuCleanup = null;   // 当前菜单挂在 document 上的监听清理函数
    }

    getViewType() { return VIEW_TYPE; }
    getDisplayText() { return "Pinakes 关系图谱"; }
    getIcon() { return "network"; }

    async onOpen() {

      const root = this.contentEl;
      root.empty();
      root.addClass("pnx");
      root.addClass("pnx-graph");

      const top = root.createDiv({ cls: "pnx-top" });
      const history = top.createDiv({ cls: "pnx-graph-history", attr: { role: "group", "aria-label": "图谱导航" } });
      mkBtn(history, PINAKES_ICON_ID, "返回首页", () => this.plugin.activateHome());
      this.backButton = mkBtn(history, "chevron-left", "图谱后退", () => this.navigateGraph(-1));
      this.forwardButton = mkBtn(history, "chevron-right", "图谱前进", () => this.navigateGraph(1));
      const location = top.createDiv({ cls: "pnx-graph-location" });
      this.graphScope = directionPicker(location, { domains: [], other: [], byPath: new Map(), byDomain: new Map() }, {
        label: "图谱范围", includeDomains: true, emptyLabel: "全部研究", resetLabel: "全部研究",
        onChange: path => {
          const target = path || this.index?.root?.path;
          if (target && (target !== this.selected || this.overviewOnly)) this.selectNode(target);
        },
      });
      this.crumbsEl = location.createDiv({ cls: "pnx-crumbs" });
      const modes = top.createDiv({ cls: "pnx-graph-modes", attr: { role: "group", "aria-label": "图谱视角" } });
      this.graphModeIndicator = attachSegmentedIndicator(modes);
      this.graphModeButtons = new Map(GRAPH_VIEWS.map(([mode, label]) => {
        const button = modes.createEl("button", { text: label, attr: { type: "button" } });
        button.addEventListener("click", () => this.changeGraphMode(mode));
        return [mode, button];
      }));
      this.updateGraphModes();
      const actions = top.createDiv({ cls: "pnx-actions" });
      this.btnEdit = mkBtn(actions, "pencil", "编辑关系", () => this.setEditMode(!this.editMode));
      this.btnEdit.setAttribute("aria-pressed", "false");
      mkBtn(actions, "maximize", "适配视图", async () => {
        try {
          await this.reindexAndRender();
          this.fitView();
        } catch (error) { new Notice(error.message); }
      });
      const options = actions.createEl("details", { cls: "pnx-graph-options" });
      const optionsTrigger = options.createEl("summary", { cls: "pnx-btn clickable-icon", attr: { "aria-label": "图谱选项", title: "图谱选项" } });
      setIcon(optionsTrigger, "sliders-horizontal");
      this.graphOptionsEl = options.createDiv({ cls: "pnx-graph-options-panel" });
      options.addEventListener("toggle", () => { if (options.open) this.renderGraphOptions(); });
      options.addEventListener("focusout", event => {
        if (event.relatedTarget && !options.contains(event.relatedTarget)) options.open = false;
      });
      options.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !options.open) return;
        event.preventDefault();
        event.stopPropagation();
        optionsTrigger.focus();
        options.open = false;
      });

      // ---- 左树 ----
      this.yearBar = root.createDiv({ cls: "pnx-graph-year-bar" });
      this.yearBar.hide();
      const body = root.createDiv({ cls: "pnx-body" });
      this.directoryEl = body.createEl("aside", { cls: "pnx-side", attr: { "aria-label": "研究目录" } });
      const directoryBar = this.directoryEl.createDiv({ cls: "pnx-directory-bar" });
      this.directoryCurrent = directoryBar.createEl("button", { cls: "pnx-directory-current", attr: {
        type: "button", "aria-expanded": "false",
      } });
      this.directoryDot = this.directoryCurrent.createSpan({ cls: "pnx-dot", attr: { "aria-hidden": "true" } });
      this.directoryName = this.directoryCurrent.createSpan({ cls: "pnx-directory-name" });
      const directoryMore = this.directoryCurrent.createSpan({ cls: "pnx-directory-arrow", attr: { "aria-hidden": "true" } });
      setIcon(directoryMore, "chevron-right");
      this.directoryFold = directoryBar.createEl("button", { cls: "pnx-fold-toggle", attr: { type: "button" } });
      this.directoryFold.addEventListener("click", () => this.setDirectoryFold(!this.directoryFolded));
      this.directoryPanel = this.directoryEl.createDiv({ cls: "pnx-directory-panel" });
      this.directoryPanel.hide();
      this.searchEl = this.directoryPanel.createEl("input", { cls: "pnx-search", type: "search", placeholder: "搜索论文或分类", attr: { "aria-label": "搜索论文或分类" } });
      this.searchEl.addEventListener("input", () => {
        this.searchQ = this.searchEl.value;
        this.renderTree();
      });
      this.treeEl = this.directoryPanel.createDiv({ cls: "pnx-tree" });
      this.directoryCurrent.addEventListener("pointerenter", event => {
        if (event.pointerType !== "touch") this.openDirectory();
      });
      this.directoryCurrent.addEventListener("click", () => {
        this.openDirectory();
        if (this.directoryOpen) this.searchEl.focus();
      });
      const dismiss = event => {
        if (!this.directoryEl.contains(event.relatedTarget) && !this.dragPath) this.closeDirectory();
      };
      this.directoryEl.addEventListener("pointerleave", event => {
        if (!this.directoryPanel.contains(this.directoryEl.ownerDocument.activeElement)) dismiss(event);
      });
      this.directoryEl.addEventListener("focusout", event => {
        if (event.relatedTarget && !this.directoryEl.matches?.(":hover")) dismiss(event);
      });
      this.directoryEl.addEventListener("keydown", event => {
        if (event.key !== "Escape" || !this.directoryOpen) return;
        event.stopPropagation();
        this.closeDirectory(true);
      });
      this.setDirectoryFold(false);

      // ---- 画布 ----
      const stage = body.createDiv({ cls: "pnx-stage" });
      this.stageEl = stage;
      stage.addEventListener("pointerdown", () => this.closeDirectory());
      bindPdfDrop(stage, files => this.openAddPaper({ files }), { onError: error => new Notice(error.message) });
      this.canvas = stage.createEl("canvas", { attr: { tabindex: "0", "aria-label": "关系图谱画布" } });
      this.canvas.addEventListener("keydown", event => {
        if (event.key === " ") { event.preventDefault(); this.spacePan = true; }
        if (event.key === "Escape" && !this.linkSource && !this.selEdge) {
          event.preventDefault();
          if (this.backStack.length) this.navigateGraph(-1);
          else {
            const parent = this.index?.nodes.get(this.selected)?.parent;
            if (parent) this.selectNode(parent);
          }
        }
      });
      this.canvas.addEventListener("keyup", event => { if (event.key === " ") this.spacePan = false; });
      this.canvas.addEventListener("blur", () => { this.spacePan = false; });
      this.ctx = this.canvas.getContext("2d");
      this.legendEl = stage.createDiv({ cls: "pnx-legend" });
      this.graphCount = stage.createDiv({ cls: "pnx-graph-count", attr: { role: "status" } });
      this.graphEmpty = stage.createDiv({ cls: "pnx-graph-empty" });
      this.graphEmpty.hide();
      this.cardEl = stage.createDiv({ cls: "pnx-card" });
      const cardBar = this.cardEl.createDiv({ cls: "pnx-graph-card-bar" });
      this.cardHeadEl = cardBar.createDiv({ cls: "pnx-card-head", attr: { "aria-label": "拖动移动卡片(双击回到默认位置)" } });
      this.cardHeadEl.createSpan({ cls: "pnx-card-grip-mark", text: "＝", attr: { "aria-hidden": "true" } });
      this.cardFoldTitle = cardBar.createSpan({ cls: "pnx-card-fold-title" });
      this.cardFold = cardBar.createEl("button", { cls: "pnx-fold-toggle pnx-card-fold", attr: { type: "button" } });
      this.cardFold.addEventListener("click", () => {
        this.setGraphCardFold(!this.cardFolded);
        this.centerOn(this.focused);
      });
      this.setGraphCardFold(false);
      this.cardBodyEl = this.cardEl.createDiv({ cls: "pnx-card-body" });
      this.cardActionsEl = this.cardEl.createDiv({ cls: "pnx-card-acts" });
      this.wireCardMove();
      this.wireCardResize();
      this.applyGraphCardFrame(this.plugin.settings.cardPos, this.plugin.settings.cardSize);
      this.tipEl = stage.createDiv({ cls: "pnx-tip" });
      this.statusEl = stage.createDiv({ cls: "pnx-status" });
      const ask = stage.createEl("button", { cls: "pnx-graph-ai", attr: { type: "button", title: "打开 AI 对话" } });
      setIcon(ask.createSpan({ attr: { "aria-hidden": "true" } }), "message-square");
      ask.createSpan({ text: "问 AI" });
      ask.addEventListener("click", async () => {
        this.plugin.setAiContext(this.plugin.contextFromLeaf(this.leaf) || GENERAL, this.leaf);
        try { await this.plugin.revealAiChat(); }
        catch (error) { new Notice(error.message); }
      });
      this.emptyEl = stage.createDiv({ cls: "pnx-empty" });
      this.emptyEl.setText("选择一个研究方向或论文");
      this.emptyEl.hide();
      this.legendEl.hide();
      this.cardEl.removeClass("is-shown");

      this.ro = new ResizeObserver(() => this.resizeCanvas());
      this.ro.observe(stage);
      this.wireCanvas();
      this.readThemeColors();

      await this.reindex();
      if (this.index && this.index.root) {
        await this.adoptUnknownReadings();
        this.renderTree();
        this.renderCrumbs();
        this.selectNode(this.selected, { history: false });
        this.fitView();
      }

      this.registerEvent(this.app.workspace.on("css-change", () => {
        this.readThemeColors();
        this.bgGrad = null;
        this.requestDraw();
      }));
      // 跟随:打开/切到某篇笔记 → 图谱跳到它。
      // 只听 file-open 不够(切到已开着的标签页不触发),所以还听 active-leaf-change;
      // 但**必须判断焦点落在哪种视图上**——点一下图谱画布也会触发 leaf-change,
      // 那时 getActiveFile() 给的是"上一个笔记",照它跳会让图莫名其妙重路由
      // (而且正在连线时会把连线源清掉)。所以只有 markdown 视图才跟随。
      this.registerEvent(this.app.workspace.on("file-open", (file) => this.onFileOpen(file)));
      this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
        const view = leaf && leaf.view;
        if (!view || view.getViewType() !== "markdown") return;
        if (view.file) this.onFileOpen(view.file);
      }));
    }

    async onClose() {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
      this.endScopeMotion();
      if (this.statusTimer) { window.clearTimeout(this.statusTimer); this.statusTimer = null; }
      this.closeMenu();
      this.graphModeIndicator?.dispose();
      if (this.ro) { this.ro.disconnect(); this.ro = null; }
      if (this.canvas) { this.canvas.width = 0; this.canvas.height = 0; }
      this.bgGrad = null;
      this.simNodes = [];
      this.simEdges = [];
      this.simById.clear();
      this.posCache.clear();
      this.sub = null;
      this.timelineColumns = [];
      this.hoverSim = null;
      this.hoverEdge = null;
      this.dragSim = null;
      this.panStart = null;
      this.linkSource = null;
      this.selEdge = null;
      this.directions = null;
      this.neighborCache = null;
      this.cardRecords = null;
      this.ctx = null;
      this.index = null;
      this.contentEl.empty();
    }

    /* ---------- 数据 ---------- */

    async reindex(snapshot) {
      if (this.reindexPromise) return this.reindexPromise;
      this.reindexPromise = (async () => {
        const state = snapshot || await libraryService(this.plugin).snapshot({ reuseRecords: true });
        this.schema = state.schema;
        this.index = state.index;
        this.cardRecords = new Map(state.records.filter(record => state.index.nodes.get(record.path)?.kind === "paper")
          .map(record => [record.path, record.content]));
        this.directions = directionCatalog(libraryService(this.plugin), state);
        await this.readPaletteAsync();
        for (const item of [...this.directions.domains, ...this.directions.directions]) {
          const node = this.index.nodes.get(item.path);
          if (node) item.color = this.nodeColor(node);
        }
        this.graphScope?.setCatalog(this.directions);
        if (!this.index.root) {
          if (state.records.length) new Notice("找不到研究库入口，请在设置中选择根笔记。" );
          return;
        }
        if (!this.selected || !this.index.nodes.has(this.selected)) {
          this.selected = this.index.root.path;
          this.overviewOnly = this.index.nodes.size > 600;
          this.focused = this.selected;
        }
        if (this.focused && !this.index.nodes.has(this.focused)) this.focused = this.selected;
      })();
      try { await this.reindexPromise; }
      finally { this.reindexPromise = null; }
    }

    async reindexAndRender(state) {
      await this.reindex(state);
      if (!this.index || !this.index.root) return;
      this.renderTree();
      this.selectNode(this.selected, { keepFocus: true, keepView: true });
    }

    async readPaletteAsync() {
      this.palette = await readDirectionPalette(this.app.vault);
    }

    /** 重命名方向/索引后,把 graph.json 里对应的配色 query 一起改名,否则那个方向掉回灰色。 */
    async renameGraphColorQuery(oldQueryPart, newQueryPart) {
      try {
        const gp = this.app.vault.configDir + "/graph.json";
        const raw = await this.app.vault.adapter.read(gp);
        const graph = JSON.parse(raw);
        let hit = 0;
        for (const g of graph.colorGroups || []) {
          const q = g.query || "";
          if (q.includes(`path:"${oldQueryPart}"`)) {
            g.query = q.replace(`path:"${oldQueryPart}"`, `path:"${newQueryPart}"`);
            hit++;
          }
        }
        if (hit) await this.app.vault.adapter.write(gp, JSON.stringify(graph, null, 2) + "\n");
        return hit;
      } catch (e) {
        return 0;
      }
    }

    /** 节点颜色跟着路径走(重命名/移动后改 key,不然颜色会丢;删除传 null = 清掉)。
     *  精确匹配节点本身,前缀匹配整个子树(文件夹搬走时,里面的 key 一起改)。 */
    async rekeyNodeColors(oldPath, newPath) {
      const colors = this.plugin.settings.nodeColors || {};
      let hit = 0;
      for (const k of Object.keys(colors)) {
        let nk = null;
        if (k === oldPath) nk = newPath;
        else if (k.startsWith(oldPath + "/")) nk = newPath === null ? null : newPath + k.slice(oldPath.length);
        if (nk === null) { delete colors[k]; hit++; }
        else if (nk !== k) { colors[nk] = colors[k]; delete colors[k]; hit++; }
      }
      if (hit) await this.plugin.saveData(this.plugin.settings);
      return hit;
    }

    readThemeColors() {
      const dark = document.body.classList?.contains("theme-dark");
      const cs = getComputedStyle(document.body);
      const viewCs = this.contentEl ? getComputedStyle(this.contentEl) : cs;
      this.theme = {
        bg: cs.getPropertyValue("--background-primary").trim() || (dark ? "#202020" : "#ffffff"),
        text: cs.getPropertyValue("--text-normal").trim() || (dark ? "#dddddd" : "#222222"),
        faint: cs.getPropertyValue("--text-faint").trim() || "#888888",
        accent: viewCs.getPropertyValue("--pnx-accent").trim() || (dark ? "#91bea2" : "#456b55"),
      };
    }

    nodeColor(node) {
      if (node.path === (this.index && this.index.root && this.index.root.path)) return this.theme.accent;
      return colorForNode(node, this.index, this.plugin.settings, this.palette);
    }

    /** 这个节点的显示色是继承来的还是自己配的(颜色菜单的提示语用)。 */
    nodeColorSource(node) {
      for (let n = node; n; n = n.parent ? this.index.nodes.get(n.parent) : null) {
        const custom = (this.plugin.settings.nodeColors || {})[n.path];
        if (custom) return { hex: custom, own: n.path === node.path,
          from: n.path === node.path ? null : n };
      }
      return null;
    }
    isIndexNode(node) { return isContainerNode(node, this.schema || DEFAULT_SCHEMA); }

    /** 节点的进度轴(schema 的 status_field 驱动,不再看路径):
     *  - reading → 论文的阅读状态(readStates + 自定义),字段 reading
     *  - stage   → 想法的进度档(IDEA_STAGES),字段 stage
     *  - 其他/未登记 kind → null(没有状态行,如专题页) */
    statusAxis(node) {
      const f = node && node.statusField;
      if (f === STAGE_FIELD) {
        return { field: STAGE_FIELD, label: "阶段", states: IDEA_STAGES,
          value: node.stage, dim: DEFAULT_IDEA_STAGE };
      }
      if (f === "reading") {
        return { field: "reading", label: "阅读", states: this.readingStates(),
          value: node.reading, dim: READING_UNREAD };
      }
      return null;
    }

    /** 「方向分组树」的顶层目录(papers/)。来源:schema 里 member_kind = paper 的
     *  容器 kind 的 root_dir —— 论文库、待归档分区都长在它下面。
     *  拖动换方向、移动菜单、新建方向/论文 stub 只对这棵树开放。 */
    paperRoot() {
      const sc = this.schema || DEFAULT_SCHEMA;
      for (const spec of Object.values(sc.kinds || {})) {
        if (spec.member_kind === "paper" && spec.root_dir) return spec.root_dir;
      }
      return "papers";
    }

    /** 节点是否长在方向分组树里(papers/…)。 */
    inPaperRoot(path) {
      const r = this.paperRoot();
      return typeof path === "string" && path.startsWith(r + "/");
    }

    /** 待归档分区目录(papers/_unfiled/):唯一一个非方向分区,与方向互斥。 */
    unfiledDir() {
      return `${this.paperRoot()}/${UNFILED_DIR}`;
    }

    /* ---------- 阅读状态 / 标签:词表 + 配色(存在插件 data.json) ---------- */

    /** 内置三个 + 用户自定义(自定义可覆盖内置的 label/color) */
    readingStates() {
      const merged = READING_DEFAULTS.map((s) => ({ ...s }));
      for (const s of this.plugin.settings.readingStates || []) {
        if (!s || !s.key) continue;
        const i = merged.findIndex((m) => m.key === s.key);
        if (i >= 0) merged[i] = { ...merged[i], ...s };
        else merged.push({ color: CHIP_PALETTE[merged.length % CHIP_PALETTE.length], alpha: 1, ...s });
      }
      return merged;
    }
    /** 库里出现过但没登记过的 reading 值:自动收编,免得标了却看不见 */
    async adoptUnknownReadings() {
      if (!this.index) return;
      if (!Array.isArray(this.plugin.settings.readingStates)) this.plugin.settings.readingStates = [];
      const known = new Set(this.readingStates().map((s) => s.key));
      const found = new Set();
      for (const n of this.index.nodes.values()) {
        if (n.reading && !known.has(n.reading)) found.add(n.reading);
      }
      if (!found.size) return;
      for (const key of found) {
        this.plugin.settings.readingStates.push({
          key, label: key,
          color: CHIP_PALETTE[this.plugin.settings.readingStates.length % CHIP_PALETTE.length],
        });
      }
      await this.plugin.saveData(this.plugin.settings);
    }

    /* ---------- 选择与子图 ---------- */

    selectNode(path, opts = {}) {   // opts.keepView / opts.keepFocus(见下)
      if (!this.index || !this.index.root) return;
      const node = this.index.nodes.get(path);
      if (!node) return;
      if (opts.history !== false && this.selected && (this.selected !== path || this.overviewOnly)) {
        this.captureNavigation();
        if (!opts.keepView) this.beginScopeMotion(path, this.index.nodes.get(this.selected)?.parent === path || path === this.index.root.path);
      }
      if (opts.animateLayout) this.endScopeMotion();
      if (this.selected !== path && opts.history !== false) this.timelineYear = "";
      if (opts.history !== false && !opts.keepView) this.overviewOnly = false;
      this.selected = path;
      if (!opts.keepFocus || !this.focused || !this.index.nodes.has(this.focused)) this.focused = path;
      // 画布 = **选中节点的连接子图**:点谁,谁就是中心;索引 = 整棵子树,论文 = ego 图。
      // 目录、范围选择、面包屑和画布入口使用同一套子图语义。
      // 与选中没有任何连接(层级/关系/归属/正文链接)的节点不上画布。
      // 共享节点沿用 posCache 旧坐标,切视图不整体重排;开局选中根,所以整库都在。
      this.sub = this.currentSubGraph(path);
      this.savePosCache();
      this.initSim(opts.animateLayout);
      this.renderTree();
      this.renderCrumbs();
      this.renderLegend();
      this.renderCard(this.index.nodes.get(this.focused));
      if (!opts.keepView) this.centerOn(path);
      this.emptyEl.hide();
      this.updateNavigationControls();
      this.requestDraw();
      this.plugin.trackAiLeaf(this.leaf, false);
    }

    currentSubGraph(path) {
      const mode = this.graphMode;
      const overview = mode === "structure" && this.overviewOnly && path === this.index.root.path;
      const raw = computeSubGraph(this.index, path, { overview, includeExternal: mode === "structure" });
      const selected = this.index.nodes.get(path);
      if (mode === "timeline" && !this.timelineYear) {
        const years = raw.nodes.filter(node => node.kind === "paper" && /^\d{4}$/.test(String(node.year)));
        const current = selected.kind === "paper" ? selected.year : null;
        this.timelineYear = String(current || Math.max(0, ...years.map(node => Number(node.year))) || "");
      }
      const graph = graphPerspective(this.index, raw, mode, REL_KEYS, 220, this.timelineYear);
      const hidden = graph.omitted || 0;
      const scope = selected.kind === "direction" ? "本方向" : selected.kind === "paper" ? "一跳邻域" : "";
      this.graphCount?.setText(graph.noRelations ? "" : mode === "relations"
        ? `${scope}关系图 · 展示 ${graph.nodes.length} 篇`
        : mode === "timeline" && graph.paperCount ? `显示 ${graph.nodes.length} / ${graph.paperCount} 篇`
        : overview ? "研究目录 · 选择方向查看论文" : hidden ? `显示 ${graph.nodes.length} 个节点 · 其余 ${hidden} 个可从目录查看` : "");
      this.renderGraphContext(graph, mode);
      return graph;
    }

    openScopedPapers(year = "") {
      const node = this.index.nodes.get(this.selected);
      const scope = node?.kind === "paper" ? node.parent : node?.path;
      return this.plugin.activateLibrary("papers", { year, scope:
        this.directions?.byPath.has(scope) || this.directions?.byDomain.has(scope) ? scope : "" });
    }

    updateGraphModes() {
      for (const [mode, button] of this.graphModeButtons || []) {
        button.toggleClass("is-on", mode === this.graphMode);
        button.setAttribute("aria-pressed", String(mode === this.graphMode));
      }
      this.graphModeIndicator?.sync();
    }

    changeGraphMode(mode) {
      if (mode === this.graphMode || !this.selected) return;
      this.captureNavigation();
      this.graphMode = mode;
      this.updateGraphModes();
      this.selectNode(this.selected, { keepView: true, keepFocus: true, history: false, animateLayout: true });
      this.fitView();
    }

    renderGraphOptions() {
      const panel = this.graphOptionsEl;
      panel.empty();
      const section = (label, options) => {
        const group = panel.createDiv({ cls: "pnx-graph-option-group", attr: { role: "group", "aria-label": label } });
        if (options.length > 1) group.createDiv({ cls: "pnx-graph-option-label", text: label });
        for (const [text, checked, action, color] of options) {
          const button = group.createEl("button", { attr: { type: "button", "aria-label": text, "aria-pressed": String(checked) } });
          if (color) button.createSpan({ cls: "pnx-swatch", attr: { "aria-hidden": "true" } }).style.backgroundColor = color;
          button.createSpan({ text });
          button.addEventListener("click", () => {
            action();
            this.renderGraphOptions();
            Array.from(panel.querySelectorAll("button")).find(item => item.getAttribute("aria-label") === text)?.focus();
          });
        }
      };
      section("显示", [
        ["图例", this.showGraphLegend, () => { this.showGraphLegend = !this.showGraphLegend; this.renderLegend(); }],
      ]);
      section("论文关系", REL_KEYS.map(type => [REL_META[type].label, !this.hiddenTypes.has(type),
        () => this.toggleGraphEdge(type), REL_META[type].color]));
    }

    toggleGraphEdge(type) {
      if (!REL_KEYS.includes(type)) return;
      if (this.hiddenTypes.has(type)) this.hiddenTypes.delete(type);
      else this.hiddenTypes.add(type);
      this.neighborCache?.clear();
      this.renderLegend();
      this.requestDraw();
    }

    renderGraphContext(graph, mode) {
      this.yearBar.empty();
      this.graphEmpty.empty();
      this.yearBar.toggle(Boolean(graph.years?.length));
      const empty = graph.noRelations || (mode === "timeline" && !graph.paperCount);
      this.graphEmpty.toggle(empty);
      this.stageEl.toggleClass("has-graph-empty", empty);
      if (graph.years?.length) {
        const groups = this.yearBar.createDiv({ cls: "pnx-graph-years", attr: { role: "group", "aria-label": "按年份浏览" } });
        for (const { year, count } of graph.years) {
          const label = year === "unknown" ? "年份待补" : year;
          const button = groups.createEl("button", { attr: { type: "button", "aria-pressed": String(this.timelineYear === year), "data-year": year } });
          button.createEl("b", { text: label });
          button.createSpan({ text: `${count} 篇` });
          button.addEventListener("click", () => {
            this.timelineYear = year;
            this.refreshSubGraph();
            this.fitView();
            Array.from(this.yearBar.querySelectorAll("button")).find(item => item.getAttribute("data-year") === year)?.focus();
          });
        }
        const active = [...groups.querySelectorAll("button")].find(button => button.getAttribute("data-year") === this.timelineYear);
        active?.scrollIntoView?.({ block: "nearest", inline: "center" });
        if (this.timelineYear && this.timelineYear !== "unknown" && graph.years.some(item => item.year === this.timelineYear)) {
          this.yearBar.createEl("button", { cls: "pnx-graph-year-all", text: "查看该年论文", attr: { type: "button" } })
            .addEventListener("click", () => this.openScopedPapers(this.timelineYear));
        }
      }
      if (!graph.noRelations && (mode !== "timeline" || graph.paperCount)) return;
      const inner = this.graphEmpty.createDiv();
      setIcon(inner.createSpan({ cls: "pnx-transfer-emblem", attr: { "aria-hidden": "true" } }), mode === "timeline" ? "calendar" : "network");
      inner.createEl("h3", { text: graph.paperCount ? "这里还没有论文关系" : "这里还没有收录论文" });
      inner.createEl("p", { text: graph.paperCount
        ? `此范围有 ${graph.paperCount} 篇论文。建立继承、使用、竞争或冲突关系后，可以在这里一起浏览。`
        : "添加论文后，就能从这里浏览对应的研究记录。" });
      const actions = inner.createDiv({ cls: "pnx-graph-empty-actions" });
      if (!graph.paperCount) {
        actions.createEl("button", { text: "添加论文", cls: "mod-cta" }).addEventListener("click", () => this.openAddPaper().catch(error => new Notice(error.message)));
        return;
      }
      actions.createEl("button", { text: "查看论文列表" }).addEventListener("click", () => this.openScopedPapers());
      actions.createEl("button", { text: "添加关系", cls: "mod-cta" }).addEventListener("click", () => {
        const selection = this.index.nodes.get(this.selected);
        if (selection?.kind === "paper") return this.openRelPicker(selection, null);
        const list = [];
        const collect = node => {
          if (node.kind === "paper") list.push({ label: entityLabel(node), value: node.path });
          for (const child of node.children) { const next = this.index.nodes.get(child); if (next) collect(next); }
        };
        if (selection) collect(selection);
        new PickModal(this.app, "选择源论文", list, path => this.openRelPicker(this.index.nodes.get(path), null)).open();
      });
    }

    navigationState() {
      return { path: this.selected, focus: this.focused, mode: this.graphMode, overviewOnly: this.overviewOnly, year: this.timelineYear, k: this.k, tx: this.tx, ty: this.ty };
    }

    updateNavigationControls() {
      this.backButton?.setAttribute("aria-disabled", String(!this.backStack.length));
      this.forwardButton?.setAttribute("aria-disabled", String(!this.forwardStack.length));
    }

    captureNavigation() {
      if (!this.selected) return;
      this.backStack.push(this.navigationState());
      if (this.backStack.length > 40) this.backStack.shift();
      this.forwardStack.length = 0;
    }

    navigateGraph(step) {
      const source = step < 0 ? this.backStack : this.forwardStack;
      const target = step < 0 ? this.forwardStack : this.backStack;
      while (source.length) {
        const item = source.pop();
        if (!this.index?.nodes.has(item.path)) continue;
        target.push(this.navigationState());
        if (item.path !== this.selected || item.overviewOnly !== this.overviewOnly)
          this.beginScopeMotion(item.path, step < 0);
        this.graphMode = item.mode;
        this.overviewOnly = item.overviewOnly;
        this.timelineYear = item.year || "";
        this.updateGraphModes();
        this.focused = item.focus;
        this.k = item.k; this.tx = item.tx; this.ty = item.ty;
        this.selectNode(item.path, { history: false, keepFocus: true, keepView: true });
        break;
      }
      this.updateNavigationControls();
    }

    savePosCache() {
      if (!this.simNodes || this.timelineColumns?.length) return;
      for (const n of this.simNodes) this.posCache.set(n.id, { x: n.x, y: n.y });
    }

    /**
     * 跟随当前笔记:图谱自动跳到这篇的子图。**没有开关,一直生效**(2026-10 用户确认:
     * "默认进局部图完全没问题")。三种情况不跟随:不是库内笔记、已经在看它、
     * 或者用户正在连线/选边——那时重路由会把连线源清掉,手感直接坏掉。
     */
    onFileOpen(file) {
      if (!file || !(file instanceof TFile) || file.extension !== "md") return;
      if (!this.index || !this.index.root) return;
      if (!this.index.nodes.has(file.path)) return;   // 看板/模板/AGENTS 这类不进树的文件,跳过
      if (file.path === this.selected) return;
      if (this.linkSource || this.selEdge || this.dragSim) return;   // 编辑中:别打断
      this.selectNode(file.path);
    }

    setFoldButton(button, folded, label) {
      button.setText(folded ? "+" : "−");
      button.setAttribute("aria-expanded", String(!folded));
      button.setAttribute("aria-label", (folded ? "展开" : "收起") + label);
      button.setAttribute("title", (folded ? "展开" : "收起") + label);
    }

    setGraphCardFold(folded) {
      this.cardFolded = folded;
      this.cardEl.toggleClass("is-collapsed", folded);
      this.setFoldButton(this.cardFold, folded, "论文卡片");
      this.clampGraphCardPosition();
    }

    setDirectoryFold(folded) {
      this.directoryFolded = folded;
      this.directoryCurrent.toggle(!folded);
      this.setFoldButton(this.directoryFold, folded, "研究目录");
      if (folded) this.closeDirectory();
    }

    openDirectory() {
      if (!this.index?.root || this.directoryFolded || this.directoryOpen) return;
      this.directoryOpen = true;
      this.directoryCurrent.setAttribute("aria-expanded", "true");
      this.directoryPanel.show();
      this.renderTree();
    }

    closeDirectory(returnFocus = false) {
      if (!this.directoryOpen) return;
      this.directoryOpen = false;
      this.directoryCurrent.setAttribute("aria-expanded", "false");
      this.directoryPanel.hide();
      this.treeEl.empty();
      this.directoryColumns = [];
      this.directoryStart = null;
      this.searchEl.value = this.searchQ = "";
      if (returnFocus) this.directoryCurrent.focus();
    }

    directoryLabel(node) {
      const group = this.directions?.byPath.get(node.path) || this.directions?.byDomain.get(node.path);
      return group?.label || (node.kind === "paper" ? paperDisplayTitle(entityLabel(node)) : entityLabel(node));
    }

    renderTree() {
      const current = this.index?.nodes.get(this.focused || this.selected) || this.index?.root;
      if (!current) return;
      const label = this.directoryLabel(current);
      this.directoryName.setText(label);
      this.directoryCurrent.setAttribute("title", label);
      this.directoryDot.style.backgroundColor = this.nodeColor(current);
      if (!this.directoryOpen) return;
      this.treeEl.empty();
      this.directoryColumns = [];
      const terms = this.searchQ.trim().toLowerCase().split(/\s+/u).filter(Boolean);
      if (terms.length) {
        const matches = [...this.index.nodes.values()].filter(node => {
          const text = [node.basename, this.directoryLabel(node), ...(node.authors || []), ...(node.tags || [])].join(" ").toLowerCase();
          return terms.every(term => text.includes(term));
        });
        const results = this.treeEl.createDiv({ cls: "pnx-directory-column pnx-directory-search-results" });
        if (!matches.length) results.createDiv({ cls: "pnx-graph-tree-empty", text: "没有匹配的论文或分类" });
        for (const node of matches) this.renderDirectoryRow(results, node);
        return;
      }
      const start = this.index.nodes.get(this.directoryStart) ||
        (current.children.length ? current : this.index.nodes.get(current.parent)) || this.index.root;
      this.renderDirectoryColumn(start, 0);
    }

    renderDirectoryColumn(node, depth, trigger, focus = false) {
      const previous = this.directoryColumns[depth];
      if (previous?.path === node.path) {
        if (focus) previous.element.querySelector("button")?.focus();
        return;
      }
      this.trimDirectory(depth);
      const element = this.treeEl.createDiv({ cls: "pnx-directory-column", attr: { role: "group", "aria-label": this.directoryLabel(node) } });
      this.directoryColumns.push({ path: node.path, element, trigger });
      trigger?.setAttribute("aria-expanded", "true");
      const header = element.createDiv({ cls: "pnx-directory-level" });
      if (depth === 0 && node.parent) {
        const parent = this.index.nodes.get(node.parent);
        if (parent) {
          const back = header.createEl("button", { attr: { type: "button", "aria-label": "上一级：" + this.directoryLabel(parent) } });
          setIcon(back, "chevron-left");
          back.addEventListener("click", () => {
            this.directoryStart = parent.path;
            this.renderTree();
            this.treeEl.querySelector("button")?.focus();
          });
        }
      }
      header.createEl("button", { text: this.directoryLabel(node), cls: "pnx-directory-level-name", attr: { type: "button" } })
        .addEventListener("click", () => { this.closeDirectory(true); this.selectNode(node.path); });
      for (const path of node.children) {
        const child = this.index.nodes.get(path);
        if (child) this.renderDirectoryRow(element, child, depth);
      }
      if (!node.children.length) element.createDiv({ cls: "pnx-graph-tree-empty", text: "此目录暂无条目" });
      if (focus) element.querySelector("button")?.focus();
    }

    trimDirectory(from) {
      for (const column of this.directoryColumns.splice(from)) {
        column.trigger?.setAttribute("aria-expanded", "false");
        column.element.remove();
      }
    }

    renderDirectoryRow(parent, node, depth) {
      const row = parent.createDiv({ cls: "pnx-row", attr: { "data-path": node.path } });
      row.toggleClass("is-selected", node.path === this.focused);
      const dot = row.createSpan({ cls: "pnx-dot" + (this.isIndexNode(node) ? " is-group" : ""), attr: { "aria-hidden": "true" } });
      dot.style.backgroundColor = this.nodeColor(node);
      const title = this.directoryLabel(node);
      const label = row.createEl("button", { cls: "pnx-label", text: title, attr: {
        type: "button", title, "aria-current": String(node.path === this.focused),
      } });
      const group = this.directions?.byPath.get(node.path) || this.directions?.byDomain.get(node.path);
      if (this.isIndexNode(node)) row.createSpan({ cls: "pnx-count", text: String(group?.count ?? node.descCount) });
      else {
        const axis = this.statusAxis(node);
        if (axis) {
          const status = axis.states.find((x) => x.key === axis.value);
          if (status) row.createSpan({ cls: "pnx-badge", text: status.label }).style.color = status.color;
        }
      }
      if (node.resourceOk === false) row.createSpan({ cls: "pnx-badge pnx-badge-error", text: "!", attr: { title: node.resourceError || "资源不可达" } });
      if (depth !== undefined && node.children.length) {
        const next = row.createEl("button", { cls: "pnx-directory-next", attr: {
          type: "button", "aria-expanded": "false", "aria-label": "展开 " + title,
        } });
        setIcon(next, "chevron-right");
        const show = focus => this.renderDirectoryColumn(node, depth + 1, next, focus);
        row.addEventListener("pointerenter", event => { if (event.pointerType !== "touch") show(false); });
        row.addEventListener("dragenter", () => {
          if (this.dragPath && depth >= this.directoryDragDepth) show(false);
        });
        next.addEventListener("click", event => { event.stopPropagation(); show(true); });
        label.addEventListener("keydown", event => {
          if (event.key !== "ArrowRight") return;
          event.preventDefault();
          show(true);
        });
      } else if (depth !== undefined) {
        row.addEventListener("pointerenter", event => { if (event.pointerType !== "touch") this.trimDirectory(depth + 1); });
      }
      label.addEventListener("click", () => {
        this.closeDirectory(true);
        if (node.path === this.selected && !this.isIndexNode(node)) this.openNote(node);
        else this.selectNode(node.path);
      });
      if (node.kind === "paper") {
        row.setAttribute("draggable", "true");
        row.addEventListener("dragstart", event => {
          this.dragPath = node.path;
          this.directoryDragDepth = depth ?? -1;
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData("text/plain", title);
        });
        row.addEventListener("dragend", () => { this.dragPath = null; });
      }
      if (this.directions?.byPath.has(node.path)) {
        bindPdfDrop(row, files => this.openAddPaper({ files, directionPath: node.path }), { onError: error => new Notice(error.message) });
        row.addEventListener("dragover", event => {
          if (!this.canMoveTo(node)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          row.addClass("is-drop");
        });
        row.addEventListener("dragleave", () => row.removeClass("is-drop"));
        row.addEventListener("drop", event => {
          row.removeClass("is-drop");
          if (!this.canMoveTo(node)) return;
          event.preventDefault();
          const src = this.dragPath;
          this.dragPath = null;
          setTimeout(() => this.moveGraphPaper(src, node.path), 0);
        });
      }
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this.openNodeMenu(node, { x: e.clientX, y: e.clientY });
      });
    }

    renderCrumbs() {
      this.crumbsEl.empty();
      if (!this.index || !this.selected) return;
      const node = this.index.nodes.get(this.selected);
      if (!node) return;
      let scope = node;
      while (scope && !this.directions?.byPath.has(scope.path) && !this.directions?.byDomain.has(scope.path)) {
        scope = this.index.nodes.get(scope.parent);
      }
      this.graphScope.value = scope?.path || "";
      if (node === scope || node === this.index.root) return;
      const parent = this.index.nodes.get(node.parent);
      if (parent && parent !== scope && parent !== this.index.root) {
        const title = entityLabel(parent);
        this.crumbsEl.createEl("button", { cls: "pnx-crumb", text: title, attr: { type: "button", title } })
          .addEventListener("click", () => this.selectNode(parent.path));
        this.crumbsEl.createSpan({ cls: "pnx-sep", text: "›", attr: { "aria-hidden": "true" } });
      }
      const title = node.kind === "paper" ? paperDisplayTitle(entityLabel(node)) : entityLabel(node);
      this.crumbsEl.createSpan({ cls: "pnx-crumb is-current", text: title, attr: { title, "aria-current": "location" } });
    }

    /* ---------- 图例 / 详情卡 ---------- */

    renderLegend() {
      this.legendEl.empty();
      if (!this.showGraphLegend || !this.sub || !this.sub.edges.length) { this.legendEl.hide(); return; }
      const counts = new Map();
      for (const e of this.sub.edges) counts.set(e.type, (counts.get(e.type) || 0) + 1);
      const structTypes = [HIER_TYPE, PLAIN_TYPE, ATTR_TYPE].filter((t) => counts.has(t));
      const relTypes = REL_KEYS.filter((t) => counts.has(t));
      if (!structTypes.length && !relTypes.length) { this.legendEl.hide(); return; }

      const addRow = (type, label, color) => {
        const togglable = REL_KEYS.includes(type);
        const row = this.legendEl.createDiv({ cls: "pnx-legend-row" + (this.hiddenTypes.has(type) ? " is-off" : "") +
          (togglable ? " is-interactive" : "") });
        const sw = row.createDiv({ cls: "pnx-swatch" });
        sw.style.backgroundColor = color;
        row.createDiv({ cls: "pnx-legend-name" }).setText(label);
        row.createDiv({ cls: "pnx-legend-num" }).setText(String(counts.get(type)));
        if (togglable) row.addEventListener("click", () => this.toggleGraphEdge(type));
      };
      structTypes.forEach((t, i) => {
        if (i > 0) this.legendEl.createDiv({ cls: "pnx-legend-sep" });
        addRow(t, t === HIER_TYPE ? "hierarchy" : t === PLAIN_TYPE ? "plain link" : "attribution",
          t === HIER_TYPE ? HIER_COLOR : t === PLAIN_TYPE ? PLAIN_COLOR : ATTR_COLOR);
      });
      if (structTypes.length && relTypes.length) this.legendEl.createDiv({ cls: "pnx-legend-sep" });
      relTypes.forEach((t) => addRow(t, REL_META[t].label, REL_META[t].color));
      this.legendEl.show();
    }

    renderCard(node) {
      this.cardBodyEl.empty();
      this.cardActionsEl.empty();
      this.cardEl.removeClass("is-shown");
      if (!node || !this.sub || node.kind === "root") return;
      const changedNode = this.cardNodePath !== node.path;
      this.cardNodePath = node.path;
      const paper = node.kind === "paper";
      const rawTitle = entityLabel(node);
      const title = paper ? paperDisplayTitle(rawTitle) : rawTitle;
      this.cardFoldTitle.setText(title);
      this.cardFoldTitle.setAttribute("title", title);
      this.cardBodyEl.createEl("h4", { text: title, attr: { title } });
      if (paper) {
        const publication = paperPublication(node.venue, node.year, rawTitle);
        const byline = paperAuthorByline(node.authors);
        if (publication || byline) {
          const identity = this.cardBodyEl.createDiv({ cls: "pnx-graph-card-identity" });
          if (publication) identity.createSpan({ cls: "pnx-graph-card-venue", text: publication });
          if (byline) identity.createSpan({ cls: "pnx-card-authors", text: byline });
        }
      }
      const record = paper ? this.cardRecords?.get(node.path) : null;
      const overview = record ? paperOverviewExcerpt(browseNoteSnapshot(record).overview) : "";
      const preview = overview || paperOverviewExcerpt(node.summary || "");
      if (preview) this.cardBodyEl.createEl("p", { cls: "pnx-graph-card-intro", text: preview });
      const acts = this.cardActionsEl;
      acts.createEl("button", { text: "聚焦", attr: { type: "button" } }).addEventListener("click", () => {
        if (node.path !== this.selected) this.selectNode(node.path);
        this.fitView();
      });
      acts.createEl("button", { text: paper ? "打开卡片" : "打开笔记", cls: "is-primary", attr: { type: "button" } })
        .addEventListener("click", () => this.openNote(node).catch(error => new Notice(error.message)));
      this.cardEl.addClass("is-shown");
      this.clampGraphCardPosition();
      if (changedNode) animateContent(this.cardBodyEl);
    }

    focusNode(path) {
      const node = this.index.nodes.get(path);
      if (!node) return;
      this.focused = path;
      this.renderCard(node);
      this.renderTree();
      this.centerOn(path);
      this.plugin.trackAiLeaf(this.leaf, false);
    }

    /**
     * 通用浮层(点外部/Esc 关闭)。
     * point: 鼠标位置(client 坐标)——**传了就贴着鼠标放**,不传才居中。
     * 之前所有浮层都居中,右键点在左栏时会弹到画布正中,离鼠标很远。
     */
    openPanel(point) {
      this.closeMenu();
      const menu = this.stageEl.createDiv({ cls: "pnx-menu" });
      this.menuEl = menu;
      const outside = (ev) => { if (!menu.contains(ev.target)) this.closeMenu(); };
      const onKey = (ev) => { if (ev.key === "Escape") this.closeMenu(); };
      this.menuCleanup = () => {
        document.removeEventListener("pointerdown", outside, true);
        document.removeEventListener("keydown", onKey, true);
      };
      setTimeout(() => {
        if (this.menuEl !== menu) return;      // 期间已被关掉或被新菜单替换
        document.addEventListener("pointerdown", outside, true);
        document.addEventListener("keydown", onKey, true);
      }, 0);
      // 贴着鼠标(或以鼠标为锚点居中):clamp 到 stage 内,别跑出可视区
      menu.at = (pt) => {
        const sr = this.stageEl.getBoundingClientRect();
        const mw = menu.offsetWidth, mh = menu.offsetHeight;
        let x, y;
        if (pt && Number.isFinite(pt.x)) {
          x = pt.x - sr.left + 12;
          y = pt.y - sr.top + 12;
        } else {
          x = (sr.width - mw) / 2;
          y = (sr.height - mh) / 2;
        }
        menu.style.left = Math.max(4, Math.min(x, Math.max(sr.width - mw - 4, 4))) + "px";
        menu.style.top = Math.max(4, Math.min(y, Math.max(sr.height - mh - 4, 4))) + "px";
      };
      menu.center = () => menu.at(null);
      return menu;
    }

    /** 节点颜色:给单个节点(主要是索引/容器,默认统一灰)覆盖一个显示色。
     *  存进插件 data.json 的 nodeColors[path];树点 / 画布描边 / 菜单圆点全部
     *  走 nodeColor(),一处改处处生效。候选 = SCAFFOLD_PALETTE(与图谱分色同一套,
     *  颜色拉得开)+ 自定义取色器;删掉条目即回到默认。 */
    async setNodeColor(node, hex) {
      const colors = this.plugin.settings.nodeColors || (this.plugin.settings.nodeColors = {});
      if (hex) colors[node.path] = hex;
      else delete colors[node.path];
      await this.plugin.saveData(this.plugin.settings);
      this.renderTree();
      this.renderCard(this.index.nodes.get(this.focused));
      this.requestDraw();
    }

    openNodeColorMenu(node, point) {
      const cur = (this.plugin.settings.nodeColors || {})[node.path] || null;
      const src = this.nodeColorSource(node);
      const menu = this.openPanel(point);
      menu.createDiv({ cls: "pnx-menu-title" })
        .setText(`「${truncate(entityLabel(node), 22)}」的颜色`);
      // 有继承来源时先说清楚:现在显示的是谁的颜色(改了会连带哪些)
      if (src && !src.own) {
        menu.createDiv({ cls: "pnx-menu-hint" })
          .setText(`当前继承自「${truncate(entityLabel(src.from), 18)}」。` +
            (this.isIndexNode(node) && node.children.length
              ? `给这个节点配色会覆盖继承,它下面的 ${node.children.length} 个子节点也跟着变。`
              : "给这个节点配色会覆盖继承。"));
      } else if (src && this.isIndexNode(node) && node.children.length) {
        menu.createDiv({ cls: "pnx-menu-hint" })
          .setText(`它下面的 ${node.children.length} 个子节点(没有单独配色时)会一起用这个颜色。`);
      }
      // 候选色板:当前色描圈
      const grid = menu.createDiv({ cls: "pnx-color-grid" });
      const candidates = [...SCAFFOLD_PALETTE];
      const shown = src ? src.hex : null;
      if (shown && !candidates.includes(shown)) candidates.push(shown);
      for (const hex of candidates) {
        const sw = grid.createDiv({ cls: "pnx-color-swatch" + (hex === shown ? " is-current" : "") });
        sw.style.backgroundColor = hex;
        sw.title = hex;
        sw.addEventListener("click", () => {
          this.closeMenu();
          this.setNodeColor(node, hex);
          new Notice(`「${truncate(entityLabel(node), 18)}」已换成 ${hex}`);
        });
      }
      // 自定义取色器 + 恢复默认(恢复 = 删掉自己的覆盖,退回继承/默认)
      const row = menu.createDiv({ cls: "pnx-menu-row pnx-menu-newcolor" });
      row.createSpan().setText("自定义");
      const pick = row.createEl("input", { type: "color" });
      pick.value = shown || "#9AA0A6";
      pick.addEventListener("change", () => {
        this.closeMenu();
        this.setNodeColor(node, pick.value);
        new Notice(`「${truncate(entityLabel(node), 18)}」已换成 ${pick.value}`);
      });
      if (cur) {
        this.menuRow(menu, "rotate-ccw", "恢复继承/默认颜色", () => {
          this.closeMenu();
          this.setNodeColor(node, null);
          new Notice("已清除这个节点的颜色覆盖");
        });
      }
      menu.at(point);
    }

    applyGraphCardFrame(position, size) {
      const card = this.cardEl;
      card.toggleClass("is-positioned", Boolean(position));
      card.toggleClass("is-sized", Boolean(size?.w && size?.h));
      card.style.left = position ? position.x + "px" : "";
      card.style.top = position ? position.y + "px" : "";
      card.style.width = size?.w ? size.w + "px" : "";
      card.style.height = size?.h ? size.h + "px" : "";
      this.clampGraphCardPosition();
    }

    clampGraphCardPosition() {
      const card = this.cardEl;
      if (!card?.style.left || !card.style.top) return;
      const stage = this.stageEl.getBoundingClientRect();
      if (stage.width <= 0 || stage.height <= 0) return;
      const width = card.offsetWidth || card.getBoundingClientRect().width;
      const height = card.offsetHeight || card.getBoundingClientRect().height;
      const keepInView = (value, limit) => Math.max(4, Math.min(Number.parseFloat(value), limit - 4)) + "px";
      card.style.left = keepInView(card.style.left, stage.width - width);
      card.style.top = keepInView(card.style.top, stage.height - height);
    }

    wireCardMove() {
      const head = this.cardHeadEl;
      head.addEventListener("pointerdown", event => {
        this.dragGraphCard(event, head, "");
      });
      head.addEventListener("dblclick", () => {
        this.plugin.settings.cardPos = null;
        this.applyGraphCardFrame(null, this.plugin.settings.cardSize);
        this.plugin.saveData(this.plugin.settings).catch(error => new Notice(error.message));
      });
    }

    wireCardResize() {
      for (const edge of ["n", "ne", "e", "se", "s", "sw", "w", "nw"]) {
        const handle = this.cardEl.createDiv({ cls: "pnx-card-resize", attr: { "data-edge": edge, "aria-hidden": "true" } });
        handle.addEventListener("pointerdown", event => this.dragGraphCard(event, handle, edge));
      }
    }

    dragGraphCard(event, handle, edge) {
      if (event.button !== 0 || (edge && this.cardFolded)) return;
      event.preventDefault();
      event.stopPropagation();
      const stage = this.stageEl.getBoundingClientRect();
      const rect = this.cardEl.getBoundingClientRect();
      const x = rect.left - stage.left;
      const y = rect.top - stage.top;
      const position = this.plugin.settings.cardPos;
      const size = this.plugin.settings.cardSize;
      const bound = (value, lower, upper) => Math.min(Math.max(value, lower), Math.max(lower, upper));
      let nextPosition, nextSize = size;

      handle.setPointerCapture(event.pointerId);
      handle.addClass("is-dragging");
      const move = next => {
        if (next.pointerId !== event.pointerId) return;
        const dx = next.clientX - event.clientX;
        const dy = next.clientY - event.clientY;
        if (!nextPosition && !dx && !dy) return;
        if (edge) {
          const right = x + rect.width;
          const bottom = y + rect.height;
          const minWidth = Math.min(210, rect.width);
          const minHeight = Math.min(110, rect.height);
          const left = edge.includes("w") ? bound(x + dx, 4, right - minWidth) : x;
          const top = edge.includes("n") ? bound(y + dy, 4, bottom - minHeight) : y;
          const newRight = edge.includes("e") ? bound(right + dx, left + minWidth, stage.width - 4) : right;
          const newBottom = edge.includes("s") ? bound(bottom + dy, top + minHeight, stage.height - 4) : bottom;
          nextPosition = { x: left, y: top };
          nextSize = { w: newRight - left, h: newBottom - top };
        } else {
          nextPosition = { x: x + dx, y: y + dy };
        }
        this.applyGraphCardFrame(nextPosition, nextSize);
      };
      const finish = next => {
        if (next.pointerId !== event.pointerId) return;
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", finish);
        handle.removeEventListener("pointercancel", finish);
        handle.removeEventListener("lostpointercapture", finish);
        handle.removeClass("is-dragging");
        if (handle.hasPointerCapture(next.pointerId)) handle.releasePointerCapture(next.pointerId);
        if (!nextPosition) return;
        if (next.type !== "pointerup") {
          this.applyGraphCardFrame(position, size);
          return;
        }
        this.plugin.settings.cardPos = { x: Math.round(Number.parseFloat(this.cardEl.style.left)), y: Math.round(Number.parseFloat(this.cardEl.style.top)) };
        if (edge) this.plugin.settings.cardSize = { w: Math.round(nextSize.w), h: Math.round(nextSize.h) };
        this.plugin.saveData(this.plugin.settings).catch(error => new Notice(error.message));
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", finish);
      handle.addEventListener("pointercancel", finish);
      handle.addEventListener("lostpointercapture", finish);
    }

    async openNote(node) {
      const f = this.app.vault.getAbstractFileByPath(node.path);
      if (!(f instanceof TFile)) return;
      if (node.kind === "paper") { this.plugin.openBrowse(node.path, false, null, { mode: "graph" }); return; }
      // 复用最近打开过这篇笔记的 tab;没有就开新 tab,不每次都切分屏
      const leaves = this.app.workspace.getLeavesOfType("markdown");
      const existing = leaves.find((l) => l.getViewState().state && l.getViewState().state.file === node.path);
      const leaf = existing || this.app.workspace.getLeaf("tab");
      await leaf.openFile(f);
      this.app.workspace.revealLeaf(leaf);
      await readingSession(this.plugin).remember(f.path, node.title || f.basename, { kind: "markdown", state: { mode: "preview" } });
    }

    /** 画布左下角的状态行:记录上一次操作的结果(连线/改边/移动),
     *  失败原因常驻,不用去翻一闪而过的 Notice */
    setStatus(text, kind) {
      if (!this.statusEl) return;
      this.statusEl.setText(text || "");
      this.statusEl.toggleClass("is-error", kind === "error");
      this.statusEl.toggleClass("is-ok", kind === "ok");
      this.statusEl.toggleClass("is-muted", kind === "muted");   // 灰色:非关键确认(尺寸记忆等),别抢眼
      this.statusEl.toggleClass("is-shown", !!text);
      // 提示条不常驻:3 秒后自动淡出(错误也一样 —— 反正下次操作会重新亮)。
      // 新的提示会重置计时器;清空文本的调用立即熄灭。
      if (this.statusTimer) { window.clearTimeout(this.statusTimer); this.statusTimer = null; }
      if (text) {
        this.statusTimer = window.setTimeout(() => {
          this.statusEl.removeClass("is-shown");
          this.statusTimer = null;
        }, 3000);
      }
    }

    /* ---------- 拖动换方向(树里拖论文行到别的方向) ---------- */

    /** 能不能把当前拖着的论文放到这个容器下:得是容器,且不在同一个方向里 */
    canMoveTo(targetNode) {
      if (!this.dragPath || !isPaperContainer(targetNode, this.schema || DEFAULT_SCHEMA)) return false;
      const src = this.index.nodes.get(this.dragPath);
      if (!src || src.kind !== "paper") return false;
      // 只有方向分组树(papers/)下的论文能换方向。专题文档(现在文件夹里只有它自己,
      // 没有子节点)会被 isIndexNode 判成叶子,不加这条会被误拖进方向里。
      if (!this.inPaperRoot(src.path)) return false;
      const srcDir = posixDirname(posixDirname(this.dragPath));   // papers/<方向>
      const dstDir = posixDirname(targetNode.path);               // 目标索引所在目录
      return srcDir !== dstDir && this.inPaperRoot(dstDir);
    }

    /* ---------- 树节点右键:统一菜单(打开/重命名/删除/复制/移动/新建) ---------- */

    /** 菜单里的一行:图标 + 文字 + 可选右侧提示;danger 用红字 */
    menuRow(menu, icon, label, onClick, opts = {}) {
      const row = menu.createDiv({ cls: "pnx-menu-row" + (opts.danger ? " is-danger" : "") });
      if (icon) setIcon(row.createDiv({ cls: "pnx-menu-icon" }), icon);
      row.createSpan().setText(label);
      if (opts.tail) row.createDiv({ cls: "pnx-menu-tail" }).setText(opts.tail);
      row.addEventListener("click", onClick);
      return row;
    }

    menuSep(menu) { return menu.createDiv({ cls: "pnx-menu-sep" }); }

    /** 节点种类:论文 / 方向索引 / 域索引 / 论文库容器 / 根 / 其它(专题页、想法等)。
     *  「方向分组树」的顶层目录从 schema 的 root_dir 读,不写死 papers/。 */
    nodeKind(node) {
      if (this.index && this.index.root && node.path === this.index.root.path) return "root";
      const dir = posixDirname(node.path);
      if (!this.isIndexNode(node)) {
        return this.inPaperRoot(node.path) ? "paper" : "note";
      }
      if (dir === this.paperRoot() && REP_RE.test(node.basename)) return "container-or-domain";
      if (dir === this.paperRoot()) return "container-or-domain";
      if (posixDirname(dir) === this.paperRoot() && REP_RE.test(node.basename)) return "direction";
      // deep-research / ideas 的索引笔记:也能改文件名,只是没有「新建方向」这类专属项
      return REP_RE.test(node.basename) ? "index" : "note";
    }

    openNodeMenu(node, point) {
      const kind = this.nodeKind(node);
      const menu = this.openPanel(point);
      menu.createDiv({ cls: "pnx-menu-title" }).setText(truncate(entityLabel(node), 34));

      if (kind === "paper") {
        this.menuRow(menu, "file-text", "打开论文卡片", () => { this.closeMenu(); this.openNote(node); });
        for (const [label, icon, action] of this.plugin.paperActions(node.path).filter(Boolean)) {
          this.menuRow(menu, icon, label, () => {
            this.closeMenu();
            Promise.resolve().then(action).catch(error => new Notice(error.message));
          }, { danger: icon === "trash-2" });
        }
        this.menuRow(menu, "folder-pen", "重命名文件夹与文件名", () => { this.closeMenu(); this.renamePaperSlug(node); });
        this.menuRow(menu, "palette", "节点颜色…", () => { this.closeMenu(); this.openNodeColorMenu(node, point); });
        menu.at(point);
        return;
      }

      // 打开
      this.menuRow(menu, "file-text", "打开笔记", () => { this.closeMenu(); this.openNote(node); });
      if (node.path.endsWith(".md")) {
        this.menuRow(menu, "file-plus", "在新标签页打开", async () => {
          this.closeMenu();
          const f = this.app.vault.getAbstractFileByPath(node.path);
          if (f instanceof TFile) await this.app.workspace.getLeaf("tab").openFile(f);
        });
      }

      this.menuSep(menu);
      // 重命名
      this.menuRow(menu, "pencil", "编辑", () => { this.closeMenu(); this.renameDisplay(node); });
      if (kind === "direction") {
        this.menuRow(menu, "folder-input", "移到其他大类别", () => { this.closeMenu(); this.plugin.openDirectionMove(node.path); });
        this.menuRow(menu, "folder-pen", "重命名方向…", () => { this.closeMenu(); this.renameDirection(node); },
          { tail: "文件夹 + 索引 + 论文归属" });
      } else if (kind === "container-or-domain" || kind === "index") {
        this.menuRow(menu, "file-pen", "重命名索引文件…", () => { this.closeMenu(); this.renameIndexFile(node); });
      }

      // 节点颜色(根节点用主题色,不给改):改索引的色会连带它整个子树
      if (kind !== "root") {
        const src = this.nodeColorSource(node);
        const label = src && src.own ? "换个颜色…" : "节点颜色…";
        this.menuRow(menu, "palette", label, () => {
          this.closeMenu();
          this.openNodeColorMenu(node, point);
        }, { tail: src && src.own ? src.hex : undefined });
      }

      // 删除
      this.menuSep(menu);
      if (kind !== "root") {
        this.menuRow(menu, "trash-2", "删除笔记…", () => this.confirmDelete(node, point), { danger: true });
      }

      // 复制 / 定位
      this.menuSep(menu);
      this.menuRow(menu, "link", "复制 wikilink", () => {
        this.closeMenu();
        this.copyText(`[[${node.basename}]]`, `已复制 [[${truncate(node.basename, 30)}]]`);
      });
      this.menuRow(menu, "clipboard", "复制库内路径", () => {
        this.closeMenu();
        this.copyText(node.path, "已复制路径");
      });
      this.menuRow(menu, "folder-open", "在文件列表中显示", () => {
        this.closeMenu();
        if (typeof this.app.showInFolder === "function") this.app.showInFolder(node.path);
        else new Notice("这个 Obsidian 版本没有 showInFolder");
      });
      if (node.locator) {
        this.menuRow(menu, "external-link", "打开资源所在位置", () => {
          this.closeMenu();
          this.openNodeResource(node);
        }, { tail: node.locator.slice(0, 24) });
      }

      // 索引专属:新建
      if (kind === "direction") {
        this.menuSep(menu);
        this.menuRow(menu, "plus", "添加论文…", () => {
          this.closeMenu();
          this.openAddPaper({ directionPath: node.path }).catch(error => new Notice(error.message));
        });
      } else if (kind === "container-or-domain") {
        this.menuSep(menu);
        this.menuRow(menu, "plus", "新建研究方向", () => {
          this.closeMenu();
          this.plugin.openPaperClassification(node.kind === "domain" ? node.path : "");
        });
      }

      menu.at(point);
    }

    copyText(text, okMsg) {
      navigator.clipboard.writeText(text).then(
        () => new Notice(okMsg),
        () => new Notice("复制失败:浏览器拒绝了剪贴板权限"));
    }

    /** 改显示名 = 只改 frontmatter 的 title(不动文件名,树/图谱立刻更新) */
    renameDisplay(node) {
      if (node.kind === "domain" || node.kind === "direction") return this.plugin.openClassificationEdit(node.path, node.kind);
      new PromptModal(this.app, "编辑", "名称", entityLabel(node),
        async (value) => {
          const v = value.trim();
          if (!v || v === entityLabel(node)) return;
          const file = this.app.vault.getAbstractFileByPath(node.path);
          if (!(file instanceof TFile)) return;
          try {
            await this.app.vault.process(file, (t) =>
              patchScalarField(t, "title", `"${v.replace(/"/g, "「")}"`));
            const dirPath = this.paperDirectionDir(node.path);
            await this.reindex();
            if (dirPath) await this.regenerateIndexFor(dirPath);   // 索引表第一列就是 title
            await this.reindexAndRender();
            if (this.index.nodes.has(node.path)) this.selectNode(node.path, { keepFocus: true, keepView: true });
            new Notice(`显示名已改为「${truncate(v, 30)}」`);
          } catch (err) {
            new Notice(`重命名失败:${err.message}`);
          }
        }, "保存").open();
    }

    /**
     * 论文重命名:slug 是文件夹/笔记/PDF 的共同名字。
     * 顺序很关键:先改文件名(让 Obsidian 改写指向它的链接),再改文件夹,最后补 frontmatter。
     */
    async renamePaperSlug(node) {
      const folderPath = posixDirname(node.path);
      const folderName = baseName(folderPath);
      const m = folderName.match(/^【(\d{4})】(.*)$/);
      if (!m) { new Notice("这个文件夹不是 【年份】slug 格式,不能改 slug"); return; }
      const year = m[1], oldSlug = m[2];
      new PromptModal(this.app, "修改文件名，例如 my-paper", oldSlug, oldSlug, async (raw) => {
        const slug = raw.trim().toLowerCase().replace(/\s+/g, "-").replace(/[\\/:*?"<>|#^[\]]/g, "-");
        if (!slug || slug === oldSlug) return;
        const dirPath = posixDirname(folderPath);
        const newFolder = `【${year}】${slug}`;
        const newFolderPath = `${dirPath}/${newFolder}`;
        if (this.app.vault.getAbstractFileByPath(newFolderPath)) {
          new Notice(`目标已存在:${newFolder}`); return;
        }
        try {
          const fm = this.app.fileManager;
          const note = this.app.vault.getAbstractFileByPath(node.path);
          if (!(note instanceof TFile)) throw new Error("找不到笔记");
          // 1) 笔记文件改名(Obsidian 会自动改写指向它的 wikilink/相对链接)
          await fm.renameFile(note, `${folderPath}/${newFolder}.md`);
          // 2) PDF 一起改名(callout 里的 [[...pdf]] 也会被 Obsidian 改写)
          const oldPdf = this.app.vault.getAbstractFileByPath(`${folderPath}/${folderName}.pdf`);
          let pdfName = "";
          if (oldPdf instanceof TFile) {
            pdfName = `${newFolder}.pdf`;
            await fm.renameFile(oldPdf, `${folderPath}/${pdfName}`);
          }
          // 3) 文件夹改名
          const folder = this.app.vault.getAbstractFileByPath(folderPath);
          if (!(folder instanceof TFolder)) throw new Error("找不到论文文件夹");
          await fm.renameFile(folder, newFolderPath);
          // 4) frontmatter:slug + pdf 指向新名字
          const moved = this.app.vault.getAbstractFileByPath(`${newFolderPath}/${newFolder}.md`);
          if (moved instanceof TFile) {
            await this.app.vault.process(moved, (t) => {
              let out = patchScalarField(t, "slug", `"${slug}"`);
              if (pdfName) out = patchScalarField(out, "pdf", `"${pdfName}"`);
              return out;
            });
          }
          // 自定义颜色跟着路径走(笔记与整个文件夹下的 key 一起改)
          await this.rekeyNodeColors(folderPath, newFolderPath);
          await this.reindex();
          await this.regenerateIndexFor(dirPath);
          await this.reindexAndRender();
          const newPath = `${newFolderPath}/${newFolder}.md`;
          if (this.index.nodes.has(newPath)) this.selectNode(newPath);
          new Notice(`已改名为 ${newFolder}`);
        } catch (err) {
          new Notice(`重命名失败:${err.message} @ ${(err.stack || "").split("\n")[1] || "?"}`);
        }
      }).open();
    }

    /** 方向重命名:文件夹 + 索引笔记 + 所有论文的 direction 字段一起改 */
    async renameDirection(node) {
      const dirPath = posixDirname(node.path);
      const oldName = baseName(dirPath);
      if (oldName === "_unfiled") {
        new Notice("`_unfiled` 是约定好的待归档区,不能改名");
        return;
      }
      const dm = oldName.match(/^([^-]+)-(.+)$/);
      const domain = dm ? dm[1] : "";
      const display = dm ? dm[2] : oldName;
      new PromptModal(this.app, "新的方向名(不含域前缀)", display, display, async (raw) => {
        const suffix = raw.trim().replace(/^【索引】/, "").replace(/[\\/:*?"<>|#^[\]]/g, "-");
        if (!suffix) return;
        const newName = domain ? `${domain}-${suffix}` : suffix;
        if (newName === oldName) return;
        const parent = posixDirname(dirPath);
        const newDirPath = `${parent}/${newName}`;
        if (this.app.vault.getAbstractFileByPath(newDirPath)) {
          new Notice(`目标已存在:${newName}`); return;
        }
        try {
          const fm = this.app.fileManager;
          // 1) 索引笔记改名(Obsidian 会改写全库指向旧 basename 的 wikilink)
          const idx = this.app.vault.getAbstractFileByPath(node.path);
          if (!(idx instanceof TFile)) throw new Error("找不到索引笔记");
          await fm.renameFile(idx, `${dirPath}/【索引】${newName}.md`);
          // 2) 文件夹改名
          const folder = this.app.vault.getAbstractFileByPath(dirPath);
          if (!(folder instanceof TFolder)) throw new Error("找不到方向文件夹");
          await fm.renameFile(folder, newDirPath);
          // 3) 索引 title 跟上(显示名不带域前缀)
          const idxPath = `${newDirPath}/【索引】${newName}.md`;
          const idxFile = this.app.vault.getAbstractFileByPath(idxPath);
          if (idxFile instanceof TFile) {
            await this.app.vault.process(idxFile, (t) =>
              patchScalarField(t, "title", `"【索引】${suffix}"`));
          }
          // 4) 每篇论文的 direction 字段指向新索引
          const folderObj = this.app.vault.getAbstractFileByPath(newDirPath);
          if (folderObj instanceof TFolder) {
            for (const child of folderObj.children) {
              if (!(child instanceof TFolder)) continue;
              const note = this.app.vault.getAbstractFileByPath(`${newDirPath}/${child.name}/${child.name}.md`);
              if (!(note instanceof TFile)) continue;
              await this.app.vault.process(note, (t) =>
                t.replace(/^direction: .*$/m, `direction: "[[【索引】${newName}]]"`));
            }
          }
          await this.renameGraphColorQuery(oldName, newName);   // 配色跟着方向走
          await this.rekeyNodeColors(dirPath, newDirPath);      // 自定义颜色也跟着走
          await this.reindex();
          await this.reindexAndRender();
          if (this.index.byBasename.has(`【索引】${newName}`)) {
            this.selectNode(this.index.byBasename.get(`【索引】${newName}`).path);
          }
          new Notice(`方向已改名为 ${suffix}`);
        } catch (err) {
          new Notice(`重命名失败:${err.message}`);
        }
      }).open();
    }

    /** 索引笔记重命名(只改文件名与 title;跨域链接由 Obsidian 自动改写) */
    async renameIndexFile(node) {
      const oldBase = node.basename;
      const display = oldBase.replace(/^【索引】/, "");
      new PromptModal(this.app, "新的索引名(不含【索引】前缀)", display, display, async (raw) => {
        const name = raw.trim().replace(/^【索引】/, "").replace(/[\\/:*?"<>|#^[\]]/g, "-");
        if (!name) return;
        const newBase = `【索引】${name}`;
        if (newBase === oldBase) return;
        const dir = posixDirname(node.path);
        const newPath = `${dir}/${newBase}.md`;
        if (this.app.vault.getAbstractFileByPath(newPath)) { new Notice("目标已存在"); return; }
        try {
          const f = this.app.vault.getAbstractFileByPath(node.path);
          if (!(f instanceof TFile)) throw new Error("找不到索引笔记");
          await this.app.fileManager.renameFile(f, newPath);
          await this.app.vault.process(
            this.app.vault.getAbstractFileByPath(newPath),
            (t) => patchScalarField(t, "title", `"${newBase}"`));
          await this.renameGraphColorQuery(`${oldBase}.md`, `${newBase}.md`);
          await this.rekeyNodeColors(node.path, newPath);     // 自定义颜色也跟着走
          await this.reindex();
          await this.reindexAndRender();
          if (this.index.nodes.has(newPath)) this.selectNode(newPath);
          new Notice(`索引已改名为 ${newBase}`);
        } catch (err) {
          new Notice(`重命名失败:${err.message}`);
        }
      }).open();
    }

    /** 删除:论文 = 整个文件夹(笔记 + PDF);索引/笔记 = 单个文件。都进回收站,可恢复 */
    confirmDelete(node, point) {
      const kind = this.nodeKind(node);
      const isPaper = kind === "paper";
      const menu = this.openPanel(point);
      menu.createDiv({ cls: "pnx-menu-title" })
        .setText(`删除「${truncate(entityLabel(node), 28)}」?`);
      if (isPaper) {
        menu.createDiv({ cls: "pnx-menu-hint" })
          .setText("整个论文文件夹(笔记 + PDF)一起移到回收站。指向它的链接会断,lint 会报 broken-link。");
      } else if (this.isIndexNode(node) && node.children.length) {
        menu.createDiv({ cls: "pnx-menu-hint" })
          .setText(`这个索引下有 ${node.children.length} 个子节点。删掉索引后它们会失去归属(跑 rebuild-index 也补不回来)。`);
      }
      this.menuRow(menu, "trash-2", isPaper ? "删除整个论文文件夹" : "删除这个笔记", async () => {
        this.closeMenu();
        const target = isPaper ? posixDirname(node.path) : node.path;
        await this.trashPath(target, node.path);
      }, { danger: true, tail: "移到回收站" });
      this.menuRow(menu, "x", "取消", () => this.closeMenu());
      menu.at(point);
    }

    async trashPath(path, notePath) {
      const f = this.app.vault.getAbstractFileByPath(path);
      if (!f) { new Notice(`找不到:${path}`); return; }
      const dirPath = this.paperDirectionDir(notePath || path);
      try {
        if (this.app.fileManager && typeof this.app.fileManager.trashFile === "function") {
          await this.app.fileManager.trashFile(f);
        } else {
          await this.app.vault.trash(f, true);
        }
        await this.rekeyNodeColors(path, null);   // 删掉的节点不需要颜色了
        await this.reindex();
        if (dirPath) await this.regenerateIndexFor(dirPath);   // 被删的论文要从表里消失
        await this.reindexAndRender();
        new Notice(`已移到回收站:${baseName(path)}`);
      } catch (err) {
        new Notice(`删除失败:${err.message}`);
      }
    }


    async moveGraphPaper(path, target) {
      if (target === this.directions?.byPaper.get(path)?.path) return;
      const followPaper = this.selected === path;
      let currentPath = path;
      try {
        await this.plugin.movePapersDirect([path], target, { afterMove: results => {
          const moved = results.find(result => result.path === currentPath);
          if (!moved || !this.index?.nodes.has(moved.notePath)) return;
          currentPath = moved.notePath;
          if (followPaper && this.selected === this.index.root.path && !this.index.nodes.has(moved.path)) {
            this.selectNode(moved.notePath, { history: false });
          }
        } });
      } catch (error) {
        new Notice(error.message);
      }
    }

    async openAddPaper(opts = {}) {
      const node = this.index?.nodes.get(this.selected);
      const directionPath = this.directions?.byPaper.get(node?.path)?.path ||
        (isPaperContainer(node || {}, this.schema || DEFAULT_SCHEMA) ? node.path : undefined);
      const domainPath = node?.kind === "domain" ? node.path : undefined;
      return new LibraryActions(this.app, this.plugin).openAddPaper({ directionPath, domainPath, ...opts });
    }

    /** 重建某个方向索引的 `## 论文` 段落(生成逻辑见纯函数 buildIndexSection) */
    async regenerateIndexFor(dirPath) {
      await libraryService(this.plugin).rebuildDirection(dirPath);
    }

    /** 论文路径 → 它所在的方向目录(papers/<方向>);不是论文返回 null。
     *  索引表的四列都来自 frontmatter(标题/年份/标签/简介),所以**任何改这些字段的操作**
     *  之后都要调 regenerateIndexFor,否则 lint 会报 index-stale。 */
    paperDirectionDir(path) {
      const root = this.paperRoot();
      const parts = String(path || "").split("/");
      if (parts[0] !== root || parts.length !== 4) return null;
      return `${parts[0]}/${parts[1]}`;
    }

    /* ---------- 编辑模式:点两个节点连线,点边改/删,写回 frontmatter ---------- */

    setEditMode(on) {
      this.editMode = on;
      this.btnEdit.toggleClass("is-on", on);
      this.btnEdit.setAttribute("aria-pressed", String(on));
      this.stageEl.toggleClass("is-editing", on);
      this.cancelLink();
      this.selectEdge(null);
      this.renderCard(this.index && this.index.nodes.get(this.focused));
      this.requestDraw();
    }

    cancelLink() {
      this.linkSource = null;
      this.closeMenu();
      this.requestDraw();
    }

    /** 编辑模式下点击节点:没有连线源 → 设为源;有 → 弹出类型工具栏 */
    editTapNode(sim, e) {
      // 第一下:把它设为连线源;第二下:弹出类型工具栏(锚在第二个节点旁边)
      if (!this.linkSource) {
        this.linkSource = sim;
        this.setStatus(`连线源:${truncate(entityLabel(sim.node), 30)} — 再点一个节点选关系类型`);
        this.requestDraw();
        return;
      }
      if (sim === this.linkSource) { this.cancelLink(); return; }
      const src = this.linkSource;               // 闭包里抓住,免得中途被 cancel 清掉
      const point = e ? { x: e.clientX, y: e.clientY } : null;
      this.openTypeMenu(point,
        (type) => this.writeEdge(src.node, sim.node, type),
        () => this.cancelLink());
    }

    /** 编辑模式下点击边:弹出 改类型 / 翻转 / 删除 工具栏 */
    editTapEdge(simEdge, e) {
      if (simEdge.type === HIER_TYPE || simEdge.type === ATTR_TYPE) {
        new Notice(simEdge.type === HIER_TYPE
          ? "层级线由目录推导,不能编辑(它跟着文件夹走)"
          : "归属线由所属方向推导,不能编辑");
        return;
      }
      this.selectEdge(simEdge);
      const anchor = { x: e.clientX, y: e.clientY };
      const meta = simEdge.type === PLAIN_TYPE ? null : REL_META[simEdge.type];
      const symmetric = meta ? meta.symmetric : true; // 普通链接/对称边:翻转无意义
      this.openTypeMenu(
        anchor,
        (type) => this.changeEdgeType(simEdge, type),
        () => this.selectEdge(null),
        {
          title: meta ? `${meta.label}:${simEdge.a.node.basename} → ${simEdge.b.node.basename}` : "普通链接",
          extra: [
            symmetric ? null : {
              label: "⇄ 翻转方向",
              run: () => this.flipEdge(simEdge),
            },
            {
              label: "✕ 删除这条边",
              danger: true,
              run: () => this.removeEdge(simEdge),
            },
          ],
        }
      );
    }

    selectEdge(se) {
      this.selEdge = se;
      this.requestDraw();
    }

    closeMenu() {
      if (this.menuEl) { this.menuEl.remove(); this.menuEl = null; }
      // 关键:document 上的监听必须跟着一起摘。只 remove 元素的话,旧监听还活着,
      // 下一次 pointerdown(哪怕就落在新菜单的类型行上)会被它判成"点了外部",
      // 于是新菜单在你点中之前就被关掉 —— 表现就是"有工具栏,点了没反应"。
      if (this.menuCleanup) { this.menuCleanup(); this.menuCleanup = null; }
    }

    /**
     * 鼠标位置旁的类型工具栏。
     * point: 锚点(client 坐标 {x, y};传 null 则居中)。**传坐标对象而不是取坐标的函数** ——
     *   之前传函数时调用方漏传事件参数,`e` 是 undefined 直接抛异常,工具栏弹不出来。
     * pick(type): 选中类型回调;onCancel: 点外部/Esc;opts.extra: 额外动作行;opts.title: 顶部说明。
     */
    openTypeMenu(point, pick, onCancel, opts = {}) {
      this.closeMenu();
      const menu = this.stageEl.createDiv({ cls: "pnx-menu" });
      this.menuEl = menu;
      if (opts.title) menu.createDiv({ cls: "pnx-menu-title" }).setText(truncate(opts.title, 46));

      // 「默认链接」写在正文里(无类型的笔记间链接),图上画成灰色虚线;
      // 其余三种是 frontmatter 的有类型关系
      for (const t of [PLAIN_TYPE, ...REL_KEYS]) {
        const meta = t === PLAIN_TYPE
          ? { label: "plain link(写正文)", color: PLAIN_COLOR } : REL_META[t];
        const row = menu.createDiv({ cls: "pnx-menu-row" });
        const sw = row.createDiv({ cls: "pnx-menu-swatch" });
        sw.style.backgroundColor = meta.color;
        row.createSpan().setText(meta.label);
        row.addEventListener("click", () => { this.closeMenu(); pick(t); });
      }
      for (const x of opts.extra || []) {
        if (!x) continue;
        const row = menu.createDiv({ cls: "pnx-menu-row" + (x.danger ? " is-danger" : "") });
        row.createSpan().setText(x.label);
        row.addEventListener("click", () => { this.closeMenu(); x.run(); });
      }
      if (!opts.extra) {
        const hint = menu.createDiv({ cls: "pnx-menu-hint" });
        hint.setText("关系类型定义在 tools/relation_vocabulary.yml 与 _schema/fields.yml");
      }

      // 定位(转 stage 本地坐标,防溢出)
      const sr = this.stageEl.getBoundingClientRect();
      menu.style.left = "0px"; menu.style.top = "0px"; // 先量尺寸
      const mw = menu.offsetWidth, mh = menu.offsetHeight;
      let x, y;
      if (point && Number.isFinite(point.x)) {
        x = point.x - sr.left + 12;
        y = point.y - sr.top + 12;
      } else {
        x = (sr.width - mw) / 2;
        y = (sr.height - mh) / 2;
      }
      x = Math.max(4, Math.min(x, Math.max(sr.width - mw - 4, 4)));
      y = Math.max(4, Math.min(y, Math.max(sr.height - mh - 4, 4)));
      menu.style.left = x + "px";
      menu.style.top = y + "px";

      // 点外部 / Esc 关闭(监听统一由 closeMenu 摘除,避免泄漏后误关下一个菜单)
      const outside = (ev) => {
        if (menu.contains(ev.target)) return;
        this.closeMenu();
        if (onCancel) onCancel();
      };
      const onKey = (ev) => {
        if (ev.key !== "Escape") return;
        this.closeMenu();
        if (onCancel) onCancel();
      };
      this.menuCleanup = () => {
        document.removeEventListener("pointerdown", outside, true);
        document.removeEventListener("keydown", onKey, true);
      };
      setTimeout(() => {
        if (this.menuEl !== menu) return;
        document.addEventListener("pointerdown", outside, true);
        document.addEventListener("keydown", onKey, true);
      }, 0);
    }

    /** 把 {srcNode, dstNode, type} 写进源笔记的 frontmatter;plain 类型写正文 wiki 链接前先确认 */
    async writeEdge(srcNode, dstNode, type) {
      if (type === PLAIN_TYPE) {
        await this.appendBodyLink(srcNode, dstNode);
        await this.reindexAndRender();
        const ok = `plain link:${truncate(srcNode.basename, 22)} → ${truncate(dstNode.basename, 22)} 已写正文 ✓`;
        new Notice(ok);
        this.setStatus(ok, "ok");
        this.cancelLink();
        return;
      }
      const file = this.app.vault.getAbstractFileByPath(srcNode.path);
      if (!(file instanceof TFile)) {
        // 以前这里是静默 return —— 点了类型什么都不发生,也看不到原因。现在说清楚。
        const msg = `源笔记路径解析不到:${srcNode.path}`;
        new Notice("写入失败:" + msg);
        this.setStatus("写入失败 — " + msg, "error");
        this.cancelLink();
        return;
      }
      try {
        await this.app.vault.process(file, (text) =>
          patchRelation(text, { add: { field: type, target: dstNode.basename } }));
        // 自检:回读文件确认这条关系真的写进去了(写盘与解析不同步时能立刻发现)
        const after = await this.app.vault.cachedRead(file);
        if (!readRelation(after, type).includes(dstNode.basename)) {
          this.setStatus(`写入后回读没找到 ${type} → ${dstNode.basename}`, "error");
          new Notice("写入似乎没生效:回读文件没找到新关系");
        }
        // 增量更新本地索引,不整库重读
        if (!srcNode.rels[type]) srcNode.rels[type] = [];
        srcNode.rels[type].push(dstNode.basename);
        this.index.edges.push({ src: srcNode.path, dst: dstNode.path, type });
        this.refreshSubGraph();
        const ok = `${REL_META[type].label}:${truncate(srcNode.basename, 22)} → ${truncate(dstNode.basename, 22)} 已写入 ✓`;
        new Notice(ok);
        this.setStatus(ok, "ok");
      } catch (err) {
        new Notice("写入失败:" + err.message);
        this.setStatus(`写入失败 — ${err.message} @ ${(err.stack || "").split("\n")[1] || "?"}`, "error");
      }
      this.cancelLink();
    }

    /**
     * 「默认链接」= 在源笔记正文的 `## 路径` 节追加一条普通链接(不碰 frontmatter 的
     * 关系字段)。它同样会进图谱 —— 重索引时正文链接会变成 plain 边。
     */
    async appendBodyLink(srcNode, dstNode) {
      const file = this.app.vault.getAbstractFileByPath(srcNode.path);
      if (!(file instanceof TFile)) {
        new Notice(`源笔记路径解析不到:${srcNode.path}`);
        this.setStatus(`写入失败 — 源笔记路径解析不到 ${srcNode.path}`, "error");
        return;
      }
      await this.app.vault.process(file, (text) => {
        const rel = this.relPathBetween(srcNode.path, dstNode.path);
        const line = `- [${dstNode.title || dstNode.basename}](${rel})`;
        const m = text.match(/^(## 路径\s*\n)([\s\S]*?)(?=\n## |\s*$)/m);
        if (m) {
          const end = m.index + m[1].length + (m[2] || "").replace(/\s*$/, "").length;
          return text.slice(0, end).replace(/\s*$/, "") + "\n" + line + "\n" + text.slice(end);
        }
        return text.replace(/\s*$/, "") + "\n\n## 路径\n\n" + line + "\n";
      });
    }

    /** 相对链接路径。**不做百分号编码**(中文原样写;含空格用 <>) */
    relPathBetween(srcPath, dstPath) {
      const srcDir = posixDirname(srcPath).split("/");
      const dstParts = dstPath.split("/");
      const dstFile = dstParts.pop();
      let common = 0;
      while (common < srcDir.length && common < dstParts.length && srcDir[common] === dstParts[common]) common++;
      const up = "../".repeat(srcDir.length - common);
      const rel = up + dstParts.slice(common).concat(dstFile).join("/");
      return /\s/.test(rel) ? `<${rel}>` : rel;
    }

    /** 从源笔记正文里删掉指向目标的普通链接(「默认链接」边只能这样删) */
    async removeBodyLink(srcNode, dstNode) {
      const file = this.app.vault.getAbstractFileByPath(srcNode.path);
      if (!(file instanceof TFile)) {
        new Notice(`源笔记路径解析不到:${srcNode.path}`);
        return;
      }
      await this.app.vault.process(file, (text) => {
        const before = bodyNoteLinks(text, srcNode.basename).length;
        const lines = text.split("\n").filter((line) => {
          if (!line.includes("](")) return true;
          const hit = bodyNoteLinks(line, srcNode.basename).includes(dstNode.basename);
          return !hit;
        });
        return lines.join("\n");
      });
    }

    /** 改一条边的类型:同一字段先 remove 旧目标,再加到新字段 */
    async changeEdgeType(simEdge, newType) {
      const { a, b, type: oldType } = simEdge;
      if (newType === oldType) { this.selectEdge(null); return; }
      if (oldType === PLAIN_TYPE || newType === PLAIN_TYPE) {
        new Notice("「默认链接」写在正文里,不在 frontmatter;要换类型请删掉它再连一条关系");
        this.setStatus("plain link 不能直接改类型:删掉它,再连一条 extends / uses / competes / contradicts", "error");
        this.selectEdge(null);
        return;
      }
      const file = this.app.vault.getAbstractFileByPath(a.node.path);
      if (!(file instanceof TFile)) {
        const msg = `源笔记路径解析不到:${a.node.path}`;
        new Notice("改类型失败:" + msg);
        this.setStatus("改类型失败 — " + msg, "error");
        this.selectEdge(null);
        return;
      }
      let done = false;
      try {
        await this.app.vault.process(file, (text) => {
          // 目标在新类型下已经存在时,只删旧字段即可 —— 否则 add 会抛"已有 X → Y",
          // 整块 process 回滚,表现出来就是"改类型失败",但其实想要的合并已经达成
          const already = readRelation(text, newType).includes(b.node.basename);
          let t = patchRelation(text, { remove: { field: oldType, target: b.node.basename } });
          if (!already) t = patchRelation(t, { add: { field: newType, target: b.node.basename } });
          return t;
        });
        const after = await this.app.vault.cachedRead(file);
        if (!readRelation(after, newType).includes(b.node.basename)) {
          this.setStatus("改类型后回读没找到新关系", "error");
          new Notice("改类型似乎没生效:回读文件没找到");
        }
        // 本地索引
        a.node.rels[oldType] = (a.node.rels[oldType] || []).filter((t) => t !== b.node.basename);
        if (!a.node.rels[newType]) a.node.rels[newType] = [];
        a.node.rels[newType].push(b.node.basename);
        const e = this.index.edges.find((x) => x.src === a.node.path && x.dst === b.node.path && x.type === oldType);
        if (e) e.type = newType;
        const ok = `已改为 ${REL_META[newType].label}:${truncate(a.node.basename, 22)} → ${truncate(b.node.basename, 22)} ✓`;
        new Notice(ok);
        this.setStatus(ok, "ok");
        done = true;
      } catch (err) {
        new Notice("改类型失败:" + err.message);
        this.setStatus(`改类型失败 — ${err.message} @ ${(err.stack || "").split("\n")[1] || "?"}`, "error");
      }
      this.selectEdge(null);
      // 界面刷新放在 try 之外:写盘已经成功,渲染出问题不该被报成"操作失败"
      if (done) this.refreshSubGraph();
    }

    async flipEdge(simEdge) {
      const { a, b, type } = simEdge;
      if (this.flipping) return;
      this.flipping = true;
      try {
        const result = await libraryService(this.plugin).reverseRelation(a.node, b.node, type);
        new Notice(result.warning || `已翻转：${b.node.basename} → ${a.node.basename}`);
      } catch (error) {
        new Notice(error.message);
        this.setStatus(error.message, "error");
      } finally {
        this.flipping = false;
        this.selectEdge(null);
        try { await this.reindexAndRender(); }
        catch (error) { new Notice("关系操作已结束，但图谱刷新失败，请重新打开图谱。" ); }
      }
    }

    async removeEdge(simEdge) {
      const { a, b, type } = simEdge;
      if (type === PLAIN_TYPE) {
        await this.removeBodyLink(a.node, b.node);
        this.index.edges = this.index.edges.filter(
          (x) => !(x.src === a.node.path && x.dst === b.node.path && x.type === PLAIN_TYPE));
        this.selectEdge(null);
        this.refreshSubGraph();
        new Notice("已删除正文里的默认链接");
        this.setStatus("已删除默认链接 ✓", "ok");
        return;
      }
      const file = this.app.vault.getAbstractFileByPath(a.node.path);
      if (!(file instanceof TFile)) {
        new Notice(`删除失败:源笔记路径解析不到 ${a.node.path}`);
        this.selectEdge(null);
        return;
      }
      try {
        await this.app.vault.process(file, (t) => patchRelation(t, { remove: { field: type, target: b.node.basename } }));
        a.node.rels[type] = (a.node.rels[type] || []).filter((t) => t !== b.node.basename);
        this.index.edges = this.index.edges.filter(
          (x) => !(x.src === a.node.path && x.dst === b.node.path && x.type === type));
        this.refreshSubGraph();
        new Notice(`已删除 ${REL_META[type].label} 边`);
      } catch (err) {
        new Notice("删除失败:" + err.message);
      }
      this.selectEdge(null);
    }

    /** 编辑写盘后的局部重算:按当前选中与展开深度重算,保留节点位置 */
    refreshSubGraph() {
      if (!this.selected) return;
      this.sub = this.currentSubGraph(this.selected);
      this.savePosCache();
      this.initSim();           // initSim 优先用 posCache,位置不跳
      if (this.graphMode !== "timeline") this.alpha = Math.max(this.alpha, 0.25);
      this.renderLegend();
      this.renderCard(this.index.nodes.get(this.focused));
      this.startLoop();
    }

    /** 详情卡「+ 添加关系」:搜索目标笔记 */
    openRelPicker(node, point) {
      this.openTypeMenu(
        point,                      // 贴着鼠标;没有坐标才居中
        () => {},
        null,
        { title: "选择目标笔记(支持输入过滤)" }
      );
      // 把菜单换成搜索 + 列表
      const menu = this.menuEl;
      if (!menu) return;
      menu.empty();
      menu.createDiv({ cls: "pnx-menu-title" }).setText(`给「${truncate(node.basename, 24)}」添加关系到:`);
      const input = menu.createEl("input", { cls: "pnx-menu-input", type: "search", placeholder: "搜笔记名…" });
      const list = menu.createDiv({ cls: "pnx-menu-list" });
      const renderList = (q) => {
        list.empty();
        const all = [...this.index.nodes.values()]
          .filter((n) => n.path !== node.path)
          .filter((n) => !q || n.basename.toLowerCase().includes(q) || n.title.toLowerCase().includes(q) || entityLabel(n).toLowerCase().includes(q))
          .slice(0, 12);
        if (!all.length) list.createDiv({ cls: "pnx-menu-hint" }).setText("没有匹配的笔记");
        for (const n of all) {
          const row = list.createDiv({ cls: "pnx-menu-row" });
          const dot = row.createDiv({ cls: "pnx-menu-dot" });
          dot.style.backgroundColor = this.nodeColor(n);
          row.createSpan().setText(truncate(n.kind === "paper" ? n.basename : entityLabel(n), 34));
          row.addEventListener("click", () => {
            // 选了目标 → 第二级:选类型
            const dst = n;
            this.openTypeMenu(
              null,
              (type) => this.writeEdge(node, dst, type),
              () => this.closeMenu()
            );
            const m2 = this.menuEl;
            if (m2) {
              m2.empty();
              m2.createDiv({ cls: "pnx-menu-title" }).setText(`${truncate(node.basename, 18)} → ${truncate(dst.basename, 18)}`);
              for (const t of [PLAIN_TYPE, ...REL_KEYS]) {
                const meta = t === PLAIN_TYPE
                  ? { label: "默认链接(正文)", color: PLAIN_COLOR } : REL_META[t];
                const row2 = m2.createDiv({ cls: "pnx-menu-row" });
                const sw = row2.createDiv({ cls: "pnx-menu-swatch" });
                sw.style.backgroundColor = meta.color;
                row2.createSpan().setText(meta.label);
                row2.addEventListener("click", () => { this.closeMenu(); this.writeEdge(node, dst, t); });
              }
              const hint = m2.createDiv({ cls: "pnx-menu-hint" });
              hint.setText("关系类型定义在 tools/relation_vocabulary.yml 与 _schema/fields.yml");
              const sr = this.stageEl.getBoundingClientRect();
              const mw2 = m2.offsetWidth, mh2 = m2.offsetHeight;
              const x2 = point && Number.isFinite(point.x) ? point.x - sr.left + 12 : (sr.width - mw2) / 2;
              const y2 = point && Number.isFinite(point.y) ? point.y - sr.top + 12 : (sr.height - mh2) / 2;
              m2.style.left = Math.max(4, Math.min(x2, Math.max(sr.width - mw2 - 4, 4))) + "px";
              m2.style.top = Math.max(4, Math.min(y2, Math.max(sr.height - mh2 - 4, 4))) + "px";
            }
          });
        }
      };
      renderList("");
      input.addEventListener("input", () => renderList(input.value.trim().toLowerCase()));
      setTimeout(() => input.focus(), 0);
      // openTypeMenu 已挂载统一由 menuCleanup 清理的外部点击与 Esc 监听
      if (typeof menu.at === "function") menu.at(point);
    }

    /* ---------- 力导向画布 ---------- */

    endScopeMotion() {
      if (!this.scopeMotion) return;
      const { image } = this.scopeMotion;
      this.scopeMotion = null;
      image.width = image.height = 0;
    }

    beginScopeMotion(path, returning) {
      this.endScopeMotion();
      this.centerMotion = this.hoverSim = this.hoverEdge = null;
      this.tipEl?.removeClass("is-shown");
      const canvas = this.canvas;
      if (!this.ctx || !canvas?.width || !canvas.height || !this.w || !this.h || !this.simNodes.length ||
          canvas.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
      // Keep one short-lived frame, never a second force simulation or a history of images.
      const image = canvas.ownerDocument.createElement("canvas");
      const ratio = Math.min(1, Math.sqrt(1600000 / (this.w * this.h)));
      image.width = Math.ceil(this.w * ratio);
      image.height = Math.ceil(this.h * ratio);
      const context = image.getContext("2d");
      if (!context) return;
      context.drawImage(canvas, 0, 0, image.width, image.height);
      const anchor = this.simById.get(returning ? this.selected : path);
      const x = anchor?.x * this.k + this.tx, y = anchor?.y * this.k + this.ty;
      const visible = x >= 0 && x <= this.w && y >= 0 && y <= this.h;
      this.scopeMotion = { image, x: visible ? x : this.w / 2, y: visible ? y : this.h / 2, returning };
    }

    drawScopeMotion(time) {
      const motion = this.scopeMotion;
      if (!motion) return;
      const t = (time - (motion.start ??= time)) / 210;
      if (t >= 1) return this.endScopeMotion();
      const delta = (motion.returning ? -0.035 : 0.035) * (1 - (1 - t) ** 3);
      const ctx = this.ctx;
      ctx.save();
      ctx.globalAlpha = (1 - t) ** 2;
      ctx.drawImage(motion.image, -motion.x * delta, -motion.y * delta, this.w * (1 + delta), this.h * (1 + delta));
      ctx.restore();
    }

    initSim(animateLayout = false) {
      this.savePosCache();
      const old = this.simById;
      this.simNodes = layoutNodes(this.sub, { prev: this.posCache });
      this.timelineColumns = this.graphMode === "timeline" ? timelineLayout(this.simNodes) : [];
      this.simById = new Map(this.simNodes.map((n) => [n.id, n]));
      this.nodeMotion = null;
      if (animateLayout && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        const moving = this.simNodes.flatMap(node => {
          const from = old.get(node.id);
          return from && (from.x !== node.x || from.y !== node.y) ? [{ node, from, x: node.x, y: node.y }] : [];
        });
        if (moving.length) this.nodeMotion = { moving, start: null };
      }
      this.simEdges = [];
      for (const e of this.sub.edges) {
        const a = this.simById.get(e.src);
        const b = this.simById.get(e.dst);
        if (a && b) this.simEdges.push({ src: e.src, dst: e.dst, type: e.type, a, b });
      }
      this.neighborCache = new Map();
      this.alpha = this.timelineColumns.length ? 0 : 1;
      this.startLoop();
    }

    restLength(type) {
      return type === HIER_TYPE ? REST_LEN.hier
        : type === ATTR_TYPE ? REST_LEN.attr : REST_LEN.rel;
    }

    step() {
      const a = this.alpha;
      const N = this.simNodes;
      if (this.timelineColumns?.length) { this.alpha = 0; return; }
      if (N.length > 180) repelNodes(N, a, REPULSION);
      else for (let i = 0; i < N.length; i++) {
        for (let j = i + 1; j < N.length; j++) {
          const p = N[i], q = N[j];
          let dx = p.x - q.x, dy = p.y - q.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 1) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 1; }
          const d = Math.sqrt(d2);
          const f = Math.min(REPULSION * a / d2, 4);
          const fx = (dx / d) * f, fy = (dy / d) * f;
          p.vx += fx; p.vy += fy;
          q.vx -= fx; q.vy -= fy;
        }
      }
      // 弹簧
      for (const e of this.simEdges) {
        const dx = e.b.x - e.a.x, dy = e.b.y - e.a.y;
        const d = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
        const f = (d - this.restLength(e.type)) * 0.015 * a;
        const fx = (dx / d) * f, fy = (dy / d) * f;
        e.a.vx += fx; e.a.vy += fy;
        e.b.vx -= fx; e.b.vy -= fy;
      }
      // 向心 + 阻尼
      for (const n of N) {
        if (n.fixed) { n.vx = 0; n.vy = 0; continue; }
        n.vx += -n.x * CENTER_PULL * a;
        n.vy += -n.y * CENTER_PULL * a;
        n.vx *= 0.8; n.vy *= 0.8;
        n.x += Math.max(-14, Math.min(14, n.vx));
        n.y += Math.max(-14, Math.min(14, n.vy));
      }
      this.alpha *= 0.986;
    }

    startLoop() {
      cancelAnimationFrame(this.rafId);
      const loop = (time) => {
        const active = this.alpha > 0.02 || this.dragSim || this.panStart;
        const motion = this.nodeMotion;
        if (motion) {
          const progress = this.dragSim || this.panStart ? 1 : Math.min(1, (time - (motion.start ??= time)) / 350);
          const blend = 1 - Math.pow(1 - progress, 3);
          for (const { node, from, x, y } of motion.moving) {
            node.x = from.x + (x - from.x) * blend;
            node.y = from.y + (y - from.y) * blend;
          }
          if (progress === 1) this.nodeMotion = null;
        } else if (active) this.step();
        const pan = this.centerMotion;
        if (pan && !this.dragSim && !this.panStart) {
          const progress = Math.min(1, (time - (pan.start ??= time)) / 340);
          const blend = 1 - Math.pow(1 - progress, 3);
          this.tx = pan.x + (pan.targetX - pan.x) * blend;
          this.ty = pan.y + (pan.targetY - pan.y) * blend;
          if (progress === 1) this.centerMotion = null;
        } else this.centerMotion = null;
        this.draw();
        this.drawScopeMotion(time);
        if (active || this.centerMotion || this.nodeMotion || this.scopeMotion) this.rafId = requestAnimationFrame(loop);
        else this.rafId = 0;
      };
      this.rafId = requestAnimationFrame(loop);
    }

    requestDraw() {
      if (!this.rafId) {
        this.draw();
      }
    }

    resizeCanvas() {
      if (!this.stageEl) return;
      const rect = this.stageEl.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return;
      const dpr = window.devicePixelRatio || 1;
      this.endScopeMotion();
      this.canvas.width = Math.round(rect.width * dpr);
      this.canvas.height = Math.round(rect.height * dpr);
      this.canvas.style.width = rect.width + "px";
      this.canvas.style.height = rect.height + "px";
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.w = rect.width;
      this.h = rect.height;
      this.clampGraphCardPosition();
      if (this.simNodes.length) { this.fitView(); this.requestDraw(); }
    }

    /** 把某个节点平移到视口中央(只在它跑到视口外时才动;不改变缩放)。
     *  画布固定整库之后,"选中"要靠这个把视线带过去,否则点了树里一行看不出变化。 */
    centerOn(path) {
      if (!this.w || !this.h) return;
      const sn = this.simById && this.simById.get(path);
      if (!sn) return;
      const sx = sn.x * this.k + this.tx, sy = sn.y * this.k + this.ty;
      const bounds = this.stageEl.getBoundingClientRect();
      const card = this.cardEl.getBoundingClientRect();
      const compact = this.contentEl.getBoundingClientRect().width < 720;
      const bottom = compact && this.cardEl.classList.contains("is-shown") && card.height > 0
        ? Math.max(90, card.top - bounds.top) : this.h;
      const pad = Math.min(55, bottom / 4, this.w / 4);
      if (sx > pad && sx < this.w - pad && sy > pad && sy < bottom - pad) return;
      const targetX = this.w / 2 - sn.x * this.k, targetY = bottom / 2 - sn.y * this.k;
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        this.tx = targetX; this.ty = targetY; this.requestDraw(); return;
      }
      this.centerMotion = { x: this.tx, y: this.ty, targetX, targetY };
      this.startLoop();
    }

    fitView() {
      if (!this.simNodes.length || !this.w) return;
      this.centerMotion = null;
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      for (const n of this.simNodes) {
        minx = Math.min(minx, n.x); maxx = Math.max(maxx, n.x);
        miny = Math.min(miny, n.y); maxy = Math.max(maxy, n.y);
      }
      const pad = 70;
      const bw = Math.max(maxx - minx, 1) + pad * 2;
      const bh = Math.max(maxy - miny, 1) + pad * 2;
      this.k = Math.min(Math.max(Math.min(this.w / bw, this.h / bh), 0.15), 1.8);
      this.tx = (this.w - bw * this.k) / 2 - minx * this.k + pad * this.k;
      this.ty = (this.h - bh * this.k) / 2 - miny * this.k + pad * this.k;
      if (this.graphMode === "timeline") {
        const column = this.timelineColumns.find(item => item.year === this.timelineYear);
        if (column) {
          this.k = Math.max(this.k, 0.8);
          this.tx = this.w / 2 - column.x * this.k;
        }
      }
      this.requestDraw();
    }

    wireCanvas() {
      const cv = this.canvas;
      const toWorld = (cx, cy, rect) => {
        const r = rect || cv.getBoundingClientRect();
        return { x: (cx - r.left - this.tx) / this.k, y: (cy - r.top - this.ty) / this.k };
      };
      const pick = (cx, cy, rect) => {
        const w = toWorld(cx, cy, rect);
        for (let i = this.simNodes.length - 1; i >= 0; i--) {
          const n = this.simNodes[i];
          const dx = w.x - n.x, dy = w.y - n.y;
          const r = n.r + 5 / this.k;
          if (dx * dx + dy * dy <= r * r) return n;
        }
        return null;
      };
      // 边拾取:点到线段距离(屏幕像素)
      const pickEdge = (cx, cy, rect) => {
        const r = rect || cv.getBoundingClientRect();
        const mx = cx - r.left, my = cy - r.top;
        let best = null, bestD = 7, bestD2 = 49;
        for (const e of this.simEdges) {
          if (this.hiddenTypes.has(e.type)) continue;
          // 结构边(层级/归属)不参与编辑,也不该抢节点的点击
          if (!this.editMode && e.type !== HIER_TYPE && e.type !== ATTR_TYPE) continue;
          if (this.editMode && (e.type === HIER_TYPE || e.type === ATTR_TYPE)) continue;
          const ax = e.a.x * this.k + this.tx, ay = e.a.y * this.k + this.ty;
          const bx = e.b.x * this.k + this.tx, by = e.b.y * this.k + this.ty;
          if (mx < Math.min(ax, bx) - bestD || mx > Math.max(ax, bx) + bestD ||
              my < Math.min(ay, by) - bestD || my > Math.max(ay, by) + bestD) continue;
          const dx = bx - ax, dy = by - ay;
          const len2 = dx * dx + dy * dy;
          let t = len2 ? ((mx - ax) * dx + (my - ay) * dy) / len2 : 0;
          t = Math.max(0, Math.min(1, t));
          const ex = mx - (ax + dx * t), ey = my - (ay + dy * t);
          const d2 = ex * ex + ey * ey;
          if (d2 < bestD2) { bestD2 = d2; bestD = Math.sqrt(d2); best = e; }
        }
        return best;
      };

      cv.addEventListener("pointerdown", (e) => {
        this.endScopeMotion();
        this.centerMotion = null;
        const hit = this.spacePan ? null : pick(e.clientX, e.clientY);
        cv.focus();
        cv.setPointerCapture(e.pointerId);
        this.downClient = { x: e.clientX, y: e.clientY };
        this.moved = false;
        if (hit) {
          this.dragSim = hit;
          hit.fixed = true;
        } else {
          this.panStart = { x: e.clientX, y: e.clientY, tx: this.tx, ty: this.ty };
        }
        this.startLoop();
      });

      cv.addEventListener("pointermove", (e) => {
        const r = cv.getBoundingClientRect();
        // 连线预览:记住鼠标位置画虚线
        if (this.linkSource) {
          const w = toWorld(e.clientX, e.clientY, r);
          this.mouseX = w.x; this.mouseY = w.y;
        }
        if (this.dragSim) {
          const w = toWorld(e.clientX, e.clientY, r);
          if (!this.timelineColumns?.length) {
            this.dragSim.x = w.x;
            this.dragSim.y = w.y;
          }
          if (Math.abs(e.clientX - this.downClient.x) + Math.abs(e.clientY - this.downClient.y) > 3) this.moved = true;
          this.requestDraw();
          return;
        }
        if (this.panStart) {
          this.tx = this.panStart.tx + (e.clientX - this.panStart.x);
          this.ty = this.panStart.ty + (e.clientY - this.panStart.y);
          this.requestDraw();
          return;
        }
        // 悬停:高亮邻居 + 提示(编辑模式下边也可悬停变粗)
        const prevHover = this.hoverSim;
        const hit = pick(e.clientX, e.clientY, r);
        this.hoverEdge = hit ? null : (this.editMode ? pickEdge(e.clientX, e.clientY, r) : null);
        if (hit !== prevHover) {
          this.hoverSim = hit;
          this.requestDraw();
        } else if (this.hoverEdge) {
          this.requestDraw();
        }
        if (hit) {
          if (hit !== prevHover) {
            this.tipEl.setText(entityLabel(hit.node));
            this.tipEl.addClass("is-shown");
            this.tipWidth = this.tipEl.offsetWidth;
          }
          const tw = this.tipWidth || 0;
          this.tipEl.style.left = Math.min(Math.max(e.clientX - r.left + 14, 4), Math.max(this.w - tw - 4, 4)) + "px";
          this.tipEl.style.top = (e.clientY - r.top + 16) + "px";
          cv.style.cursor = "pointer";
        } else {
          if (this.hoverEdge) cv.style.cursor = "pointer";
          else cv.style.cursor = this.linkSource ? "crosshair" : "";
          this.tipEl.removeClass("is-shown");
        }
      });

      cv.addEventListener("pointerup", (e) => {
        if (this.dragSim) {
          const hit = this.dragSim;
          hit.fixed = false;
          this.dragSim = null;
          this.alpha = Math.max(this.alpha, 0.35);
          if (!this.moved) {
            if (this.editMode) {
              // 编辑模式:点节点 = 连线流程(源 → 目标 → 类型工具栏)
              this.editTapNode(hit, e);
            } else if (hit.node.path === this.focused) {
              this.openNote(hit.node);   // 第一击:聚焦出详情卡;再点:直接打开笔记
            } else {
              this.focusNode(hit.node.path);
            }
          }
          this.startLoop();
        } else if (this.panStart && !this.moved && this.editMode) {
          // 编辑模式点空白:点到了边?→ 边菜单;点到了真空 → 取消连线
          const edge = pickEdge(e.clientX, e.clientY);
          if (edge) this.editTapEdge(edge, e);
          else if (this.linkSource) this.cancelLink();
        }
        this.panStart = null;
      });

      const cancelPointer = () => {
        if (this.dragSim) {
          this.dragSim.fixed = false;
          this.dragSim = null;
          this.alpha = Math.max(this.alpha, 0.25);
        }
        this.panStart = null;
        this.moved = false;
      };
      cv.addEventListener("pointercancel", cancelPointer);

      cv.addEventListener("pointerleave", () => {
        if (!this.dragSim && !this.panStart) {
          this.hoverSim = null;
          this.hoverEdge = null;
          this.tipEl.removeClass("is-shown");
          this.requestDraw();
        }
      });

      cv.addEventListener("dblclick", (e) => {
        const hit = pick(e.clientX, e.clientY);
        if (!hit) return;
        // 论文/笔记节点双击 = 打开笔记;索引节点双击 = 进入它的子树
        if (this.isIndexNode(hit.node)) this.selectNode(hit.node.path);
        else this.openNote(hit.node);
      });

      cv.addEventListener("wheel", (e) => {
        this.endScopeMotion();
        this.centerMotion = null;
        e.preventDefault();
        const r = cv.getBoundingClientRect();
        const mx = e.clientX - r.left, my = e.clientY - r.top;
        const f = Math.exp(-e.deltaY * 0.0016);
        const k2 = Math.min(Math.max(this.k * f, 0.12), 4);
        this.tx = mx - ((mx - this.tx) * k2) / this.k;
        this.ty = my - ((my - this.ty) * k2) / this.k;
        this.k = k2;
        this.requestDraw();
      }, { passive: false });
    }

    neighborsOf(id) {
      if (!this.neighborCache) this.neighborCache = new Map();
      const cached = this.neighborCache.get(id);
      if (cached) return cached;
      const s = new Set([id]);
      for (const e of this.simEdges) {
        if (this.hiddenTypes.has(e.type)) continue;
        if (e.src === id) s.add(e.dst);
        else if (e.dst === id) s.add(e.src);
      }
      this.neighborCache.set(id, s);
      return s;
    }

    draw() {
      const ctx = this.ctx;
      if (!ctx) return;
      const W = this.w || 0, H = this.h || 0;
      ctx.clearRect(0, 0, W, H);

      // 背景:极淡的径向渐晕。画布本身是"底",层次拉开后浅色球才不显脏
      // (图绘制研究里也强调"紧凑"——同样的信息占更小面积才看得清)。
      const gradKey = `${W}x${H}:${this.theme.bg}`;
      if (!this.bgGrad || this.bgGradKey !== gradKey) {
        const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.15, W / 2, H / 2, Math.max(W, H) * 0.75);
        g.addColorStop(0, this.theme.bg);
        g.addColorStop(1, mixHex(this.theme.bg, this.theme.text, 0.07));
        this.bgGrad = g;
        this.bgGradKey = gradKey;
      }
      ctx.fillStyle = this.bgGrad;
      ctx.fillRect(0, 0, W, H);

      if (!this.simNodes.length) return;
      ctx.save();
      ctx.translate(this.tx, this.ty);
      ctx.scale(this.k, this.k);

      for (const column of this.timelineColumns || []) {
        const top = -this.ty / this.k;
        const bottom = (H - this.ty) / this.k;
        ctx.strokeStyle = mixHex(this.theme.bg, this.theme.text, 0.24);
        ctx.lineWidth = 1 / this.k;
        ctx.beginPath(); ctx.moveTo(column.x, top + 25 / this.k); ctx.lineTo(column.x, bottom); ctx.stroke();
        ctx.fillStyle = this.theme.text;
        ctx.font = `${12 / this.k}px sans-serif`;
        ctx.textAlign = "center";
        ctx.fillText(column.year, column.x, top + 17 / this.k);
      }
      const hoverId = this.hoverSim ? this.hoverSim.id : null;
      const nb = hoverId ? this.neighborsOf(hoverId) : null;
      const focusId = this.focused;
      const bg = this.theme.bg;

      // ── 边:分两遍画 —— 结构底层(层级/归属/默认链接)先铺,关系边压在上面。
      // 混在一起画时,31 根层级辐条会把关系网切得读不出来。
      const drawEdgePass = (structural) => {
      for (const e of this.simEdges) {
        const isStruct = e.type === HIER_TYPE || e.type === ATTR_TYPE || e.type === PLAIN_TYPE;
        if (isStruct !== structural) continue;
        if (this.hiddenTypes.has(e.type)) continue;
        const meta = REL_META[e.type] || null;      // 只有真关系类型带箭头
        const isRel = !!meta;
        const color = meta ? meta.color
          : e.type === HIER_TYPE ? HIER_COLOR
          : e.type === PLAIN_TYPE ? PLAIN_COLOR : ATTR_COLOR;
        const hot = !hoverId || e.src === hoverId || e.dst === hoverId;
        const isSel = this.selEdge === e;
        const isHot = this.hoverEdge === e;
        // 悬停时:相关边提亮加粗,其余压到几乎看不见(视线的引导全靠这个)
        const baseAlpha = isRel
          ? (hoverId && hot ? EDGE_ALPHA.relHover : EDGE_ALPHA.rel)
          : e.type === HIER_TYPE ? EDGE_ALPHA_HIER
          : e.type === PLAIN_TYPE ? EDGE_ALPHA.plain : EDGE_ALPHA.attr;
        ctx.globalAlpha = isSel ? 0.95 : hot ? baseAlpha : 0.05;
        ctx.strokeStyle = color;
        ctx.lineWidth = isSel ? 3 : isHot ? 2.2
          : isRel ? (hoverId && hot ? EDGE_WIDTH.relHover : EDGE_WIDTH.rel)
          : e.type === HIER_TYPE ? EDGE_WIDTH_HIER
          : e.type === PLAIN_TYPE ? 1.15 : EDGE_WIDTH.other;
        // 默认链接用**长虚线**(5 实 4 空):一眼区别于实线,但不会虚到像噪点
        ctx.setLineDash(e.type === ATTR_TYPE ? [3, 4] : e.type === PLAIN_TYPE ? [5, 4] : []);
        // 端点落在**圆的边缘**而不是圆心:枢纽(索引节点)周围几十根辐条不再于圆心叠成一团,
        // 这是"减少枢纽杂乱"最省事也最有效的一招(Holten & van Wijk 的边捆绑也是为这件事)。
        const edx = e.b.x - e.a.x, edy = e.b.y - e.a.y;
        const ed = Math.max(Math.sqrt(edx * edx + edy * edy), 1);
        const eux = edx / ed, euy = edy / ed;
        const x1 = e.a.x + eux * (e.a.r + 1), y1 = e.a.y + euy * (e.a.r + 1);
        const x2 = e.b.x - eux * (e.b.r + 1), y2 = e.b.y - euy * (e.b.r + 1);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        // 箭头:只给有方向的边、只在线够长画得下时画(太短的边画箭头只会糊在一起)
        if (meta && !meta.symmetric && this.k > 0.5 && ed * this.k > 26) {
          ctx.setLineDash([]);
          ctx.globalAlpha = ctx.globalAlpha * 0.85;
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.moveTo(x2, y2);
          ctx.lineTo(x2 - eux * 4.5 - euy * 2, y2 - euy * 4.5 + eux * 2);
          ctx.lineTo(x2 - eux * 4.5 + euy * 2, y2 - euy * 4.5 - eux * 2);
          ctx.closePath();
          ctx.fill();
        }
      }
      };
      drawEdgePass(true);    // 结构层(淡)
      drawEdgePass(false);   // 关系层(压在上面)
      ctx.setLineDash([]);

      // 编辑模式:连线源高亮 + 到鼠标的预览虚线
      if (this.linkSource) {
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.arc(this.linkSource.x, this.linkSource.y, this.linkSource.r + 5, 0, Math.PI * 2);
        ctx.strokeStyle = this.theme.accent;
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(this.linkSource.x, this.linkSource.y);
        ctx.lineTo(this.mouseX, this.mouseY);
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // ── 节点:填充是**去饱和**的类别色,饱和度只留给"当前关心的那几个" ────
      for (const n of this.simNodes) {
        const isGhost = this.sub && this.sub.ghosts && this.sub.ghosts.has(n.id);
        const isFocus = n.id === focusId, isHover = n.id === hoverId;
        const nearHover = !!nb && nb.has(n.id);
        const lit = !hoverId || nearHover;
        const active = isFocus || isHover || nearHover;     // 提亮的那批
        const unreachable = n.node.resourceOk === false;
        const base = (lit ? 1 : 0.16) * (unreachable ? 0.4 : 1);
        const pure = this.nodeColor(n.node);
        const r = n.r * (isHover ? 1.12 : 1);               // 悬停微微放大:手感反馈
        const ringW = (px, cap = 0.35) => Math.min(px / this.k, n.r * cap);
        ctx.beginPath();
        ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
        if (this.isIndexNode(n.node)) {
          // 索引/容器节点:描边的"白心"圈(心填底色,连到它的边才不会被看见穿过)。
          // 描边默认统一灰;用户单独配过色的(nodeColors)用那个颜色 —— 树点/图例同源。
          ctx.globalAlpha = base;
          ctx.fillStyle = bg;
          ctx.fill();
          ctx.strokeStyle = pure;
          ctx.lineWidth = ringW(isFocus || isHover ? 6 : 5);
          ctx.stroke();
        } else {
          // 论文节点:默认 = 类别色混背景(柔和);被关心时 = 纯色 + 一圈同色柔光
          ctx.globalAlpha = base * (isGhost ? GHOST_ALPHA : active ? 1 : NODE_ALPHA);
          ctx.fillStyle = isGhost ? mixHex(pure, bg, GHOST_SOFTEN)
            : active ? pure : mixHex(pure, bg, NODE_SOFTEN);
          if (active) { ctx.shadowColor = pure; ctx.shadowBlur = 7; }
          ctx.fill();
          ctx.shadowBlur = 0;
          ctx.globalAlpha = base;          // 描边用不透明底色:球边始终清晰,不被半透明带糊
          ctx.strokeStyle = bg;
          ctx.lineWidth = ringW(1.4, 0.18);
          ctx.stroke();
        }
        // 边界节点：内部不纳管，用虚线外圈标记（ENTITY_MODEL §4.2）
        if (n.node.boundary) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + 4 / this.k, 0, Math.PI * 2);
          ctx.setLineDash([3 / this.k, 3 / this.k]);
          ctx.strokeStyle = this.theme.faint;
          ctx.globalAlpha = base * 0.8;
          ctx.lineWidth = 1.2 / this.k;
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
        }
        if (isFocus) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + 6 / this.k, 0, Math.PI * 2);
          ctx.strokeStyle = this.theme.accent;
          ctx.globalAlpha = base * 0.24;
          ctx.lineWidth = Math.min(5 / this.k, n.r * 0.48);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + 5 / this.k, 0, Math.PI * 2);
          ctx.globalAlpha = base * 0.92;
          ctx.lineWidth = Math.min(1.8 / this.k, n.r * 0.22);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
      ctx.restore();

      // ── 标签:画在**屏幕坐标**里(缩放时字号不变),按重要性排序后贪心避让 ──
      this.drawLabels(ctx);
    }

    /**
     * 标签层。三条规矩(都是为了让文字不糊在一起):
     *  1. 在屏幕坐标系里画 —— free 画随 zoom 变大变小,读起来很难受;
     *  2. 按优先级排:悬停 > 选中 > 索引节点 > 其它,谁重要谁先占位置;
     *  3. 用 AABB 贪心避让,放不下就不画(那条悬停时再看)—— 这是"遮挡"的正解;
     *  4. 描边用背景色,任何球上都能读清。
     */
    drawLabels(ctx) {
      if (!this.simNodes.length || !this.k) return;
      const hoverId = this.hoverSim ? this.hoverSim.id : null;
      const nb = hoverId ? this.neighborsOf(hoverId) : null;
      const focusId = this.focused;
      const showAll = this.k > 0.72;   // 进到一个方向里就该看得见论文名,门槛别太高
      const items = [];
      for (const n of this.simNodes) {
        const isGhost = this.sub && this.sub.ghosts && this.sub.ghosts.has(n.id);
        const isHover = n.id === hoverId, isFocus = n.id === focusId;
        const nearHover = !!nb && nb.has(n.id);
        if (hoverId && !nearHover) continue;                 // 悬停时只标它这一圈
        if (isGhost && !isHover && !isFocus) continue;        // 幽灵点默认不标
        const isIndex = this.isIndexNode(n.node);
        if (!isHover && !isFocus && !isIndex && !showAll) continue;
        const pri = isHover ? 0 : isFocus ? 1 : isIndex ? 2 : 3;
        items.push({ n, isHover, isFocus, isIndex, pri });
      }
      items.sort((a, b) => a.pri - b.pri || b.n.r - a.n.r);
      const placed = [];
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      let drawn = 0;
      for (const it of items) {
        if (drawn >= 42) break;                               // 上限:再多就必然互相盖(避让会兜住)
        const { n, isHover, isFocus, isIndex } = it;
        const title = n.node.kind === "paper" ? paperDisplayTitle(entityLabel(n.node)) : entityLabel(n.node);
        const label = truncate(title, isIndex ? 28 : 24);
        const font = (isIndex || isHover || isFocus ? "600 " : "") + "11px -apple-system, 'PingFang SC', sans-serif";
        ctx.font = font;
        const wpx = ctx.measureText(label).width;
        const sx = n.x * this.k + this.tx;
        const sy = n.y * this.k + this.ty + (n.r * (isHover ? 1.12 : 1)) * this.k + 6;
        const box = { x: sx - wpx / 2 - 3, y: sy - 2, w: wpx + 6, h: 15 };
        if (!labelFits(box, placed)) continue;
        placed.push(box);
        drawn++;
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = this.theme.bg;
        ctx.globalAlpha = 0.95;
        ctx.strokeText(label, sx, sy);
        ctx.fillStyle = (isHover || isFocus) ? this.theme.text : this.theme.faint;
        ctx.fillText(label, sx, sy);
      }
      ctx.globalAlpha = 1;
      ctx.textBaseline = "alphabetic";
    }
  }

  function describeLibrary(index, schema) {
      const sc = schema || DEFAULT_SCHEMA;
      const instances = [];
      const boundaries = [];
      const unreachable = [];
      for (const n of index.nodes.values()) {
        if (!n.kind) continue;
        const kindSpec = (sc.kinds || {})[n.kind] || {};
        const depth = n.depth || kindSpec.default_depth || "self";
        const inst = { path: n.path, kind: n.kind, depth, title: n.title || n.basename };
        if (n.locator) inst.locator = n.locator;
        if (n.resourceOk === false) {
          inst.resource_ok = false;
          inst.resource_error = n.resourceError || "unknown";
          unreachable.push({ path: n.path, locator: n.locator, error: n.resourceError || "unknown" });
        }
        instances.push(inst);
        if (depth !== "full") boundaries.push(n.path);
      }
      return {
        schema_version: sc.schema_version || 1,
        kinds: Object.values(sc.kinds || {}),
        fields: sc.fields || [],
        unknown: sc.unknown || {},
        instances,
        boundaries,
        unreachable,
        operations: ["create", "update", "move", "link", "archive"],
      };
  }
  function showLibraryResources(app, index) {
      const bad = [...index.nodes.values()].filter((n) => n.resourceOk === false);
      const remote = [...index.nodes.values()].filter((n) => n.locator && n.resourceOk === null);
      const modal = new Modal(app);
      styleModal(modal);
      modal.titleEl.setText("检查资源");
      modal.contentEl.createEl("p", { text:
        `有 ${bad.length} 处本地资源暂时打不开，另有 ${remote.length} 处远程资源尚未检查。` });
      const list = modal.contentEl.createEl("div", { cls: "pnx-resource-list" });
      for (const n of bad) {
        const row = list.createDiv({ cls: "pnx-resource-row is-error" });
        row.createSpan({ text: entityLabel(n) });
        row.createSpan({ cls: "pnx-resource-why", text: `${n.resourceError || "unknown"} · ${n.locator}` });
      }
      for (const n of remote) {
        const row = list.createDiv({ cls: "pnx-resource-row" });
        row.createSpan({ text: entityLabel(n) });
        row.createSpan({ cls: "pnx-resource-why", text: `远程 · ${n.locator}` });
      }
      const close = modal.contentEl.createEl("button", { cls: "mod-cta" });
      close.setText("关闭");
      close.addEventListener("click", () => modal.close());
      modal.open();
      return modal;
  }
  function showLibraryDescription(app, data) {
      const json = JSON.stringify(data, null, 2);
      const modal = new Modal(app);
      styleModal(modal);
      modal.titleEl.setText("库结构");
      const pre = modal.contentEl.createEl("pre", { cls: "pnx-describe" });
      pre.setText(json);
      const row = modal.contentEl.createDiv({ cls: "pnx-form-actions" });
      const copy = row.createEl("button", { cls: "mod-cta" });
      copy.setText("复制 JSON");
      copy.addEventListener("click", () => navigator.clipboard.writeText(json).then(
        () => new Notice("已复制 describe JSON"),
        () => new Notice("复制失败")));
      const close = row.createEl("button");
      close.setText("关闭");
      close.addEventListener("click", () => modal.close());
      modal.open();
      return modal;
  }

  /** UI facade for the shared data service; never constructs an ItemView. */
  class LibraryActions {
    constructor(app, plugin) { this.app = app; this.plugin = plugin; }
    async reindex() {
      const state = await libraryService(this.plugin).snapshot();
      this.index = state.index;
      this.schema = state.schema;
    }
    async openAddPaper(opts = {}) {
      return openPaperImport(this.plugin, (payload) => this.addPaperFromPdf(payload), opts);
    }
    async addPaperFromPdf(payload) {
      const result = await libraryService(this.plugin).importPaper(payload);
      if (payload.newDirection) await this.plugin.ensureDirectionColor(result.direction.name);
      try { await this.plugin.refreshBrowseViews(); }
      catch (error) { new Notice("论文已保存，刷新页面后即可看到。" ); }
      return result;
    }
    describeJSON() { return describeLibrary(this.index, this.schema); }
    showDescribe() { return showLibraryDescription(this.app, this.describeJSON()); }
    showUnreachable() { return showLibraryResources(this.app, this.index); }
  }

  const HomeView = createHomeView({ ItemView, Notice, setIcon, HOME_VIEW_TYPE, PINAKES_ICON_ID, READING_UNREAD, homeArtwork, LibraryActions, libraryService, paperSearch, activityLog, animateContent, viewDirectionCatalog, discoveryInput,
    readOverview: text => browseNoteSnapshot(text).overview });

  /** Native collection view. Works without templates, Dataview, or pre-created index notes. */
  const LibraryView = createLibraryView({ ItemView, Notice, Modal, setIcon, LIBRARY_VIEW_TYPE, PINAKES_ICON_ID, READING_UNREAD, DEFAULT_SCHEMA, LibraryActions, libraryService, parseFrontmatter, kindOfPath, mkBtn, styleModal, viewDirectionCatalog, animateContent, Component, Scope, MarkdownRenderer, hasReadableSection });
  const AiChatView = createAiChatView({ ItemView, Modal, styleModal, setIcon, Notice, renderMath: obsidian.renderMath,
    finishRenderMath: obsidian.finishRenderMath, loadMathJax: obsidian.loadMathJax });
  const AiEditView = createAiEditView({ ItemView, setIcon, animateContent, renderMath: obsidian.renderMath,
    finishRenderMath: obsidian.finishRenderMath, loadMathJax: obsidian.loadMathJax });

  /** 选择题弹窗:列出候选,回车/点击即选中(Obsidian 的原生属性面板没有下拉类型,用它补) */
  class PickModal extends SuggestModal {
    constructor(app, placeholder, items, onPick) {
      super(app);
      styleModal(this);
      this.items = items;
      this.onPick = onPick;
      this.setPlaceholder(placeholder);
    }
    getSuggestions(query) {
      const q = (query || "").trim().toLowerCase();
      if (!q) return this.items;
      return this.items.filter((i) => i.label.toLowerCase().includes(q));
    }
    renderSuggestion(item, el) { el.setText(item.label); }
    onChooseSuggestion(item) { Promise.resolve(this.onPick(item.value)).catch((error) => new Notice(error.message)); }
  }

  /** 查 arXiv API 拿权威元数据(标题/作者/摘要)。失败静默返回 null —— 本地解析兜底。 */
  async function fetchArxivMeta(id) {
    try {
      const res = await requestUrl({
        url: `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id)}`,
      });
      if (res.status !== 200) return null;
      const xml = res.text || "";
      const entry = (xml.match(/<entry>([\s\S]*?)<\/entry>/) || [])[1] || "";
      const pick = (tag) => {
        const m = entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\/${tag}>`));
        return m ? m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "";
      };
      const title = pick("title");
      const abstract = pick("summary");
      const authors = [...entry.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => m[1].trim()).join(", ");
      if (!title && !abstract) return null;
      return { title, authors, abstract, year: pick("published").slice(0, 4) };
    } catch (e) {
      return null;
    }
  }

  async function fetchDoiMeta(doi) {
    try {
      const result = await requestUrl({ url: `https://api.crossref.org/works/${encodeURIComponent(doi)}` });
      const metadata = result.status === 200 ? result.json?.message : null;
      if (!metadata) return null;
      const title = typeof metadata.title?.[0] === "string" ? metadata.title[0].replace(/<[^>]+>/g, " ").trim() : "";
      const year = metadata.published?.["date-parts"]?.[0]?.[0] ?? metadata.issued?.["date-parts"]?.[0]?.[0];
      const authors = Array.isArray(metadata.author) ? metadata.author.map(author =>
        [author.given, author.family].filter(Boolean).join(" ") || author.name || "").filter(Boolean).join(", ") : "";
      return title ? { title, year: Number.isInteger(year) ? String(year) : "", authors } : null;
    } catch (_) { return null; }
  }

  function paperClassificationFields(box, domains, domainPath = "") {
    const field = (label, tag, attr) => {
      const area = box.createEl("label", { cls: "pnx-field" });
      area.createSpan({ cls: "pnx-field-label" }).setText(label);
      const control = tag === "select" ? area.createSpan({ cls: "pnx-select-wrap" }) : area;
      return { area, input: control.createEl(tag, { cls: "pnx-form-input", attr }) };
    };
    const select = domains.length ? field("大类别", "select", { "aria-label": "大类别" }).input : null;
    if (select) {
      select.createEl("option", { text: "新建大类别", attr: { value: "" } });
      for (const entry of domains) select.createEl("option", { text: entry.label, attr: { value: entry.path } });
      select.value = domains.some((entry) => entry.path === domainPath) ? domainPath : "";
    }
    const domain = field("新大类别", "input", { "aria-label": "新大类别名称", placeholder: "输入大类别名称", type: "text" });
    domain.area.toggle(!select?.value);
    select?.addEventListener("change", () => domain.area.toggle(!select.value));
    const direction = field("研究方向", "input", { "aria-label": "新研究方向名称", placeholder: "输入研究方向名称", type: "text" }).input;
    return () => ({ domainPath: select?.value || "", domain: domain.input.value.trim(), direction: direction.value.trim() });
  }

  const AddPaperModal = createAddPaperModal({ Modal, Notice, setIcon, styleModal, paperClassificationFields, guessFromPdf, extractPaperInfo, fetchArxivMeta, fetchDoiMeta });

  async function rememberDirection(plugin, direction) {
    const history = plugin.settings.recentDirections || [];
    plugin.settings.recentDirections = [direction.path, ...history.filter(path => path !== direction.path)].slice(0, 5);
    try { await plugin.saveData(plugin.settings); }
    catch (error) { console.warn("Pinakes: could not save recent directions", error); }
  }

  async function openPaperImport(plugin, onSubmit, opts = {}) {
    const service = libraryService(plugin);
    const state = await service.snapshot();
    const catalog = await viewDirectionCatalog(plugin, state);
    const firstPaper = ![...state.index.nodes.values()].some(node => node.kind === "paper");
    const modal = new AddPaperModal(plugin.app, catalog, async payload => {
      const result = await onSubmit(payload);
      await rememberDirection(plugin, result.direction);
      return result;
    }, {
      ...opts, firstPaper, recents: plugin.settings.recentDirections || [],
      openPaper: (path) => plugin.openBrowse(path),
      attachPdf: (path, file) => plugin.openPdfDialog(path, file),
      batchImport: payload => service.importPaper(payload),
      batchImported: async direction => {
        if (direction) {
          await plugin.ensureDirectionColor(direction.name).catch(console.warn);
          await rememberDirection(plugin, direction);
        }
        await plugin.refreshBrowseViews().catch(console.warn);
      },
    });
    modal.open();
    return modal;
  }

  /** 单行文本输入弹窗(新建方向、新建论文都要一个名字)。回车 = 确认。 */
  class PromptModal extends Modal {
    constructor(app, title, placeholder, initial, onSubmit, submitLabel = "创建") {
      super(app);
      styleModal(this);
      this.title = title;
      this.placeholder = placeholder;
      this.initial = initial || "";
      this.onSubmit = onSubmit;
      this.submitLabel = submitLabel;
    }
    onOpen() {
      this.contentEl.createEl("h3").setText(this.title);
      const input = this.contentEl.createEl("input", { type: "text", cls: "pnx-prompt-input" });
      input.placeholder = this.placeholder;
      input.value = this.initial;
      const submit = () => {
        const v = input.value.trim();
        if (!v) return;
        this.close();
        this.onSubmit(v);
      };
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); submit(); }
      });
      const row = this.contentEl.createDiv({ cls: "pnx-prompt-row" });
      const ok = row.createEl("button", { cls: "mod-cta" });
      ok.setText(this.submitLabel);
      ok.addEventListener("click", submit);
      const cancel = row.createEl("button");
      cancel.setText("取消");
      cancel.addEventListener("click", () => this.close());
      window.setTimeout(() => { input.focus(); input.select(); }, 50);
    }
    onClose() { this.contentEl.empty(); }
  }

  /** 独立阅读弹窗，不依赖图谱是否打开。 */
  const PaperCardModal = createPaperCardModal({ Modal, Notice, Component, TFile, MarkdownRenderer, setIcon, styleModal, VIEW_TYPE, READING_UNREAD, readingSession, paperDrafts: plugin => plugin.paperDrafts ||= createPaperDrafts(plugin.app.vault), editConflict, animateContent, hasReadableSection, browseNoteSnapshot, patchBrowseNote, parseFrontmatter, splitFrontmatter, patchScalarField, posixDirname, libraryService, yamlValue,
    saveTitle: (title, year) => year ? `【${year}】${title.replace(/^【\d{4}】\s*/, "")}` : title });

  class ExplorerSettingTab extends PluginSettingTab {
    constructor(app, plugin) {
      super(app, plugin);
      this.plugin = plugin;
    }
    hide() { this.plugin.updater?.detach(); }
    display() {
      const { containerEl } = this;
      containerEl.empty();
      if (this.plugin.updater) this.plugin.updater.render(containerEl, Setting);
      else containerEl.createEl("h3").setText("Pinakes");
      new Setting(containerEl)
        .setName("根笔记")
        .setDesc("层级树的起点(vault 内相对路径)")
        .addText((t) => t.setValue(this.plugin.settings.rootNote).onChange(async (v) => {
          this.plugin.settings.rootNote = v.trim() || DEFAULT_SETTINGS.rootNote;
          await this.plugin.saveData(this.plugin.settings);
        }));
      const engine = translationEngine(this.plugin.settings);
      new Setting(containerEl).setName("PDF 翻译")
        .setDesc(engine === "local" ? "本机需运行 LibreTranslate 并安装中英文模型。"
          : engine === "deepl" ? "选文或本页文字发送至 DeepL，使用独立字符额度。"
            : "使用当前对话模型，消耗模型额度。可改用专用翻译服务。")
        .addDropdown(dropdown => dropdown.addOptions(translationEngines).setValue(engine).onChange(async value => {
          this.plugin.settings.pdfTranslation = value;
          await this.plugin.saveData(this.plugin.settings);
          this.display();
        }));
      new Setting(containerEl).setName("双语对照缓存")
        .setDesc("本机保留最多 16 MiB 译文。清除后重新进入对照模式时需要重新翻译，已保存的批注不受影响。")
        .addButton(button => button.setButtonText("清除译文缓存").onClick(async () => {
          try {
            await clearTranslationCache(this.plugin);
            new Notice("已清除译文缓存。");
          } catch (_) { new Notice("未能清除全部译文缓存，请检查插件目录权限。"); }
        }));
      if (engine === "local") new Setting(containerEl).setName("本机端口")
        .setDesc("只连接 127.0.0.1，默认使用 5001。")
        .addText(input => input.setPlaceholder("5001").setValue(this.plugin.settings.pdfTranslationPort || "")
          .onChange(async value => {
            this.plugin.settings.pdfTranslationPort = value.trim();
            await this.plugin.saveData(this.plugin.settings);
          }));
      if (engine === "deepl") new Setting(containerEl).setName("DeepL API 密钥")
        .setDesc("仅用于翻译。密钥明文保存在本库插件设置中，请勿分享 data.json。")
        .addText(input => {
          input.inputEl.type = "password";
          input.setValue(this.plugin.settings.pdfDeepLKey || "").onChange(async value => {
            this.plugin.settings.pdfDeepLKey = value.trim();
            await this.plugin.saveData(this.plugin.settings);
          });
        });
      containerEl.createEl("h3", { text: "AI 对话" });
      new Setting(containerEl).setName("保存到本机")
        .setDesc("关闭后新聊天只在内存中保留，重新开启也不会补写这些聊天。")
        .addToggle(toggle => toggle.setValue(this.plugin.settings.aiSaveChats !== false).onChange(async value => {
          this.plugin.settings.aiSaveChats = value;
          this.plugin.chatSessions.setPersistence(value);
          for (const { view } of this.plugin.app.workspace.getLeavesOfType(AI_CHAT_VIEW_TYPE)) {
            if (view.session && !value && !view.session.temporary) view.showSession(this.plugin.chatSessions.get(view.context));
          }
          await this.plugin.saveData(this.plugin.settings);
        }));
      new Setting(containerEl).setName("清除对话记录")
        .setDesc("清除本库的对话、归档和草稿。")
        .addButton(button => button.setButtonText("清除记录…").onClick(() => this.plugin.confirmClearAiChats()));
      const activeProvider = this.plugin.settings.aiProvider === "openai" ? "openai" : "codex";
      new Setting(containerEl)
        .setName("模型服务方式")
        .setDesc("选择本机 Codex CLI，或任意 OpenAI 兼容 HTTP API（支持独立网页/App 同源配置）。")
        .addDropdown(dropdown => dropdown
          .addOption("codex", "本机 Codex CLI")
          .addOption("openai", "OpenAI 兼容 API")
          .setValue(activeProvider)
          .onChange(async value => {
            this.plugin.settings.aiProvider = value;
            await this.plugin.saveData(this.plugin.settings);
            this.display();
          }));
      if (activeProvider === "openai") {
        new Setting(containerEl)
          .setName("API Base URL")
          .setDesc("填写兼容端点地址，通常以 /v1 结尾，例如 https://api.openai.com/v1。")
          .addText(input => input.setPlaceholder("https://api.openai.com/v1").setValue(this.plugin.settings.aiApiBaseUrl || "").onChange(async value => {
            this.plugin.settings.aiApiBaseUrl = value.trim();
            await this.plugin.saveData(this.plugin.settings);
          }));
        new Setting(containerEl)
          .setName("API Key")
          .setDesc("仅保存在本机插件设置中，不会随导出包或版本库分享。")
          .addText(input => {
            input.inputEl.type = "password";
            input.setPlaceholder("sk-...").setValue(this.plugin.settings.aiApiKey || "").onChange(async value => {
              this.plugin.settings.aiApiKey = value.trim();
              await this.plugin.saveData(this.plugin.settings);
            });
          });
        new Setting(containerEl)
          .setName("默认模型")
          .setDesc("例如 gpt-4o-mini、deepseek-chat 或本地 Ollama 模型名。")
          .addText(input => input.setPlaceholder("gpt-4o-mini").setValue(this.plugin.settings.aiApiModel || "").onChange(async value => {
            this.plugin.settings.aiApiModel = value.trim();
            await this.plugin.saveData(this.plugin.settings);
          }));
      } else {
        new Setting(containerEl)
          .setName("Codex CLI 路径")
          .setDesc("留空时自动查找本机 Codex。")
          .addText(input => input.setPlaceholder("自动查找").setValue(this.plugin.settings.aiExecutable).onChange(async value => {
            this.plugin.settings.aiExecutable = value.trim();
            await this.plugin.saveData(this.plugin.settings);
          }));
        new Setting(containerEl)
          .setName("Codex 配置目录")
          .setDesc("留空时沿用 Codex 默认目录。使用自定义目录时填写绝对路径。")
          .addText(input => input.setPlaceholder("默认目录").setValue(this.plugin.settings.aiConfigDirectory).onChange(async value => {
            this.plugin.settings.aiConfigDirectory = value.trim();
            await this.plugin.saveData(this.plugin.settings);
          }));
        new Setting(containerEl)
          .setName("模型")
          .setDesc("留空时沿用 Codex 配置。推理使用 Codex 登录的账号和模型服务。")
          .addText(input => input.setPlaceholder("默认模型").setValue(this.plugin.settings.aiModel).onChange(async value => {
            this.plugin.settings.aiModel = value.trim();
            await this.plugin.saveData(this.plugin.settings);
          }));
      }
      const probe = new Setting(containerEl).setName("连接检查").setDesc("检查当前模型服务配置和可用模型。模型试答会发送一条样例消息。");
      probe.addButton(button => {
        button.setButtonText("检查连接").onClick(async () => {
          button.setDisabled(true);
          let client;
          try {
            client = this.plugin.createAiClient();
            await client.connect();
            const result = await client.listModels();
            new Notice(`连接与配置可用。已读取 ${result.models.length} 个模型。`);
          } catch (error) { new Notice(error.message); }
          finally { client?.close(); button.setDisabled(false); }
        });
      }).addButton(button => {
        button.setButtonText("模型试答").onClick(async () => {
          button.setDisabled(true);
          let client;
          try {
            client = this.plugin.createAiClient();
            let probeModel = "";
            let autoPicked = false;
            if (activeProvider === "openai" && !String(this.plugin.settings.aiApiModel || "").trim()) {
              const catalog = await client.listModels();
              probeModel = catalog.defaultModel || catalog.models[0]?.id || "";
              if (!probeModel) throw new Error("未读取到可用模型，请先填写默认模型名。");
              autoPicked = true;
            }
            const reply = await client.ask("Reply with OK only. This is a connection test.", undefined, probeModel ? { model: probeModel } : {});
            if (!reply.text) throw new Error("模型未返回文字。");
            new Notice(autoPicked ? `模型 ${probeModel} 已返回样例回复。` : "当前模型已返回样例回复。");
          } catch (error) { new Notice(error.message); }
          finally { client?.close(); button.setDisabled(false); }
        });
      });
    }
  }

  class ExplorerPlugin extends Plugin {
    get discovery() { return this.paperDiscovery ||= createPaperDiscovery(this, Math.random); }

    async onload() {
      this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
      if (Object.hasOwn(this.settings, "libraryDensity") || Object.hasOwn(this.settings, "aiLauncher")) {
        delete this.settings.libraryDensity;
        delete this.settings.aiLauncher;
        this.saveData(this.settings).catch(error => console.warn("Pinakes: could not clear retired preferences", error));
      }
      installPdfReader(this, { ItemView, setIcon, Notice });
      this.chatSessions = createChatSessions(this.app.vault, {
        persist: this.settings.aiSaveChats, onError: message => new Notice(message),
      });
      const vaultPath = () => this.app.vault.adapter.getBasePath?.();
      this.aiScheduledTasks = createScheduledTasks({
        storage: createTaskStorage(this.app.vault),
        ready: () => Boolean(vaultPath()),
        run: (task, execution) => runScheduledTask(task, { ...execution, vaultPath: vaultPath(), settings: this.settings }),
        onError: message => new Notice(message),
      });
      this.register(() => {
        this.aiScheduledTasks.close();
        this.aiSchedulesModal?.close();
      });
      this.paperDrafts = createPaperDrafts(this.app.vault);
      this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
        if (!oldPath) return;
        this.chatSessions.rename(oldPath, file.path);
        this.discovery.rekey(oldPath, file.path).catch(() => {});
        return this.paperDrafts.rename(oldPath, file.path).catch(console.warn);
      }));
      try { await activityLog(this).init(); }
      catch (error) { this.reportActivityError(error); }
      if (typeof window !== "undefined" && this.registerDomEvent) {
        this.registerDomEvent(window, "focus", () => activityLog(this).recheck());
      }
      this.registerEvent(this.app.vault.on("create", file => activityLog(this).schedule(file, true)));
      this.registerEvent(this.app.vault.on("modify", file => activityLog(this).schedule(file)));
      this.registerEvent(this.app.vault.on("rename", (file, oldPath) => activityLog(this).rename(file, oldPath)));
      this.registerEvent(this.app.vault.on("delete", file => activityLog(this).remove(file)));
      this.register(() => {
        this.chatSessions.close();
        this.app.workspace.detachLeavesOfType?.(AI_CHAT_VIEW_TYPE);
        if (this.paperSearch && typeof this.paperSearch.clear === "function") this.paperSearch.clear();
        this.library?.clear?.();
        this.directionCatalog = null;
        this.cachedSchema = null;
        activityLog(this).dispose().catch(error => this.reportActivityError(error));
      });
      let libraryRefresh;
      this.register(() => clearTimeout(libraryRefresh));
      for (const event of ["create", "modify", "delete", "rename"]) {
        this.registerEvent(this.app.vault.on(event, (file, oldPath) => {
          if (file?.extension !== "md" && !oldPath && !(file?.children && event === "delete")) return;
          libraryService(this).invalidateRecord(file, oldPath);
          paperSearch(this).invalidate();
          clearTimeout(libraryRefresh);
          libraryRefresh = setTimeout(async () => {
            try { await this.refreshBrowseViews(); }
            catch (error) { console.warn("Pinakes: refresh after vault change failed", error); }
            for (const { view: home } of this.app.workspace.getLeavesOfType(HOME_VIEW_TYPE)) {
              if (home.search?.getAttribute("aria-expanded") === "true") home.scheduleSuggestions();
            }
          }, 250);
        }));
      }
      if (typeof addIcon === "function") addIcon(PINAKES_ICON_ID, PINAKES_ICON_SVG);
      if (typeof obsidian.requireApiVersion === "function" && this.manifest?.id === "pinakes-explorer") {
        this.updater = require("./plugin-updates").pluginUpdater(this, obsidian);
      }
      this.addSettingTab(new ExplorerSettingTab(this.app, this));
      this.registerView(VIEW_TYPE, (leaf) => new ExplorerView(leaf, this));
      this.registerView(HOME_VIEW_TYPE, (leaf) => new HomeView(leaf, this));
      this.registerView(LIBRARY_VIEW_TYPE, (leaf) => new LibraryView(leaf, this));
      this.registerView(AI_CHAT_VIEW_TYPE, leaf => new AiChatView(leaf, this));
      this.registerView(AI_EDIT_VIEW_TYPE, leaf => new AiEditView(leaf, this));
      const workspace = this.app.workspace;
      this.register(() => workspace.detachLeavesOfType?.(AI_EDIT_VIEW_TYPE));
      this.registerEvent(workspace.on("active-leaf-change", leaf => this.trackAiLeaf(leaf)));
      this.registerEvent(workspace.on("file-open", file => {
        const recent = workspace.getMostRecentLeaf?.(workspace.rootSplit);
        const leaf = [workspace.activeLeaf, recent].find(candidate => candidate?.view?.file === file);
        if (leaf) this.trackAiLeaf(leaf);
      }));
      this.app.workspace.onLayoutReady(() => {
        const runDueTasks = () => this.aiScheduledTasks.tick();
        this.registerInterval(globalThis.setInterval(runDueTasks, 15000));
        void runDueTasks();
        const saveAiChats = () => this.chatSessions.flush();
        document.defaultView?.addEventListener("pagehide", saveAiChats);
        this.trackAiLeaf(workspace.getMostRecentLeaf?.(workspace.rootSplit) || workspace.activeLeaf);
        const selectionChanged = () => {
          const leaf = this.aiContentLeaf;
          if (leaf === workspace.activeLeaf && leaf) {
            const context = this.contextFromLeaf(leaf);
            if (context?.selection) this.setAiContext(context, leaf);
          }
        };
        let scrollRefresh;
        const contentScrolled = event => {
          const leaf = this.aiContentLeaf;
          if (!leaf?.view?.contentEl?.contains(event.target)) return;
          clearTimeout(scrollRefresh);
          scrollRefresh = setTimeout(() => this.trackAiLeaf(leaf, false), 140);
        };
        const contentClicked = event => {
          if (event.target?.closest?.(".pnx-chat, .modal-container")) return;
          if (!event.target?.closest?.(".workspace-split.mod-root .workspace-tab-header, .workspace-leaf-content > .view-content")) return;
          globalThis.requestAnimationFrame(() => {
            const active = workspace.activeLeaf;
            if (active?.view?.contentEl?.contains(event.target) || event.target.closest(".workspace-split.mod-root .workspace-tab-header")) {
              this.trackAiLeaf(workspace.getMostRecentLeaf?.(workspace.rootSplit) || active);
            }
          });
        };
        document.addEventListener("selectionchange", selectionChanged);
        document.addEventListener("scroll", contentScrolled, true);
        document.addEventListener("pointerup", contentClicked, true);
        this.register(() => {
          clearTimeout(scrollRefresh);
          document.removeEventListener("selectionchange", selectionChanged);
          document.removeEventListener("scroll", contentScrolled, true);
          document.removeEventListener("pointerup", contentClicked, true);
          document.defaultView?.removeEventListener("pagehide", saveAiChats);
        });
      });
      this.addRibbonIcon(PINAKES_ICON_ID, "Pinakes 首页", () => this.activateHome());
      this.addCommand({ id: "open-home", name: "打开首页", callback: () => this.activateHome() });
      this.addCommand({ id: "search-home", name: "搜索论文与研究方向", hotkeys: [{ modifiers: ["Mod"], key: "K" }],
        checkCallback: checking => {
          const view = this.app.workspace.activeLeaf?.view;
          if (view?.getViewType() !== HOME_VIEW_TYPE || view.noSearchTargets) return false;
          if (!checking) view.search?.focus();
          return true;
        },
      });
      this.addCommand({ id: "browse-papers", name: "刷一刷论文", callback: () => this.openDiscovery() });
      this.noteCardActions = new Map();
      const refreshNoteCards = () => this.refreshNoteCardActions();
      for (const event of ["file-open", "active-leaf-change", "layout-change"])
        this.registerEvent(this.app.workspace.on(event, refreshNoteCards));
      for (const event of ["rename", "delete"])
        this.registerEvent(this.app.vault.on(event, refreshNoteCards));
      this.app.workspace.onLayoutReady(refreshNoteCards);
      this.register(() => {
        for (const entry of this.noteCardActions.values()) entry.button.remove();
        this.noteCardActions.clear();
      });
      this.addCommand({ id: "return-paper-card", name: "返回当前论文卡片", checkCallback: checking => {
        const view = this.app.workspace.activeLeaf?.view;
        if (!this.isPaperNoteView(view)) return false;
        if (!checking) this.returnToPaperCard(view);
        return true;
      } });
      this.addCommand({ id: "open-library", name: "打开论文库", callback: () => this.activateLibrary("papers") });
      this.addCommand({ id: "open-paper-index", name: "打开论文分类索引", callback: () => this.openPaperIndex() });
      this.addCommand({ id: "create-paper-classification", name: "新建研究方向", callback: () => this.openPaperClassification() });
      this.addCommand({ id: "attach-current-library", name: "导入与导出", callback: () => this.openLibraryAttachment() });
      this.addCommand({ id: "ai-guide", name: "高级：复制论文收录指令", callback: () => this.openAiGuide() });
      this.addCommand({ id: "copy-paper-ai-task", name: "高级：复制当前论文的 AI 指令", checkCallback: checking => {
        const path = this.browseModal?.file?.path || this.readAiContext()?.path;
        if (!path || !["paper", "pdf"].includes(this.readAiContext()?.type)) return false;
        if (!checking) this.openPaperAiTask(path);
        return true;
      } });
      this.addCommand({ id: "ai-chat", name: "打开 AI 对话", callback: () => this.revealAiChat() });
      this.addCommand({ id: "ai-scheduled-tasks", name: "管理 AI 定时任务", callback: () => this.openAiScheduledTasks() });
      this.addCommand({ id: "check-library", name: "检查论文库", callback: () => this.openLibraryCheck() });
      this.addCommand({ id: "open-queue", name: "打开阅读队列", callback: () => this.activateLibrary("queue") });
      this.addCommand({ id: "recover-operations", name: "恢复未完成操作", callback: () => this.openRecovery() });
      // Read only public Markdown View state. Store no document body in plugin settings.
      const capture = () => {
        if (this.browseModal) return;
        const leaf = this.app.workspace.activeLeaf;
        const view = leaf && leaf.view;
        if (!view || view.getViewType() !== "markdown" || !view.file) return;
        const file = view.file;
        const fm = this.app.metadataCache?.getFileCache(file)?.frontmatter || {};
        if ((fm.kind || kindOfPath(this.cachedSchema || DEFAULT_SCHEMA, file.path)) !== "paper") return;
        const state = typeof view.getState === "function" ? view.getState() : {};
        const title = fm.title || file.basename;
        const mode = state.mode || "preview";
        const scroll = Number.isFinite(state.scroll) ? state.scroll : undefined;
        const prev = this.nativeReading;
        const prevState = prev?.position?.state;
        if (prev && prev.path === file.path && prev.title === title &&
            prevState?.mode === mode && prevState?.scroll === scroll) return;
        const next = { path: file.path, title,
          position: { kind: "markdown", state: { mode, ...(scroll !== undefined ? { scroll } : {}) } } };
        this.nativeReading = next;
        readingSession(this).remember(file.path, this.nativeReading.title, this.nativeReading.position).catch((error) => new Notice("阅读位置暂未保存：" + error.message));
      };
      this.registerEvent(this.app.workspace.on("active-leaf-change", () => {
        if (this.nativeReading && !this.browseModal) readingSession(this).remember(this.nativeReading.path, this.nativeReading.title, this.nativeReading.position).catch(() => {});
        this.nativeReading = null; capture();
      }));
      this.registerEvent(this.app.workspace.on("file-open", capture));
      this.registerInterval(globalThis.setInterval(capture, 2500));
      this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
        const history = this.settings.readingHistory || [];
        if (history.some((entry) => entry.path === oldPath || entry.path.startsWith(oldPath + "/")))
          readingSession(this).rekey(oldPath, file.path).catch((error) => new Notice("阅读记录路径暂未保存：" + error.message));
        const domains = this.settings.homeDomainOrder;
        if (Array.isArray(domains) && domains.some(path => typeof path === "string" && (path === oldPath || path.startsWith(oldPath + "/")))) {
          const order = domains.map(path => typeof path === "string" && (path === oldPath || path.startsWith(oldPath + "/"))
            ? file.path + path.slice(oldPath.length) : path);
          this.saveHomeDomainOrder(order).catch(error => new Notice("首页分类顺序暂未保存：" + error.message));
        }
      }));
      this.register(() => { if (this.browseModal) this.browseModal.close(); });
      this.app.workspace.onLayoutReady(() => {
        const active = this.app.workspace.activeLeaf?.view;
        const type = active?.getViewType();
        // Respect a restored document or graph instead of taking focus after startup.
        if (!this.settings.welcomed && (!active || type === "empty" || type === HOME_VIEW_TYPE ||
          active.file?.path === this.settings.rootNote)) {
          this.activateHome().catch(error => new Notice(error.message));
        }
        libraryService(this).pendingOperations().then((operations) => {
          if (operations.length) new Notice(`有 ${operations.length} 项未完成操作，可在首页点击“恢复未完成操作”。`);
        }).catch((error) => new Notice(error.message));
      });
      this.addCommand({ id: "open-explorer", name: "打开关系图谱", callback: () => this.activateView() });
      this.addCommand({
        id: "check-resources",
        name: "检查资源",
        callback: async () => {
          await this.activateView();
          const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE);
          const view = leaves.length ? leaves[0].view : null;
          if (view && view.showUnreachable) view.showUnreachable();
        },
      });
      this.addCommand({
        id: "describe-schema",
        name: "查看库结构",
        callback: async () => {
          await this.activateView();
          const leaves = this.app.workspace.getLeavesOfType(VIEW_TYPE);
          const view = leaves.length ? leaves[0].view : null;
          if (view && view.showDescribe) view.showDescribe();
        },
      });
      this.addCommand({
        id: "add-paper",
        name: "添加论文",
        callback: async () => {
          const home = await this.activateHome();
          await home.perform(() => home.libraryAction((library) => library.openAddPaper({ allowNoPdf: true })));
        },
      });
      // 笔记侧的"选择题":属性面板只能打字,这里给真正的候选列表(对当前打开的笔记生效)。
      // 轴按 schema 的 status_field 自动切换:论文出「阅读状态」,想法出「阶段」——
      // 命令名保持通用,弹窗标题跟着轴走。
      this.addCommand({
        id: "set-reading",
        name: "设置当前笔记的状态",
        checkCallback: (checking) => {
          const file = this.app.workspace.getActiveFile();
          if (!file || file.extension !== "md") return false;
          if (!checking) {
            const kind = kindOfPath(this.schema || DEFAULT_SCHEMA, file.path);
            const axisField = statusFieldOf(this.schema || DEFAULT_SCHEMA, kind);
            if (axisField === STAGE_FIELD) {
              new PickModal(this.app, "阶段…",
                IDEA_STAGES.map((s) => ({ label: s.label, value: s.key })),
                (value) => this.setNoteField(file, STAGE_FIELD, value)).open();
            } else {
              new PickModal(this.app, "阅读状态…",
                this.readingOptions(), (value) => this.setNoteField(file, "reading", value)).open();
            }
          }
          return true;
        },
      });
      this.addCommand({
        id: "set-importance",
        name: "设置当前笔记的重要度",
        checkCallback: (checking) => {
          const file = this.app.workspace.getActiveFile();
          if (!file || file.extension !== "md") return false;
          if (!checking) {
            const items = [];
            for (let i = IMPORTANCE_MIN; i <= IMPORTANCE_MAX; i++) items.push({ label: `${i} — ${"●".repeat(i)}`, value: i });
            new PickModal(this.app, "重要度…", items, (value) => this.setNoteField(file, "importance", value)).open();
          }
          return true;
        },
      });
    }

    reportActivityError(error) {
      if (this.activityError === error.message) return;
      this.activityError = error.message;
      new Notice("论文操作不受影响，但活跃度暂未保存：" + error.message);
    }

    async recordActivity(type, id) {
      try { await activityLog(this).record(type, id); this.activityError = null; }
      catch (error) { this.reportActivityError(error); }
    }

    async trackActivityFile(file, created = false) {
      try { await activityLog(this).observe(file, created); this.activityError = null; }
      catch (error) { this.reportActivityError(error); }
    }

    async guardActivity(paths) {
      try {
        const release = await activityLog(this).guard(paths);
        return async () => { try { await release(); } catch (error) { this.reportActivityError(error); } };
      } catch (error) { this.reportActivityError(error); return async () => {}; }
    }

    isPaperNoteView(view) {
      if (view?.getViewType() !== "markdown" || !view.file) return false;
      const file = view.file;
      if (this.app.vault.getAbstractFileByPath(file.path) !== file) return false;
      const fm = this.app.metadataCache?.getFileCache(file)?.frontmatter || {};
      return (fm.kind || kindOfPath(this.cachedSchema || DEFAULT_SCHEMA, file.path)) === "paper";
    }

    refreshNoteCardActions() {
      this.noteCardActions ||= new Map();
      const views = new Set(this.app.workspace.getLeavesOfType("markdown").map(leaf => leaf.view));
      for (const [view, entry] of this.noteCardActions || []) {
        if (!views.has(view) || !this.isPaperNoteView(view)) {
          entry.button.remove();
          this.noteCardActions.delete(view);
        }
      }
      for (const view of views) {
        if (!this.isPaperNoteView(view) || typeof view.addAction !== "function") continue;
        let entry = this.noteCardActions.get(view);
        if (entry) {
          if (entry.file !== view.file) { entry.file = view.file; entry.position = null; }
          continue;
        }
        const button = view.addAction("arrow-left", "返回论文卡片", () => this.returnToPaperCard(view));
        button.addClass("pnx-note-card-return");
        button.setAttribute("role", "button");
        button.setAttribute("tabindex", "0");
        button.setAttribute("aria-label", "返回论文卡片");
        button.createSpan({ cls: "pnx-note-card-return-label" }).setText("返回论文卡片");
        button.addEventListener("keydown", event => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            this.returnToPaperCard(view);
          }
        });
        this.noteCardActions.set(view, { button, file: view.file, position: null, busy: false });
      }
    }

    async returnToPaperCard(view) {
      if (!this.isPaperNoteView(view) || this.browseModal) return;
      const entry = this.noteCardActions?.get(view);
      if (entry?.busy) return;
      const file = view.file;
      if (entry) { entry.busy = true; entry.button.setAttribute("aria-busy", "true"); }
      try {
        await view.save();
        if (view.file !== file || !this.isPaperNoteView(view)) return;
        this.openBrowse(file.path, false, entry?.file === file ? entry.position : null);
      } catch (error) { new Notice("暂时无法返回论文卡片：" + error.message); }
      finally {
        if (entry) { entry.busy = false; entry.button.removeAttribute("aria-busy"); }
      }
    }

    openBrowse(initialPath = null, resume = false, initialPosition = null, context = {}) {
      if (this.browseModal) return;
      context = { mode: initialPath ? "library" : "shuffle", ...context };
      this.nativeReading = null;
      const prior = { context: this.readAiContext(), leaf: this.aiContentLeaf };
      this.browseModal = new PaperCardModal(this.app, this, initialPath, resume, initialPosition, context);
      this.browseModal.aiReturn = prior;
      this.browseModal.open();
      return this.browseModal;
    }

    restoreAiAfterCard(card) {
      if (!card.aiReturn || card.aiKeepContext) return;
      const { leaf, context } = card.aiReturn;
      this.setAiContext(this.contextFromLeaf(leaf) || context, leaf);
    }

    async browseSchema() { this.cachedSchema = await libraryService(this).schema(); return this.cachedSchema; }

    async openSearchMatch(path, match, context = {}, kind = "paper") {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) throw new Error("笔记已移动或删除，请重新搜索。");
      if (kind === "paper" && !match) return this.openBrowse(path, false, null, { mode: "search", ...context });
      const text = await this.app.vault.read(file);
      const location = findSearchLine(text, match);
      if (kind === "paper") {
        if (!location) return this.openBrowse(path, false, null, { mode: "search", ...context });
        const parsed = browseNoteSnapshot(text);
        for (const name of ["overview", "notes"]) {
          const section = parsed[name + "Section"];
          if (section && location.offset >= section.start && location.offset < section.end)
            return this.openBrowse(path, false, null, { mode: "search", ...context, searchTarget: { name, term: match.term } });
        }
      }
      return this.openPaperNote(file, false, null, location ? match : null);
    }

    async openPaperNote(file, resume = false, cardPosition = null, match = null, heading = "") {
      if (!file) throw new Error("笔记已移动或删除，请刷新列表。" );
      const saved = resume ? readingSession(this).position(file.path) : null;
      const leaf = this.app.workspace.getLeaf("tab");
      await leaf.openFile(file, heading ? { eState: { subpath: "#" + heading } }
        : match ? { state: { mode: "source" } }
        : saved?.kind === "markdown" ? { state: saved.state } : undefined);
      const editor = leaf.view?.editor;
      if (match && editor) {
        const position = findSearchLine(editor.getValue(), match);
        if (position) {
          const from = { line: position.line, ch: 0 };
          const to = { line: position.line, ch: position.length };
          editor.setSelection(from, to);
          editor.scrollIntoView({ from, to }, true);
        }
      }
      this.refreshNoteCardActions();
      const cardAction = this.noteCardActions?.get(leaf.view);
      if (cardAction) cardAction.position = cardPosition;
      const fm = parseFrontmatter(await this.app.vault.read(file));
      this.trackAiLeaf(leaf);
      const state = leaf.view && typeof leaf.view.getState === "function" ? leaf.view.getState() : {};
      const position = saved?.kind === "markdown" ? saved : { kind: "markdown", state: {
        mode: state.mode || "preview", ...(Number.isFinite(state.scroll) ? { scroll: state.scroll } : {}),
      } };
      if ((fm.kind || kindOfPath(await this.browseSchema(), file.path)) === "paper")
        await readingSession(this).remember(file.path, fm.title || file.basename, position);
      return leaf;
    }

    async paperDiscoveryInput() {
      const state = await libraryService(this).snapshot({ reuseRecords: true });
      return discoveryInput(state, await viewDirectionCatalog(this, state), this.app.vault);
    }

    async discoverInScope(scope) {
      const home = await this.activateHome({ preserveCurrent: true });
      home.selectDiscovery({ scope });
      home.featured.scrollIntoView?.({ block: "nearest" });
      home.featured.focus();
    }

    async openDiscovery() {
      const home = await this.activateHome({ preserveCurrent: true });
      if (home.featuredPath) return home.openDiscovery();
      home.featured.focus();
    }

    refreshDiscoveryHome() {
      for (const { view } of this.app.workspace.getLeavesOfType(HOME_VIEW_TYPE)) view.refresh().catch(console.warn);
    }

    async openPaperIndex() {
      const state = await libraryService(this).ensurePaperStructure({ withIndexes: true });
      const library = [...state.index.nodes.values()].find((node) => node.kind === "library");
      const file = library && this.app.vault.getAbstractFileByPath(library.path);
      if (!file) throw new Error("找不到论文分类索引。");
      await this.app.workspace.getLeaf("tab").openFile(file);
    }

    async createPaperClassification(category, { reveal = true } = {}) {
      const result = await libraryService(this).createPaperClassification(category);
      await this.ensureDirectionColor(result.dirName);
      if (reveal) await this.refreshBrowseViews().catch(console.warn);
      return result;
    }

    async ensureDirectionColor(dirName) {
      const adapter = this.app.vault.adapter;
      const graphPath = `${this.app.vault.configDir || ".obsidian"}/graph.json`;
      try {
        if (await adapter.exists(graphPath)) {
          const graph = JSON.parse(await adapter.read(graphPath));
          const groups = graph.colorGroups ||= [];
          const query = `path:"${dirName}"`;
          if (!groups.some((group) => group.query === query)) {
            const used = groups.map((group) => group.color?.rgb).filter((color) => typeof color === "number").map(rgbIntToHex);
            const hex = pickGraphColor(used);
            if (hex) {
              groups.push({ query, color: { a: 1, rgb: parseInt(hex.slice(1), 16) } });
              await adapter.write(graphPath, JSON.stringify(graph, null, 2) + "\n");
            }
          }
        }
      } catch (_) { /* Graph appearance is optional; the indexes are already saved. */ }
    }

    openResearchAction(entry, action) {
      return openResearchAction(this, { ...managementDeps, Component, MarkdownRenderer, animateContent, hasReadableSection,
        splitFrontmatter, patchScalarField, browseNoteSnapshot, patchBrowseNote, stages: IDEA_STAGES },
        libraryService(this), entry, action);
    }

    async addPapersToTopic(path, paths) {
      const result = await libraryService(this).addTopicPapers(path, paths);
      if (result.added) this.offerUndo(`已为专题关联 ${result.added} 篇论文`, async () => {
        await result.undo();
        await this.refreshBrowseViews().catch(console.warn);
      });
      await this.refreshBrowseViews().catch(console.warn);
    }

    async openTopicForPapers(paths) {
      const service = libraryService(this);
      return openManagementDialog(this.app, managementDeps, "加入专题", async dialog => {
        const { content, el, button, closeButton, close, isOpen } = dialog;
        const state = await service.snapshot({ reuseRecords: true });
        if (!isOpen()) return;
        const row = el(content, "label", "pnx-field");
        el(row, "span", "pnx-field-label", `为 ${paths.length} 篇论文选择专题`);
        const select = el(row, "select", "pnx-form-input");
        select.createEl("option", { text: "新建专题", attr: { value: "" } });
        for (const node of state.index.nodes.values()) {
          if (node.kind === "topic") {
            const record = state.records.find(item => item.path === node.path);
            if (record && !parseFrontmatter(record.content).archived)
              select.createEl("option", { text: entityLabel(node), attr: { value: node.path } });
          }
        }
        closeButton();
        button(dialog.footerActions, "继续", async () => {
          if (!select.value) {
            close();
            this.openResearchNoteForm("topic", "", { paperPaths: paths });
            return;
          }
          const path = select.value;
          await this.addPapersToTopic(path, paths);
          close();
        }, { primary: true });
      });
    }

    openResearchNoteForm(kind, parentPath = "", seed = {}) {
      const modal = new Modal(this.app); styleModal(modal);
      modal.setTitle(kind === "topic" ? "新建专题" : "记录想法");
      const input = modal.contentEl.createEl("input", { type: "text", cls: "pnx-prompt-input", attr: { "aria-label": "名称", placeholder: kind === "topic" ? "想研究的问题" : "想法名称" } });
      if (seed.paperPaths?.length) modal.contentEl.createDiv({ text: `关联 ${seed.paperPaths.length} 篇论文` });
      let readingNotes;
      if (kind === "idea" && seed.readingNotes?.trim()) {
        const row = modal.contentEl.createEl("label", { cls: "pnx-field" });
        row.createSpan({ text: "摘录阅读随记" });
        readingNotes = row.createEl("textarea", { cls: "pnx-research-notes" });
        readingNotes.value = seed.readingNotes.trim();
      }
      const parentRow = modal.contentEl.createDiv({ cls: "pnx-form-row" });
      parentRow.createSpan({ cls: "pnx-form-key" }).setText("所属上级");
      const parentSelect = parentRow.createEl("select", { attr: { "aria-label": "所属上级" } });
      parentSelect.createEl("option", { text: "顶层", attr: { value: "" } });
      if (parentPath) {
        parentSelect.createEl("option", { text: parentPath.split("/").pop().replace(/\.md$/i, ""), attr: { value: parentPath } });
        parentSelect.value = parentPath;
      }
      const pkgRow = modal.contentEl.createEl("label", { cls: "pnx-form-row" });
      const pkgCheck = pkgRow.createEl("input", { type: "checkbox" });
      pkgRow.createSpan({ text: kind === "topic" ? "作为专题分组（索引目录）创建" : "作为方案包（索引目录）创建" });
      const error = modal.contentEl.createDiv({ cls: "pnx-form-error", attr: { role: "status" } });
      const actions = modal.contentEl.createDiv({ cls: "pnx-form-actions" });
      const cancel = actions.createEl("button"); cancel.setText("取消"); cancel.addEventListener("click", () => modal.close());
      const create = actions.createEl("button", { cls: "mod-cta" }); create.setText("创建");
      let saving = false;
      const close = modal.close.bind(modal);
      modal.close = () => { if (!saving) close(); };
      libraryService(this).snapshot().then(state => {
        const allowed = kind === "topic" ? ["topic_package", "topic"] : ["idea_package", "idea"];
        const libKind = kind === "topic" ? "topic_library" : "idea_library";
        const libNode = [...state.index.nodes.values()].find(n => n.kind === libKind);
        const current = parentSelect.value;
        parentSelect.empty();
        parentSelect.createEl("option", { text: "顶层", attr: { value: "" } });
        const added = new Set();
        const walk = (node, depth) => {
          if (!node || added.has(node.path) || !allowed.includes(node.kind)) return;
          added.add(node.path);
          const prefix = depth > 0 ? "　".repeat(depth) + "└ " : "";
          parentSelect.createEl("option", { text: prefix + entityLabel(node), attr: { value: node.path } });
          for (const childPath of node.children || []) walk(state.index.nodes.get(childPath), depth + 1);
        };
        if (libNode) {
          for (const childPath of libNode.children || []) walk(state.index.nodes.get(childPath), 0);
        } else {
          for (const node of state.index.nodes.values()) if (allowed.includes(node.kind)) walk(node, 0);
        }
        if (current && added.has(current)) parentSelect.value = current;
      }).catch(() => {});
      const submit = async () => {
        if (saving) return;
        saving = create.disabled = cancel.disabled = true;
        let path;
        try {
          path = await libraryService(this).createResearchNote(kind, input.value, {
            parentPath: parentSelect.value,
            asPackage: pkgCheck.checked,
            paperPaths: seed.paperPaths,
            readingNotes: readingNotes?.value,
          });
        } catch (e) {
          error.setText(e.message);
          saving = create.disabled = cancel.disabled = false;
          return;
        }
        close();
        await this.refreshBrowseViews().catch(console.warn);
        try {
          await this.openPaperNote(this.app.vault.getAbstractFileByPath(path));
        } catch (e) {
          new Notice("笔记已创建，打开失败：" + e.message);
        }
      };
      create.addEventListener("click", submit);
      input.addEventListener("keydown", event => {
        if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        submit();
      });
      modal.open(); input.focus();
      return modal;
    }

    async openPaperClassification(domainPath = "") {
      const service = libraryService(this);
      const state = await service.snapshot();
      const modal = new Modal(this.app);
      styleModal(modal);
      modal.setTitle("新建研究方向");
      const fields = modal.contentEl.createDiv({ cls: "pnx-add-row pnx-classification-fields" });
      const readCategory = paperClassificationFields(fields, directionCatalog(service, state).domains, domainPath);
      const status = modal.contentEl.createDiv({ attr: { role: "status" } });
      const actions = modal.contentEl.createDiv({ cls: "pnx-form-actions" });
      const button = actions.createEl("button", { cls: "mod-cta", text: "新建研究方向" });
      button.addEventListener("click", async () => {
        if (button.disabled) return;
        button.disabled = true;
        try {
          await this.createPaperClassification(readCategory());
          modal.close();
        } catch (error) {
          status.setText(error.message);
          button.disabled = false;
        }
      });
      modal.open();
      return modal;
    }

    async refreshBrowseViews() {
      const workspace = this.app.workspace;
      const graph = workspace.getLeavesOfType(VIEW_TYPE);
      const home = workspace.getLeavesOfType(HOME_VIEW_TYPE);
      const library = workspace.getLeavesOfType(LIBRARY_VIEW_TYPE);
      if (!graph.length && !home.length && !library.length) return;
      const version = (this.browseRefreshVersion || 0) + 1;
      this.browseRefreshVersion = version;
      const state = await libraryService(this).snapshot({ reuseRecords: true });
      if (version !== this.browseRefreshVersion) return;
      await Promise.all([
        ...graph.map(leaf => leaf.view.reindexAndRender?.(state)),
        ...home.map(leaf => leaf.view.refresh?.(state)),
        ...library.map(leaf => leaf.view.refresh?.(state)),
      ]);
    }

    /** 阅读状态候选:内置四档 + 用户自定义 */
    readingOptions() {
      const items = READING_DEFAULTS.map((s) => ({ label: s.label, value: s.key }));
      for (const s of this.settings.readingStates || []) {
        if (s && s.key && !items.some((i) => i.value === s.key)) items.push({ label: s.label || s.key, value: s.key });
      }
      return items;
    }

    /** 写当前笔记的状态字段(视图没开也能用;视图那边靠 vault 事件自动同步) */
    async setNoteField(file, field, value) {
      try {
        await this.app.vault.process(file, (text) => patchScalarField(text, field, value));
        await this.trackActivityFile(file);
        libraryService(this).invalidateRecord(file);
        await this.refreshBrowseViews().catch(console.warn);
        new Notice(`${file.basename}:${field === "importance" ? "重要度 = " + value : "阅读状态 = " + value}`);
      } catch (err) {
        new Notice("写入失败:" + err.message);
        throw err;
      }
    }

    async activateLibrary(mode = "papers", filters = null) {
      let leaf = this.app.workspace.getLeavesOfType(LIBRARY_VIEW_TYPE)[0];
      if (!leaf) {
        leaf = this.app.workspace.getLeaf("tab");
        await leaf.setViewState({ type: LIBRARY_VIEW_TYPE, active: true, state: { mode, filters: filters || {} } });
      } else {
        await leaf.loadIfDeferred?.();
        if (filters || leaf.view.mode !== mode) await leaf.view.showMode(mode, filters ?? undefined);
        else await leaf.view.refresh();
      }
      await this.app.workspace.revealLeaf(leaf);
      this.trackAiLeaf(leaf);
      return leaf.view;
    }

    openLibraryAttachment({ importMode = false } = {}) {
      return openBundleModal(this, managementDeps, libraryService(this), importMode, () => paperSearch(this).invalidate());
    }

    openAiGuide() {
      return openAiGuide(this, managementDeps, libraryService(this));
    }

    openAiScheduledTasks(draft = "") {
      this.aiSchedulesModal?.close();
      this.aiSchedulesModal = openScheduledTasks(this, managementDeps, draft);
    }

    aiFullAccessDirectory() {
      return this.settings.aiProvider !== "openai" ? this.app.vault.adapter.getBasePath?.() : undefined;
    }

    createAiClient({ tools = true, fullAccess = false } = {}) {
      const fullAccessCwd = fullAccess ? this.aiFullAccessDirectory() : undefined;
      if (fullAccess && !fullAccessCwd) throw new Error("当前连接不支持本机 Codex 完全访问。");
      return createAiProvider(this.settings, { fullAccessCwd, tools });
    }

    async aiConnectionVersion() {
      return aiProviderVersion(this.settings);
    }

    openAiSettings() {
      this.app.setting.open();
      this.app.setting.openTabById(this.manifest.id);
    }

    confirmClearAiChats() {
      const modal = new Modal(this.app);
      styleModal(modal);
      modal.setTitle("清除本库的 AI 对话");
      modal.onOpen = () => {
        modal.contentEl.createEl("p", { text: "所有对话、归档和未发送草稿都会删除。此操作无法撤销。" });
        const actions = modal.contentEl.createDiv({ cls: "pnx-form-actions" });
        actions.createEl("button", { text: "取消" }).addEventListener("click", () => modal.close());
        actions.createEl("button", { text: "清除记录", cls: "mod-warning" }).addEventListener("click", () => {
          try {
            this.chatSessions.clear();
            for (const { view } of this.app.workspace.getLeavesOfType(AI_CHAT_VIEW_TYPE)) {
              if (view.session) view.showSession(this.chatSessions.get(view.context));
            }
            modal.close();
            new Notice("已清除本库的 AI 对话记录。");
          } catch (_) { new Notice("无法清除全部记录，请检查本地文件权限后重试。"); }
        });
      };
      modal.open();
    }

    identifyAiFile(file) {
      const fm = this.app.metadataCache?.getFileCache(file)?.frontmatter || {};
      const title = fm.title || file.basename;
      return { path: file.path, title: typeof title === "string" ? title : file.basename, basename: file.basename,
        kind: fm.kind || kindOfPath(this.cachedSchema || DEFAULT_SCHEMA, file.path) };
    }

    contextFromLeaf(leaf) {
      const view = leaf?.view;
      const type = view?.getViewType?.();
      if (type === HOME_VIEW_TYPE) return GENERAL;
      if (type === LIBRARY_VIEW_TYPE) return libraryContext(view);
      if (type === VIEW_TYPE) return nodeContext(view.index?.nodes.get(view.focused || view.selected));
      if (type === "markdown" || type === "pdf") return fileContext(view, this.app, file => this.identifyAiFile(file)) || (view.file ? GENERAL : null);
      return null;
    }

    setAiContext(context, leaf = null) {
      if (!context) return;
      this.aiContext = context;
      this.aiContentLeaf = leaf;
      const view = this.app.workspace.getLeavesOfType(AI_CHAT_VIEW_TYPE)[0]?.view;
      if (view?.input) view.setContext(this.aiContext);
    }

    trackAiLeaf(leaf, interacted = true) {
      if (!leaf || this.browseModal) return;
      if (!interacted && leaf !== this.app.workspace.activeLeaf && leaf !== this.aiContentLeaf) return;
      const context = this.contextFromLeaf(leaf);
      if (context) this.setAiContext(context, leaf);
    }

    readAiContext() {
      const card = this.browseModal;
      if (card?.file) {
        const selection = card.contentEl.ownerDocument?.getSelection?.();
        const selected = selection?.anchorNode && card.contentEl.contains(selection.anchorNode) &&
          card.contentEl.contains(selection.focusNode) ? selection.toString().trim().slice(0, 5000) : "";
        return { ...nodeContext({ ...this.identifyAiFile(card.file), title: card.title?.textContent || card.file.basename, kind: "paper" }), selection: selected };
      }
      const workspace = this.app.workspace;
      const leaf = this.aiContentLeaf || (!this.aiContext && (workspace.getMostRecentLeaf?.(workspace.rootSplit) || workspace.activeLeaf));
      const refreshed = this.contextFromLeaf(leaf);
      if (!refreshed) return this.aiContext || GENERAL;
      const prior = this.aiContext;
      const retainSelection = prior?.type === refreshed.type && prior.pdf === refreshed.pdf &&
        contextKey(prior) === contextKey(refreshed) && this.app.workspace.activeLeaf !== this.aiContentLeaf;
      return refreshed.selection || !retainSelection ? refreshed : { ...refreshed, selection: prior.selection, selectionPage: prior.selectionPage };
    }

    async buildAiTurn(context, question, attachments, previous, editTarget, { fullAccess = false, requestPdf = false } = {}) {
      const { vault } = this.app;
      let plan;
      let noteText;
      const edit = !fullAccess && wantsNoteEdit(context, question);
      if (edit) {
        const target = editTarget || context;
        const file = target.path && vault.getAbstractFileByPath(target.path);
        const kind = file?.extension === "md" && this.identifyAiFile(file).kind;
        if (!file || !["paper", "topic", "direction"].includes(kind))
          throw new Error("请先打开要编辑的论文笔记、专题或方向综述。");
        noteText = await vault.read(file);
        plan = noteEditPlan({ ...target, type: target.type === "pdf" ? "pdf" : kind }, question, file, noteText);
        if (evidenceCleanupRequest(question)) {
          const localEdit = buildEvidenceCleanup(plan);
          if (localEdit) return { localEdit };
        }
      }
      const allowedAttachments = edit ? attachments.filter(item => item.type !== "idea") : attachments;
      const prepared = await buildChatTurn({ service: libraryService(this), vault, parseFrontmatter }, context, question, allowedAttachments, previous);
      if (allowedAttachments.length !== attachments.length)
        prepared.warnings = [...(prepared.warnings || []), "私人想法摘录未用于此次正文修改。"];
      if (["paper", "pdf"].includes(context.type) && (edit || requestPdf || wantsFullPaper(question))) {
        const note = context.path && vault.getAbstractFileByPath(context.path);
        const text = note?.extension === "md" ? edit && plan?.file === note ? noteText : await vault.read(note) : "";
        const name = text && parseFrontmatter(text).pdf;
        const path = context.pdf || (typeof name === "string" && name && !/[\\/]/.test(name) && posixDirname(note.path) + "/" + name);
        const pdf = path && vault.getAbstractFileByPath(path);
        if (pdf?.extension === "pdf") prepared.fullPdf = { path: pdf.path, title: context.title, file: pdf };
      }
      if (plan) prepared.editPlan = plan;
      return prepared;
    }

    annotationText(descriptor, signal, progress) {
      return require("./ai/annotation-flow.js").annotationText(this, obsidian, descriptor.file, signal, progress);
    }

    readAiFullPdf(descriptor) {
      if (this.app.vault.getAbstractFileByPath(descriptor.path) !== descriptor.file)
        throw new Error("关联 PDF 已移动或被替换，请重新确认资料范围。");
      return indexPdf(this.app.vault, { path: descriptor.path, title: descriptor.title });
    }

    async getAiSkills() {
      const custom = await loadCustomSkills(this.app.vault, obsidian.parseYaml);
      return mergeSkills(custom);
    }

    capturePdfPageCanvas(pdfPath, page) {
      try {
        const leaves = this.app.workspace.getLeavesOfType?.("pdf") || [];
        const leaf = leaves.find(item => item.view?.file?.path === pdfPath || item.getViewState?.()?.state?.file === pdfPath);
        const container = leaf?.view?.contentEl;
        const canvas = container?.querySelector?.(`.page[data-page-number="${page}"] canvas`);
        if (!canvas || !canvas.width || !canvas.height) return null;
        const maxWidth = 1400;
        if (canvas.width > maxWidth && typeof document !== "undefined") {
          const scaled = document.createElement("canvas");
          const ratio = maxWidth / canvas.width;
          scaled.width = maxWidth;
          scaled.height = Math.round(canvas.height * ratio);
          const ctx = scaled.getContext("2d");
          if (ctx) {
            ctx.drawImage(canvas, 0, 0, scaled.width, scaled.height);
            return scaled.toDataURL("image/jpeg", 0.82);
          }
        }
        return canvas.toDataURL("image/jpeg", 0.82);
      } catch (_) {
        return null;
      }
    }

    renderAiPdfPageImage(pdfPath, page) {
      return renderPdfPageImage(this.app.vault, pdfPath, page, {
        captureDomCanvas: (targetPath, targetPage) => this.capturePdfPageCanvas(targetPath, targetPage),
      });
    }

    async openPdfPage(pdfPath, page) {
      const { vault, workspace } = this.app;
      const pdf = pdfPath && vault.getAbstractFileByPath(pdfPath);
      if (pdf?.extension !== "pdf") throw new Error("找不到对应的关联 PDF。");
      const existing = workspace.getLeavesOfType("pdf")
        .find(leaf => leaf.view?.file === pdf || leaf.getViewState?.()?.state?.file === pdf.path);
      const leaf = existing || workspace.getLeaf("tab");
      if (Number.isInteger(page) && page > 0) {
        await leaf.openFile(pdf, { eState: { subpath: `#page=${page}` } });
      } else if (!existing) await leaf.openFile(pdf);
      await workspace.revealLeaf(leaf);
      // Revealing a tab can leave the previous, now hidden PDF active.
      if (workspace.activeLeaf !== leaf) workspace.setActiveLeaf?.(leaf, { focus: true });
      this.trackAiLeaf(leaf);
      return leaf;
    }

    async openAiReadingPane(context, mode) {
      const { vault, workspace } = this.app;
      const note = context.path && vault.getAbstractFileByPath(context.path);
      if (mode === "note") {
        if (note?.extension !== "md") throw new Error("没有关联的论文笔记。");
        const existing = workspace.getLeavesOfType("markdown").find(leaf => leaf.view?.file === note);
        if (existing) {
          await workspace.revealLeaf(existing);
          this.trackAiLeaf(existing);
          return;
        }
        return this.openPaperNote(note);
      }
      const name = !context.pdf && note?.extension === "md" && parseFrontmatter(await vault.read(note)).pdf;
      const path = context.pdf || (typeof name === "string" && name && !/[\\/]/.test(name) && posixDirname(note.path) + "/" + name);
      const pdf = path && vault.getAbstractFileByPath(path);
      if (pdf?.extension !== "pdf") throw new Error("没有可打开的关联 PDF。");
      const pdfLeaves = workspace.getLeavesOfType("pdf").filter(leaf => leaf.view?.file === pdf || leaf.getViewState?.()?.state?.file === pdf.path);
      if (mode === "compare" && note?.extension === "md") {
        let noteLeaf = workspace.getLeavesOfType("markdown").find(leaf => leaf.view?.file === note);
        if (!noteLeaf) noteLeaf = await this.openPaperNote(note);
        await workspace.revealLeaf(noteLeaf);
        const available = noteLeaf.view?.contentEl?.getBoundingClientRect().width || 0;
        const parallel = pdfLeaves.find(leaf => leaf.parent !== noteLeaf.parent);
        if (parallel) {
          await workspace.revealLeaf(parallel);
          await workspace.revealLeaf(noteLeaf);
          this.trackAiLeaf(noteLeaf);
          return;
        }
        if (available >= 760 && workspace.createLeafBySplit) {
          const raw = workspace.createLeafBySplit(noteLeaf, "vertical", true);
          const previous = pdfLeaves[0]?.getViewState?.();
          if (previous) await raw.setViewState(previous);
          else await raw.openFile(pdf);
          await workspace.revealLeaf(noteLeaf);
          this.trackAiLeaf(noteLeaf);
          return;
        }
      }
      return this.openPdfPage(pdf.path);
    }

    async pickAiEditTopic(onChoose) {
      const state = await libraryService(this).snapshot({ reuseRecords: true });
      const records = new Map(state.records.map(item => [item.path, item.content]));
      const choices = [...state.index.nodes.values()].filter(node => node.kind === "topic" && !parseFrontmatter(records.get(node.path) || "").archived)
        .map(node => ({ label: entityLabel(node), value: nodeContext(node) }));
      if (!choices.length) throw new Error("暂时没有可更新的专题。");
      new PickModal(this.app, "选择要更新的专题", choices, onChoose).open();
    }

    async showAiNoteEdit(turn, update) {
      const { workspace } = this.app;
      let leaf = workspace.getLeavesOfType(AI_EDIT_VIEW_TYPE).find(item => item.view.edit === turn.edit);
      if (!leaf) {
        const note = workspace.getLeavesOfType("markdown").find(item => item.view?.file === turn.edit.file);
        if (note) await workspace.revealLeaf(note);
        leaf = workspace.getLeaf("tab");
        await leaf.setViewState({ type: AI_EDIT_VIEW_TYPE });
      }
      await workspace.revealLeaf(leaf);
      leaf.view.showEdit(turn, update);
    }

    async listAiReferences(focusPath) {
      const state = await libraryService(this).snapshot({ reuseRecords: true });
      const records = new Map(state.records.map(item => [item.path, item.content]));
      const recent = new Map((this.settings.readingHistory || []).map((item, i) => [item.path, i]));
      const related = new Set(state.index.edges.filter(edge => REL_KEYS.includes(edge.type) && (edge.src === focusPath || edge.dst === focusPath))
        .map(edge => edge.src === focusPath ? edge.dst : edge.src));
      return [...state.index.nodes.values()]
        .filter(node => ["paper", "direction"].includes(node.kind) ||
          (node.kind === "topic" && !parseFrontmatter(records.get(node.path) || "").archived))
        .map(node => ({ ...nodeContext(node), key: node.path, search: [node.basename, ...(node.authors || [])].join(" ") }))
        .sort((a, b) => (recent.get(a.path) ?? Infinity) - (recent.get(b.path) ?? Infinity) ||
          Number(related.has(b.path)) - Number(related.has(a.path)) || a.title.localeCompare(b.title));
    }

    async suggestAiRelatedPaper(path) {
      const { index } = await libraryService(this).snapshot({ reuseRecords: true });
      for (const edge of index.edges) {
        if (!REL_KEYS.includes(edge.type) || (edge.src !== path && edge.dst !== path)) continue;
        const other = index.nodes.get(edge.src === path ? edge.dst : edge.src);
        if (other?.kind === "paper" && other.path !== path) return { ...nodeContext(other), key: other.path };
      }
    }

    async openAiComparison(paths) {
      const unique = [...new Set(paths)];
      if (unique.length < 2 || unique.length > 12) throw new Error("请选择 2 到 12 篇论文进行对比。");
      const state = await libraryService(this).snapshot({ reuseRecords: true });
      const papers = unique.map(path => state.index.nodes.get(path));
      if (papers.some(node => node?.kind !== "paper")) throw new Error("选中的论文已变更，请刷新列表。");
      const chat = await this.revealAiChat();
      chat?.comparePapers(papers.map(node => ({ ...nodeContext(node), key: node.path })));
    }

    saveAiReply(turn) {
      return openSaveAiReply(this, turn, { Modal, Notice, styleModal }, libraryService(this));
    }

    async revealAiChat(directionPath) {
      const { workspace } = this.app;
      const next = typeof directionPath === "object" && directionPath ? directionPath :
        typeof directionPath === "string" && directionPath ? (
          this.aiContext?.path === directionPath ? this.readAiContext() :
            { type: "direction", path: directionPath, title: this.directionCatalog?.byPath.get(directionPath)?.fullLabel ||
              entityLabel({ basename: directionPath.split("/").pop().replace(/\.md$/, ""), kind: "direction" }) }) : this.readAiContext();
      if (directionPath) this.setAiContext(next, typeof directionPath === "object" ? null : this.aiContentLeaf);
      let leaf = workspace.getLeavesOfType(AI_CHAT_VIEW_TYPE)[0];
      if (!leaf) {
        this.pendingAiLeaf ||= (async () => {
          const sidebar = workspace.getRightLeaf(false);
          if (!sidebar) throw new Error("无法打开 AI 对话侧边栏。");
          await sidebar.setViewState({ type: AI_CHAT_VIEW_TYPE });
          return sidebar;
        })();
        try { leaf = await this.pendingAiLeaf; }
        catch (error) { new Notice(error.message); return; }
        finally { this.pendingAiLeaf = null; }
      }
      await workspace.revealLeaf(leaf);
      const view = leaf.view;
      view.setContext(next, Boolean(directionPath));
      view.loadModels();
      view.focusComposer();
      if (!this.settings.aiPrivacySeen && typeof document !== "undefined") {
        this.settings.aiPrivacySeen = true;
        new Notice("发送消息时，当前公开资料和主动添加的内容可能交给远程模型处理。", 7000);
        this.saveData(this.settings).catch(error => new Notice(error.message));
      }
      return view;
    }

    openAiChat(directionPath) { return this.revealAiChat(directionPath); }

    researchDraftSources(question) {
      return researchDraftSources(libraryService(this), parseFrontmatter, question);
    }

    async openResearchDraft(item, question) {
      if (!["topic", "idea"].includes(item.kind) || item.isArchived) throw new Error("请选择可编辑的专题或想法。");
      const context = { type: item.kind, path: item.path, title: item.title };
      const chat = await this.revealAiChat(context);
      if (chat && !chat.closed) await chat.prepareResearchSkill(item.kind === "topic" ? "research" : "proposal", question);
    }

    reportResearchDraftError(error) {
      new Notice(error.message);
    }

    async readResearchDraftTarget(context) {
      const { vault } = this.app;
      const file = vault.getAbstractFileByPath(context.path);
      if (!file || file.extension !== "md" || !["topic", "idea"].includes(context.type))
        throw new Error("找不到对应的专题或想法。");
      const original = await vault.read(file);
      const fm = parseFrontmatter(original);
      if ((fm.kind || this.identifyAiFile(file).kind) !== context.type) throw new Error("找不到对应的专题或想法。");
      if (file.path !== context.path || fm.archived)
        throw new Error("研究笔记已移动或归档，请重新打开。");
      const key = context.type === "topic" ? "question" : "goal";
      const section = researchSections(original, [key])[key];
      const question = context.type === "idea" ? ideaGoal(section) : section?.text?.slice(0, 2000) || "";
      return { file, original, question };
    }

    async buildResearchDraftEditPlan(context, review = false) {
      const { file, original } = await this.readResearchDraftTarget(context);
      return researchDraftPlan(context, file, original, { review, appendExisting: true });
    }

    async restoreResearchDraftEdit(context, record) {
      const { file, original } = await this.readResearchDraftTarget(context);
      let base = original;
      if (record.state === "applied") {
        if (digest(original) !== record.nextHash || !record.backup)
          throw new Error("笔记在应用后有新改动，无法打开旧预览。");
        const prefix = `${this.app.vault.configDir || ".obsidian"}/plugins/pinakes-explorer/backups/`;
        const relative = record.backup.startsWith(prefix) ? record.backup.slice(prefix.length) : "";
        if (!/^ai-edit-[0-9a-f-]{36}\/note\.md$/i.test(relative)) throw new Error("无法读取此修改的原文备份。");
        base = await this.app.vault.adapter.read(record.backup);
      }
      return { ...restoreResearchResult(record, file, base), title: context.title };
    }

    async hasPaperAiChanges(path) {
      const before = (this.settings.paperAiReview || []).find(item => item.path === path)?.review;
      if (!before) return false;
      const { review, classification } = await paperAiContext(this, libraryService(this), path,
        { parseFrontmatter, browseNoteSnapshot, relationTypes: REL_KEYS });
      return classification.mismatch || Object.entries(review).some(([key, value]) => key !== "personal" && key !== "version" && value !== before[key]) ||
        Object.entries(before.personal || {}).some(([key, value]) => review.personal[key] !== value);
    }

    openPaperAiTask(path, review = false) {
      return openPaperAiTask(this, { ...managementDeps, parseFrontmatter, browseNoteSnapshot, relationTypes: REL_KEYS }, libraryService(this), path, { review });
    }

    openLibraryCheck() {
      return openLibraryCheck(this, managementDeps, libraryService(this), VIEW_TYPE);
    }

    showMenu(event, items, anchor) {
      const menu = new Menu();
      menu.setUseNativeMenu?.(false);
      for (const entry of items) {
        if (!entry) { menu.addSeparator?.(); continue; }
        const [label, icon, action] = entry;
        menu.addItem(item => item.setTitle(label).setIcon(icon).onClick(() => Promise.resolve().then(action).catch(error => new Notice(error.message))));
      }
      if (!anchor) menu.showAtMouseEvent(event);
      else {
        const rect = anchor.getBoundingClientRect();
        menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
      }
      return menu;
    }

    paperActions(path, options = {}) {
      const openNote = () => this.openPaperNote(this.app.vault.getAbstractFileByPath(path));
      const shortcuts = options.card ? [] : [
        ["打开完整笔记", "book-open", openNote],
        ["修改研究方向", "folder-input", () => this.openMovePaper(path)],
      ];
      return [
        ...shortcuts,
        ["加入专题", "book-open", () => this.openTopicForPapers([path])],
        ["复制引用", "link", async () => {
          const file = this.app.vault.getAbstractFileByPath(path);
          if (!file) throw new Error("论文已移动或删除。");
          const fm = parseFrontmatter(await this.app.vault.read(file));
          const citation = [fm.authors?.join(", "), fm.title || file.basename, fm.venue || fm.year].filter(Boolean).join(". ");
          await navigator.clipboard.writeText(citation);
          new Notice("已复制引用");
        }],
        ["在文件夹中显示", "folder-open", () => this.app.showInFolder?.(path)],
        null,
        ["删除论文", "trash-2", options.remove || (() => this.openDeletePaper(path))],
      ];
    }

    openPaperMenu(event, path, anchor) {
      return this.showMenu(event, this.paperActions(path), anchor);
    }

    openDirectionMove(path) {
      return openManagementDialog(this.app, managementDeps, "移动研究方向", async ({ content, el, button, close, closeButton, setStatus, isOpen }) => {
        const service = libraryService(this);
        const state = await service.snapshot();
        if (!isOpen()) return;
        const node = state.index.nodes.get(path);
        if (!node) throw new Error("该研究方向已移动或删除。");
        el(content, "p", null, "调整「" + entityLabel(node) + "」所属的大类别。");
        const select = el(content, "select", "pnx-form-input");
        select.setAttribute("aria-label", "目标大类别");
        select.createEl("option", { text: "选择大类别", attr: { value: "" } });
        for (const domain of directionCatalog(service, state).domains) {
          if (domain.path !== node.parent) select.createEl("option", { text: domain.label, attr: { value: domain.path } });
        }
        const actions = el(content, "div", "pnx-form-actions");
        closeButton(actions);
        button(actions, "移动研究方向", async () => {
          if (!select.value) { setStatus("请选择目标大类别。", "is-error"); return; }
          await service.moveDirection(path, select.value);
          close();
          await this.refreshBrowseViews().catch(console.warn);
        }, { primary: true });
      });
    }

    openDirectionMenu(event, dir, anchor) {
      return this.showMenu(event, [
        ["添加论文", "plus", () => new LibraryActions(this.app, this).openAddPaper({ directionPath: dir.path })],
        ["编辑", "pencil", () => this.openClassificationEdit(dir.path, "direction")],
        ["移到其他大类别", "folder-input", () => this.openDirectionMove(dir.path)],
        ["打开笔记", "file-text", () => this.openPaperNote(this.app.vault.getAbstractFileByPath(dir.path))],
      ], anchor);
    }

    openDomainMenu(event, domain, anchor) {
      return this.showMenu(event, [
        ["编辑", "pencil", () => this.openClassificationEdit(domain.path, "domain")],
        ["新建研究方向", "plus", () => this.openPaperClassification(domain.path)],
        ["打开笔记", "file-text", () => this.openPaperNote(this.app.vault.getAbstractFileByPath(domain.path))],
      ], anchor);
    }

    async saveClassificationColor(path, color) {
      const { catalog } = await this.paperDiscoveryInput();
      if (!(catalog.byDomain.has(path) || catalog.byPath.has(path)) || !/^#[a-f0-9]{6}$/i.test(color))
        throw new Error("无法更新这个分类的颜色。");
      const old = this.settings.nodeColors;
      this.settings.nodeColors = { ...old, [path]: color };
      try { await this.saveData(this.settings); }
      catch (error) { this.settings.nodeColors = old; throw error; }
      await this.refreshBrowseViews().catch(console.warn);
    }

    async saveClassificationName(file, title, original) {
      if (!title || title.startsWith("【索引】")) throw new Error("请输入显示名称，省略「【索引】」前缀。");
      if (!(file instanceof TFile) || this.app.vault.getAbstractFileByPath(file.path) !== file)
        throw new Error("该分类已移动或删除。");
      const scalar = "'" + title.replace(/'/g, "''") + "'";
      await this.app.vault.process(file, text => {
        if (parseFrontmatter(text).title !== original) throw new Error("名称已在别处更新，请重新打开编辑。");
        if (splitFrontmatter(text)) return patchScalarField(text, "title", scalar);
        const emptyFrontmatter = /^---\r?\n---(?:\r?\n|$)/u;
        return `---\ntitle: ${scalar}\n---\n` + text.replace(emptyFrontmatter, "");
      });
      paperSearch(this).invalidate();
      await this.refreshBrowseViews().catch(console.warn);
    }

    openClassificationEdit(path, kind) {
      const category = kind === "domain" ? "大类别" : "方向";
      const requireIndex = () => {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) throw new Error(`该${category}已移动或删除。`);
        return file;
      };
      return openManagementDialog(this.app, managementDeps, "编辑", async ({
        content, footerActions, el, button, close, closeButton, setStatus, isOpen,
      }) => {
        content.addClass("pnx-classification-edit");
        const file = requireIndex();
        const original = parseFrontmatter(await this.app.vault.read(file)).title;
        if (!isOpen()) return;
        const label = el(content, "label", "pnx-classification-name");
        el(label, "span", null, "显示名称");
        const input = label.createEl("input", { type: "text", cls: "pnx-form-input", attr: { "aria-label": "显示名称" } });
        const initial = entityLabel({ kind, title: original, basename: file.basename });
        input.value = initial;
        button(content.createDiv(), "打开笔记", async () => {
          await this.openPaperNote(requireIndex());
          close();
        });
        closeButton();
        const save = button(footerActions, "保存", async () => {
          const title = input.value.trim();
          if (!title || title.startsWith("【索引】")) {
            setStatus("请输入显示名称，省略「【索引】」前缀。", "is-error");
            input.focus();
            return;
          }
          if (title === initial) { close(); return; }
          const current = requireIndex();
          if (current !== file) throw new Error("索引文件已改变，请重新打开编辑。");
          await this.saveClassificationName(current, title, original);
          close();
        }, { primary: true });
        input.addEventListener("keydown", event => {
          if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          save.click();
        });
        input.focus();
        input.select?.();
      });
    }

    offerUndo(message, undo) {
      if (typeof document === "undefined") { new Notice(message); return; }
      const content = document.createDocumentFragment();
      const text = document.createElement("span");
      text.textContent = message + " ";
      const button = document.createElement("button");
      button.textContent = "撤销";
      content.append(text, button);
      const notice = new Notice(content, 12000);
      button.addEventListener("click", async () => {
        if (button.disabled) return;
        button.disabled = true;
        try { await undo(); notice.hide?.(); }
        catch (error) { new Notice(error.message); button.disabled = false; }
      });
    }

    async movePapersDirect(paths, target, { afterMove = () => {} } = {}) {
      const service = libraryService(this);
      const results = await service.movePapers(paths, target, { requireUndo: true });
      const moved = results.filter(result => result.ok && !result.skipped);
      const failed = results.filter(result => !result.ok);
      const pending = moved.map(result => result.undo);
      if (pending.length) {
        const directory = this.app.vault.getAbstractFileByPath(target);
        const label = this.directionCatalog?.byPath.get(target)?.label || entityLabel({ kind: "direction", basename: directory?.basename || target });
        this.offerUndo(`已将 ${moved.length} 篇论文移至「${label}」`, async () => {
          const failures = [];
          const restored = [];
          for (const undo of [...pending]) {
            try {
              const value = await service.undoPaperMove(undo);
              pending.splice(pending.indexOf(undo), 1);
              restored.push({ ...value, path: undo.notePath });
            } catch (error) { failures.push(error.message); }
          }
          await this.refreshBrowseViews().catch(console.warn);
          await afterMove(restored);
          if (failures.length) throw new Error(failures[0]);
        });
      }
      await this.refreshBrowseViews().catch(console.warn);
      await afterMove(moved);
      if (failed.length) throw new Error(failed.length > 1 ? `${failed.length} 篇未完成。 ${failed[0].error}` : failed[0].error);
      return moved;
    }

    async updatePaperTags(path, { add = [], remove } = {}) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) throw new Error("论文已移动或删除。");
      if (add.some(tag => !/^[\p{L}\p{M}\p{N}_/-]+$/u.test(tag))) throw new Error("标签可以使用文字、数字、下划线、连字符和斜杠。");
      let before, after;
      const saved = await this.app.vault.process(file, text => {
        before = readTags(text);
        after = [...new Set([...before.filter(tag => tag !== remove), ...add])];
        return before.join("\0") === after.join("\0") ? text : patchScalarField(text, "tags", JSON.stringify(after));
      });
      const refresh = async () => {
        const service = libraryService(this);
        paperSearch(this).invalidate();
        await service.rebuildDirection(posixDirname(posixDirname(file.path)), { allowMissing: true });
        await this.trackActivityFile(file);
        await this.refreshBrowseViews().catch(console.warn);
      };
      if (before.join("\0") !== after.join("\0")) {
        await refresh();
        if (remove) this.offerUndo(`已移除「${remove}」`, async () => {
          await this.app.vault.process(file, text => {
            const tags = readTags(text);
            return tags.includes(remove) ? text : patchScalarField(text, "tags", JSON.stringify([...tags, remove]));
          });
          await refresh();
          this.browseModal?.refreshPaperTags(file);
        });
      }
      return parseFrontmatter(saved).tags || [];
    }

    async openMovePaper(path, target = "") {
      const service = libraryService(this);
      const state = await service.snapshot();
      const catalog = await viewDirectionCatalog(this, state);
      const node = state.index.nodes.get(path);
      if (!node || node.kind !== "paper") throw new Error("论文已移动或删除。");
      const modal = new Modal(this.app);
      styleModal(modal);
      modal.setTitle("修改研究方向");
      modal.contentEl.createEl("p", { text: node.title });
      const picker = directionPicker(modal.contentEl, catalog, {
        value: target || catalog.byPaper.get(path)?.path, recents: this.settings.recentDirections,
      });
      const status = modal.contentEl.createDiv({ cls: "pnx-form-error", attr: { role: "status" } });
      const actions = modal.contentEl.createDiv({ cls: "pnx-form-actions" });
      const cancel = actions.createEl("button", { text: "取消" });
      const apply = actions.createEl("button", { text: "移动论文", cls: "mod-cta" });
      let busy = false;
      const close = modal.close.bind(modal);
      modal.close = () => { if (!busy) close(); };
      cancel.addEventListener("click", () => modal.close());
      apply.addEventListener("click", async () => {
        if (busy) return;
        if (!picker.value) { status.setText("请选择研究方向。"); return; }
        busy = apply.disabled = cancel.disabled = true;
        try {
          const destination = picker.value;
          await this.movePapersDirect([path], destination);
          close();
        } catch (error) { status.setText(error.message); }
        finally { busy = apply.disabled = cancel.disabled = false; }
      });
      modal.open();
      return modal;
    }

    openManagementMenu(event, anchor, refresh) {
      return this.showMenu(event, [
        ["导入与导出", "package", () => this.openLibraryAttachment()],
        ["检查论文库", "clipboard-check", () => this.openLibraryCheck()],
        ["设置", "settings", () => { this.app.setting.open(); this.app.setting.openTabById(this.manifest.id); }],
        ["刷新首页", "refresh-cw", refresh],
      ], anchor);
    }

    async openDeletePaper(notePath, onDeleted = null) {
      const file = this.app.vault.getAbstractFileByPath(notePath);
      if (!file) { new Notice("论文已移动或删除，请刷新列表。"); return; }
      const fm = parseFrontmatter(await this.app.vault.read(file));
      const modal = new Modal(this.app); styleModal(modal); modal.setTitle("删除整篇论文？");
      modal.contentEl.createEl("p").setText(fm.title || file.basename);
      modal.contentEl.createEl("p").setText("笔记、PDF 和这个论文文件夹中的所有附件都会移到回收站。删除前会备份，其他笔记中的引用不会自动删除。");
      modal.contentEl.createEl("p", { cls: "pnx-resource-why" }).setText(posixDirname(notePath));
      const status = modal.contentEl.createDiv({ cls: "pnx-form-error", attr: { role: "status", "aria-live": "polite" } });
      const actions = modal.contentEl.createDiv({ cls: "pnx-form-actions" });
      const cancel = actions.createEl("button"); cancel.setText("取消"); cancel.addEventListener("click", () => modal.close());
      const remove = actions.createEl("button", { cls: "pnx-delete-paper" }); remove.setText("移到回收站");
      let busy = false;
      const close = modal.close.bind(modal); modal.close = () => { if (!busy) close(); };
      remove.addEventListener("click", async () => {
        if (busy) return; busy = true; cancel.disabled = true; remove.disabled = true;
        status.setText("正在备份并删除…");
        try {
          const result = await libraryService(this).deletePaper(notePath);
          if (onDeleted) await onDeleted();
          try { await this.refreshBrowseViews(); } catch (error) { new Notice("论文已删除，重新打开页面即可刷新列表。"); }
          new Notice(result.warning || "整篇论文已移到回收站，方向索引已更新。");
          busy = false; modal.close();
        } catch (error) { status.setText(error.message); }
        finally { busy = false; cancel.disabled = false; remove.disabled = false; }
      });
      modal.open(); return modal;
    }

    async openPdfDialog(notePath, selectedFromImport = null, onSaved) {
      const file = this.app.vault.getAbstractFileByPath(notePath);
      if (!file) { new Notice("笔记已移动或删除，请刷新列表。" ); return; }
      const fm = parseFrontmatter(await this.app.vault.read(file));
      const modal = new Modal(this.app); styleModal(modal); modal.setTitle(fm.pdf ? "替换原文 PDF" : "补充原文 PDF");
      modal.contentEl.createEl("p").setText(fm.title || file.basename);
      modal.contentEl.createEl("p").setText(fm.pdf ? "新文件会替换当前关联的 PDF，旧文件会先备份。笔记中的原文入口会同步更新。" : "选择原文 PDF，保存后会复制到论文目录，并自动关联笔记中的原文入口。" );
      const input = modal.contentEl.createEl("input", { type: "file", attr: { accept: ".pdf,application/pdf", "aria-label": "选择原文 PDF" } });
      const status = modal.contentEl.createDiv({ cls: "pnx-form-error", attr: { role: "status", "aria-live": "polite" } });
      const duplicates = modal.contentEl.createDiv({ cls: "pnx-add-duplicates" });
      const actions = modal.contentEl.createDiv({ cls: "pnx-form-actions" });
      const initialLabel = fm.pdf ? "备份并替换" : "保存 PDF";
      const apply = actions.createEl("button", { cls: "mod-cta", text: initialLabel });
      let selection = selectedFromImport;
      let confirmedDuplicates = [];
      if (selection) status.setText(selection.name);
      input.addEventListener("change", () => {
        selection = input.files?.[0];
        confirmedDuplicates = [];
        duplicates.empty();
        apply.setText(initialLabel);
        status.setText("");
      });
      const cancel = actions.createEl("button"); cancel.setText("取消"); cancel.addEventListener("click", () => modal.close());
      let busy = false;
      const close = modal.close.bind(modal); modal.close = () => { if (!busy) close(); };
      apply.addEventListener("click", async () => {
        const selected = input.files?.[0] || selection;
        if (!selected) { status.setText("请先选择一份 PDF。"); return; }
        if (busy) return; busy = true; input.disabled = true; apply.disabled = true; cancel.disabled = true;
        status.setText("正在保存…");
        duplicates.empty();
        try {
          const result = await libraryService(this).replacePdf(notePath, selected, { confirmedDuplicates });
          status.setText(result.warning || "PDF 已保存，笔记中的原文入口已更新。");
          const open = actions.createEl("button"); open.setText("打开 PDF");
          open.addEventListener("click", async () => { const pdf = this.app.vault.getAbstractFileByPath(result.pdfPath); if (pdf) await this.openPdfPage(pdf.path); });
          try { await this.refreshBrowseViews(); await onSaved?.(); }
          catch (error) { status.setText(status.textContent + " 文件已保存，界面刷新失败，请重新打开页面。"); }
          cancel.setText("完成");
        } catch (error) {
          status.setText(error.message); input.disabled = false; apply.disabled = false; apply.setText("重试保存");
          if (error.duplicates?.length) {
            confirmedDuplicates = [...confirmedDuplicates, ...error.duplicates.map(item => item.path)];
            apply.setText("仍然保存");
            for (const item of error.duplicates) {
              duplicates.createEl("button", { text: item.title }).addEventListener("click", () => this.openBrowse(item.path));
            }
          }
        } finally { busy = false; cancel.disabled = false; }
      });
      modal.open(); return modal;
    }

    async openRecovery() {
      const modal = new Modal(this.app); styleModal(modal); modal.setTitle("恢复未完成操作");
      const list = modal.contentEl.createDiv({ cls: "pnx-resource-list" });
      const status = modal.contentEl.createDiv({ attr: { role: "status" } });
      const service = libraryService(this);
      const render = async () => {
        const operations = await service.pendingOperations(); list.empty();
        if (!operations.length) list.createEl("p").setText("没有未完成操作。" );
        for (const operation of operations) {
          const row = list.createDiv({ cls: "pnx-resource-row" });
          if (operation.kind === "bundle") {
            row.createEl("b").setText("整库导入");
            row.createSpan().setText(operation.label || "重新选择原迁移包继续");
            const resume = row.createDiv({ cls: "pnx-form-actions" }).createEl("button", { text: "选择原迁移包" });
            resume.addEventListener("click", () => {
              modal.close();
              this.openLibraryAttachment({ importMode: true });
            });
            continue;
          }
          row.createEl("b").setText(({ reverse: "关系翻转", import: "论文导入", pdf: "PDF 更新", move: "论文归档", delete: "论文删除" })[operation.kind] || "文件操作");
          row.createSpan().setText(operation.kind === "reverse" ? `${operation.srcBase} → ${operation.dstBase}` : operation.notePath);
          const actions = row.createDiv({ cls: "pnx-form-actions" });
          const button = actions.createEl("button"); button.setText(operation.kind === "reverse" ? "恢复原关系" : operation.kind === "pdf" ? "恢复 PDF 操作" : operation.kind === "move" ? "继续完成归档" : operation.kind === "direction-move" ? "继续移动研究方向" : "完成索引更新");
          button.addEventListener("click", async () => {
            button.disabled = true;
            try {
              if (operation.kind === "reverse") {
                const results = await service.recoverRelations();
                const failed = results.find((r) => !r.ok); if (failed) throw new Error(failed.error);
              } else if (["pdf", "move", "delete", "direction-move"].includes(operation.kind)) await service.recoverOperation(operation.id);
              else await service.finishImport(operation.id);
              await this.refreshBrowseViews(); status.setText("已处理"); await render();
            } catch (error) { status.setText(error.message); button.disabled = false; }
          });
          if (operation.kind === "import") {
            const cancel = actions.createEl("button"); cancel.setText("撤销本次导入");
            cancel.title = "仅将本次新建且未改动的文件夹移到回收站，已修改的内容会保留";
            cancel.addEventListener("click", async () => {
              cancel.disabled = true;
              try { await service.cancelImport(operation.id); await this.refreshBrowseViews(); status.setText("已撤销，文件已移到回收站。" ); await render(); }
              catch (error) { status.setText(error.message); cancel.disabled = false; }
            });
          }
        }
      };
      modal.open();
      try { await render(); } catch (error) { status.setText(error.message); }
      return modal;
    }

    saveHomeDomainOrder(order) {
      this.settings.homeDomainOrder = order;
      this.homeDomainSave = (this.homeDomainSave || Promise.resolve())
        .catch(() => {}).then(() => this.saveData(this.settings));
      return this.homeDomainSave;
    }

    async activateHome({ preserveCurrent = false } = {}) {
      const { workspace } = this.app;
      let leaf = workspace.getLeavesOfType(HOME_VIEW_TYPE)[0];
      if (!leaf) {
        const active = workspace.activeLeaf;
        leaf = !preserveCurrent && active && active.view && [VIEW_TYPE, LIBRARY_VIEW_TYPE].includes(active.view.getViewType())
          ? active : workspace.getLeaf("tab");
        await leaf.setViewState({ type: HOME_VIEW_TYPE, active: true });
      } else {
        await leaf.loadIfDeferred?.();
        leaf.view.suppressFocusRefresh = true;
        try { await leaf.view.refresh(); }
        catch (error) { leaf.view.suppressFocusRefresh = false; throw error; }
      }
      leaf.view.suppressFocusRefresh = true;
      try { await workspace.revealLeaf(leaf); }
      finally { leaf.view.suppressFocusRefresh = false; }
      this.trackAiLeaf(leaf);
      // 记住首次打开，之后由 Obsidian 恢复工作区。
      if (!this.settings.welcomed) {
        this.settings.welcomed = true;
        await this.saveData(this.settings);
      }
      return leaf.view;
    }

    async activateView() {
      const { workspace } = this.app;
      const existing = workspace.getLeavesOfType(VIEW_TYPE);
      if (existing.length) {
        await existing[0].loadIfDeferred?.();
        await workspace.revealLeaf(existing[0]);
        this.trackAiLeaf(existing[0]);
        return;
      }
      const active = workspace.activeLeaf;
      const leaf = active && active.view && [HOME_VIEW_TYPE, LIBRARY_VIEW_TYPE].includes(active.view.getViewType())
        ? active : workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
      workspace.revealLeaf(leaf);
    }

  }

  return ExplorerPlugin;
}

/* ======================= 导出 ======================= */

// Obsidian 环境导出插件类;node 测试环境导出纯数据层
if (obsidian) {
  module.exports = createPlugin(obsidian);
} else if (typeof module !== "undefined") {
  module.exports = {
    REL_KEYS, REL_META, INVERSE_LABEL, HIER_TYPE, ATTR_TYPE, HIER_COLOR, ATTR_COLOR,
    SKIP_DIRS, SKIP_FILES, REP_RE, FALLBACK_PALETTE, SCAFFOLD_PALETTE, COLOR_MIN_DISTANCE,
    READING_DEFAULTS, IDEA_STAGES, STAGE_FIELD, CHIP_PALETTE, IMPORTANCE_MIN, IMPORTANCE_MAX,
    radiusForImportance, radiusForIndex, mixHex, parseColor, labelFits, layoutNodes,
    colorDistance, pickGraphColor, guessFromPdf, yamlValue, buildPaperNote,
    decodePdfString, parsePaperText, readPdfMetaStrings, extractPaperInfo,
    patchTags, readTags, parseInlineList,
    parseFrontmatter, extractWikilinks, patchRelation, readRelation, patchScalarField, bodyNoteLinks,
    buildWikiIndex, computeSubGraph, buildIndexSection, sectionNoteLinks,
    pickBrowsePaper, browseNoteSnapshot, patchBrowseNote,
    DEFAULT_SCHEMA, kindOfPath, sectionsForKind, statusFieldOf, rootDirOf, rootDirsOf, adapters, homeArtwork,
    isContainerNode, isPaperContainer, patchPdfReference, hasReadableSection,
    splitFrontmatter, groupFields,
    posixDirname, baseName, dirOf, rgbIntToHex, truncate,
    createObsidianVaultPort,
  };
}
