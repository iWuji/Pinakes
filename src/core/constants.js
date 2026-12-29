"use strict";

// 4 类关系。语义定义与判据在 wiki/AGENTS.md §3.1; 机器可读真源是 tools/relation_vocabulary.yml,
// 这里是渲染副本(颜色/标签), 改动必须同步 —— test.js 有断言盯着两者一致。
const REL_KEYS = ["extends", "uses", "competes", "contradicts"];

// 颜色取 Okabe-Ito 色盲安全调色板, 与 tools/relation_vocabulary.yml 保持一致。
const REL_META = {
  extends:     { label: "extends", color: "#56B4E9", symmetric: false },
  uses:        { label: "uses", color: "#009E73", symmetric: false },
  competes:    { label: "competes", color: "#D55E00", symmetric: true  },
  contradicts: { label: "contradicts", color: "#CC79A7", symmetric: true  },
};

const READING_DEFAULTS = [
  { key: "未读", label: "未读", color: "#8B949E" },
  { key: "在读", label: "在读", color: "#D29922" },
  { key: "已读", label: "已读", color: "#4C8DFF" },
  { key: "精读", label: "精读", color: "#3FB950" },
];
const READING_UNREAD = "未读";
const UNREAD = READING_DEFAULTS[0];

const IMPORTANCE_MIN = 1;
const IMPORTANCE_MAX = 5;

const INDEX_COLUMNS = ["论文", "年份", "关键词", "简介"];

const CHIP_PALETTE = [
  "#4C8DFF", "#E5534B", "#3FB950", "#A371F7", "#D29922",
  "#00BCD4", "#FF8CE2", "#8BC14A", "#A863AE", "#E91EB3",
];

const INVERSE_LABEL = {
  extends: "extended-by",
  uses: "used-by",
  competes: "competes",
  contradicts: "contradicts",
};

const HIER_TYPE = "hier";
const ATTR_TYPE = "attr";
const HIER_COLOR = "#6E7681";

const DEFAULT_IDEA_STAGE = "待探索";
const IDEA_STAGES = [
  { key: DEFAULT_IDEA_STAGE, label: DEFAULT_IDEA_STAGE, color: "#8B949E" },
  { key: "调研中", label: "调研中", color: "#0072B2" },
  { key: "方案设计", label: "方案设计", color: "#5361B9" },
  { key: "实验中", label: "实验中", color: "#8056AE" },
  { key: "结果分析", label: "结果分析", color: "#B57600" },
  { key: "写作中", label: "写作中", color: "#12849A" },
  { key: "已投稿", label: "已投稿", color: "#008080" },
  { key: "已发表", label: "已发表", color: "#009E73" },
  { key: "暂停", label: "暂停", color: "#747074" },
  { key: "废弃", label: "废弃", color: "#D55E00" },
  { key: "待做", label: "待做", color: "#A0A8B0", legacy: true },
  { key: "在做", label: "在做", color: "#E69F00", legacy: true },
  { key: "已成稿", label: "已成稿", color: "#56B4E9", legacy: true },
];
const STAGE_FIELD = "stage";
const SUB_DIRS_FIELD = "sub_directions";

// ── 画布视觉参数(集中一处, 调手感只改这里) ──
const NODE_SOFTEN = 0;
const NODE_ALPHA = 1;
const GHOST_SOFTEN = 0.45;
const GHOST_ALPHA = 0.5;
const EDGE_ALPHA = { rel: 0.45, relHover: 0.6, plain: 0.42, attr: 0.3 };
const EDGE_WIDTH = { rel: 1.35, relHover: 1.9, other: 1 };
const EDGE_ALPHA_HIER = 0.16;
const EDGE_WIDTH_HIER = 0.8;

const REST_LEN = { hier: 60, attr: 90, rel: 130 };
const REPULSION = 2100;
const CENTER_PULL = 0.008;

const PLAIN_TYPE = "plain";
const PLAIN_COLOR = "#B0B6BD";
const INDEX_COLOR = "#9AA0A6";
const ATTR_COLOR = "#8B949E";

const SKIP_DIRS = new Set([".obsidian", "_dashboards", "_templates"]);
const SKIP_FILES = new Set(["AGENTS", "log"]);
const REP_RE = /^(【索引】|【Deep Research】)/;

const DEFAULT_SCHEMA = {
  scan: {
    skip_dirs: [...SKIP_DIRS],
    skip_files: [...SKIP_FILES],
    rep_patterns: ["^【索引】", "^【Deep Research】"],
  },
  kinds: {
    root: { children_sections: ["## 大类别"], default_depth: "full" },
    library: { children_sections: ["## 大类别", "## 待归档"], default_depth: "full", root_dir: "papers", member_kind: "domain" },
    domain: { children_section: "## 方向", default_depth: "full", root_dir: "papers", member_kind: "direction" },
    direction: { children_section: "## 论文", default_depth: "full", root_dir: "papers", member_kind: "paper", index_columns: INDEX_COLUMNS },
    partition: { children_section: "## 论文", default_depth: "full", root_dir: "papers", member_kind: "paper" },
    paper: { default_depth: "full", leaf: true, root_dir: "papers", status_field: "reading" },
    topic_library: { children_section: null, default_depth: "full", root_dir: "deep-research", member_kind: "topic" },
    topic_package: { children_section: null, default_depth: "full", root_dir: "deep-research", member_kind: "topic" },
    topic: { default_depth: "full", leaf: true, root_dir: "deep-research" },
    idea_library: { children_section: null, default_depth: "full", root_dir: "ideas", member_kind: "idea" },
    idea_package: { children_section: null, default_depth: "full", root_dir: "ideas", member_kind: "idea", status_field: "stage" },
    idea: { default_depth: "full", leaf: true, root_dir: "ideas", status_field: "stage" },
  },
  detect: [
    { kind: "root", path_regex: "^【索引】[^/]+\\.md$" },
    { kind: "library", path_regex: "^papers/【索引】papers\\.md$" },
    { kind: "domain", path_regex: "^papers/【索引】[^/]+\\.md$" },
    { kind: "partition", path_regex: "^papers/_unfiled/【索引】[^/]+\\.md$" },
    { kind: "direction", path_regex: "^papers/[^/]+/【索引】[^/]+\\.md$" },
    { kind: "paper", path_regex: "^papers/[^/]+/【\\d{4}】[^/]+/【\\d{4}】[^/]+\\.md$" },
    { kind: "topic_library", path_regex: "^deep-research/【索引】[^/]+\\.md$" },
    { kind: "topic_package", path_regex: "^deep-research/.+/【索引】[^/]+\\.md$" },
    { kind: "topic", path_regex: "^deep-research/.+/【Deep Research】[^/]+\\.md$" },
    { kind: "idea_library", path_regex: "^ideas/【索引】[^/]+\\.md$" },
    { kind: "idea_package", path_regex: "^ideas/.+/【索引】[^/]+\\.md$" },
    { kind: "idea", path_regex: "^ideas/【idea】[^/]+\\.md$" },
    { kind: "idea", path_regex: "^ideas/.+/【idea】[^/]+\\.md$" },
  ],
  fields: [],
  deprecated: [],
  unknown: { policy: "collect", promote_hint_after: 3 },
};

const UNFILED_DIR = "_unfiled";
const UNFILED_INDEX_BASENAME = "【索引】" + UNFILED_DIR;
const HIERARCHY_HEADINGS = ["## 方向", "## 大类别", "## 待归档"];

const FALLBACK_PALETTE = {
  "01-卫星数据": "#4C8DFF",
  "02-观测方法":   "#2ECC71",
  "03-兴趣意图关系":       "#FF8CE2",
  "04-训练与偏好对齐":     "#A863AE",
  "05-系统Agent评估":      "#00BCD4",
  "_unfiled":              "#9AA0A6",
  "deep-research":         "#E91EB3",
};

const DEFAULT_DOMAIN_COLORS = ["#456B55", "#5265A4", "#8063A1", "#A65B36", "#387783", "#946385"];

// 与 tools/research_wiki.py 的 GRAPH_PALETTE / COLOR_MIN_DISTANCE 保持一致。
const SCAFFOLD_PALETTE = [
  "#4C8DFF", "#2ECC71", "#FF8C42", "#A8639F", "#E0556C", "#9AA0A6",
  "#00BCD4", "#FFC107", "#8BC34A", "#E91E63", "#795548", "#3F51B5",
  "#FF7043", "#00897B", "#F4F47D", "#7DF4F4", "#8E28F4",
  "#0000F0", "#00F000", "#F00000", "#60F000", "#000090", "#009000",
  "#B08000", "#7000A0",
];
const COLOR_MIN_DISTANCE = 80;

module.exports = {
  REL_KEYS, REL_META, READING_DEFAULTS, READING_UNREAD, UNREAD,
  IMPORTANCE_MIN, IMPORTANCE_MAX, INDEX_COLUMNS, CHIP_PALETTE, INVERSE_LABEL,
  HIER_TYPE, ATTR_TYPE, HIER_COLOR, DEFAULT_IDEA_STAGE, IDEA_STAGES, STAGE_FIELD, SUB_DIRS_FIELD,
  NODE_SOFTEN, NODE_ALPHA, GHOST_SOFTEN, GHOST_ALPHA,
  EDGE_ALPHA, EDGE_WIDTH, EDGE_ALPHA_HIER, EDGE_WIDTH_HIER,
  REST_LEN, REPULSION, CENTER_PULL,
  PLAIN_TYPE, PLAIN_COLOR, INDEX_COLOR, ATTR_COLOR,
  SKIP_DIRS, SKIP_FILES, REP_RE, DEFAULT_SCHEMA,
  UNFILED_DIR, UNFILED_INDEX_BASENAME, HIERARCHY_HEADINGS,
  FALLBACK_PALETTE, DEFAULT_DOMAIN_COLORS,
  SCAFFOLD_PALETTE, COLOR_MIN_DISTANCE,
};
