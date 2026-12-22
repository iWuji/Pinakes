"use strict";

const READING_SKILLS = [
  {
    id: "skim",
    name: "快速了解",
    aliases: ["速览", "总结", "概括", "5 分钟速览"],
    shortDesc: "了解核心问题、方法与贡献",
    icon: "zap",
    contexts: ["paper", "pdf"],
    requiresFullPdf: false,
    defaultPrompt: "介绍这篇论文的核心问题、方法和贡献。",
    protocol: [
      "按 Keshav Pass 1（5C）精炼输出 5 点，每点 1–3 句：",
      "1. 类型与定位（Category & Context）：属于哪类工作，解决什么问题，承接哪条脉络；",
      "2. 核心思路：输入、关键机制与输出；",
      "3. 主要贡献（Contributions）：列论文明确声称且有初步证据的 2–3 点；",
      "4. 假设与可信度初判（Correctness & Clarity）：核心前提是否站得住，表述是否清晰；",
      "5. 精读建议：值不值得精读，以及最值得优先核对的 1–2 个图表或章节。",
    ].join("\n"),
  },
  {
    id: "deep",
    name: "深度精读",
    aliases: ["精读", "详解", "深入"],
    shortDesc: "拆解公式、模型与实验",
    icon: "microscope",
    contexts: ["paper", "pdf"],
    requiresFullPdf: true,
    defaultPrompt: "分析这篇论文的方法、关键公式和实验。",
    protocol: [
      "若已授权 PDF 全文，先调 get_pdf_outline 定位章节/图表；遇到架构图、曲线图或复杂多行公式时可调 view_pdf_page 核对原图。",
      "按 4 节输出：",
      "1. 问题形式化：符号、输入输出与优化目标；",
      "2. 方法链路与关键公式：按推理/训练顺序拆解，核心公式逐符号解释含义；",
      "3. 核心实验与消融证据：列出主表指标、数据集切分与消融贡献（附页码/表图号）；",
      "4. 复现要点与工程开销：关键超参、数据依赖、训练/推理复杂度及未交代细节。",
    ].join("\n"),
  },
  {
    id: "review",
    name: "论文评审",
    aliases: ["审稿", "评价", "批判", "审稿人锐评"],
    shortDesc: "核对证据、局限与验证实验",
    icon: "shield-alert",
    contexts: ["paper", "pdf"],
    requiresFullPdf: true,
    defaultPrompt: "评估这篇论文的优点、局限和还需要验证的问题。",
    protocol: [
      "若已授权 PDF 全文，先查 get_pdf_outline 核对主实验与消融页；图表或统计误差棒不清晰时调 view_pdf_page。",
      "按 4 节输出，避免空泛套话：",
      "1. Strengths：仅列有具体实验或机制证据支撑的亮点；",
      "2. Weaknesses：逐条指向具体评测口径、缺失消融、强假设或未证结论；",
      "3. 隐含前提与失败边界：什么数据分布/规模/约束下该方法可能失效；",
      "4. 下一步改进与 MVP 验证：给出 1–2 个最小可行对照实验（改动变量、对照基线、预期信号）。",
    ].join("\n"),
  },
  {
    id: "compare",
    name: "对比论文",
    aliases: ["对比", "比较", "对比矩阵"],
    shortDesc: "比较方法、实验设置与局限",
    icon: "table-2",
    contexts: ["comparison", "paper", "pdf", "direction"],
    requiresFullPdf: false,
    defaultPrompt: "对比这些论文的方法、实验设置和局限。",
    protocol: [
      "输出 3 部分：",
      "1. Markdown 对比表，列为：论文｜核心机制｜数据集与切分｜候选集与指标口径｜关键提升｜主要局限；缺失信息写“未提及”；",
      "2. 不可直接横比的口径差异：明确标出数据集、负采样、指标定义或基线版本不同的条目；",
      "3. 选型与研究启发：用 2–4 条短结论说明各自适用场景与尚未覆盖的空白。",
    ].join("\n"),
  },
  {
    id: "update", name: "完善笔记", aliases: ["更新", "补全", "完善", "AI 补全"], icon: "file-pen",
    shortDesc: "根据资料生成可审阅的笔记修改", contexts: ["paper", "pdf", "direction", "topic"],
    defaultPrompt: "根据可用证据完善当前笔记。",
    protocol: "只为授权目标生成修改建议。保留既有结构和随记，补充可核对的证据，资料不足时说明缺口。",
  },
];

const INGEST_PROFILES = [
  { id: "auto", label: "自动判断（通用）", patch: "" },
  {
    id: "method",
    label: "方法 / 模型类",
    patch: "论文类型侧重（方法/模型类）：重点提炼问题形式化、核心模块与关键公式（逐符号说明）、主实验与消融口径及失败边界。",
  },
  {
    id: "benchmark",
    label: "评测 / Benchmark 类",
    patch: "论文类型侧重（评测/Benchmark 类）：重点提炼数据集构造、评测协议与指标定义、核心发现及评测偏差或覆盖盲区。",
  },
  {
    id: "survey",
    label: "综述类",
    patch: "论文类型侧重（综述类）：重点提炼分类法（Taxonomy）、演进阶段与代表脉络、核心对比维度及作者提出的开放问题。",
  },
];

const LOAD_SKILL_TOOL = {
  name: "load_skill",
  description: "按需加载指定论文阅读分析协议（仅在用户需要结构化速览 skim、深度公式拆解 deep、审稿锐评 review、对比矩阵 compare 或自定义技能时调用）。",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["skill"],
    properties: {
      skill: {
        type: "string",
        maxLength: 64,
        description: "技能 ID：skim / deep / review / compare / update 或自定义技能 ID。",
      },
    },
  },
};

const SKILLS_DIR = "_pinakes/skills";
const MAX_SKILL_PROTOCOL = 8000;
const SKILL_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const isSkillPath = path => typeof path === "string" && (path === SKILLS_DIR || path.startsWith(SKILLS_DIR + "/"));

function parseSkillMarkdown(raw, filePath = "", parseYaml) {
  const text = String(raw || "");
  const match = text.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/);
  let fm = {};
  const body = (match ? text.slice(match[0].length) : text).trim().slice(0, MAX_SKILL_PROTOCOL);
  if (!body) return null;
  if (match && parseYaml) {
    try {
      const parsed = parseYaml(match[1]);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) fm = parsed;
    } catch (_) { return null; }
  } else if (match) {
    for (const rawLine of match[1].split(/\r?\n/)) {
      const idx = rawLine.indexOf(":");
      if (idx <= 0) continue;
      const key = rawLine.slice(0, idx).trim();
      let val = rawLine.slice(idx + 1).trim();
      if (val.startsWith('"') && val.endsWith('"')) {
        try { val = JSON.parse(val); } catch (_) { val = val.slice(1, -1); }
      } else if (val.startsWith("'") && val.endsWith("'")) val = val.slice(1, -1).replace(/''/g, "'");
      if (key === "contexts" || key === "aliases") {
        const inner = val.replace(/^\[|\]$/g, "");
        fm[key] = inner.split(",").map(s => s.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean);
      } else if (key === "fullPdf") {
        fm[key] = val === "true";
      } else {
        fm[key] = val;
      }
    }
  }
  const baseName = filePath.split("/").pop().replace(/\.md$/i, "");
  const value = key => typeof fm[key] === "string" ? fm[key].trim() : "";
  const rawId = (value("id") || baseName || "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[-_]+|-+$/g, "");
  if (!SKILL_ID.test(rawId)) return null;
  const contextValues = Array.isArray(fm.contexts) ? fm.contexts : typeof fm.contexts === "string" ? fm.contexts.split(",") : [];
  const contexts = contextValues.map(item => typeof item === "string" ? item.trim().toLowerCase() : "").filter(Boolean);
  return {
    id: rawId,
    name: value("name") || baseName || rawId,
    shortDesc: value("description") || value("shortDesc") || "自定义阅读技能",
    icon: value("icon") || "sparkles",
    contexts: contexts.length ? contexts : ["*"],
    aliases: (Array.isArray(fm.aliases) ? fm.aliases : value("aliases").split(",")).filter(item => typeof item === "string" && item.trim()),
    requiresFullPdf: fm.fullPdf === true || fm.fullPdf === "true",
    defaultPrompt: value("prompt") || `使用「${value("name") || rawId}」分析当前内容。`,
    sourcePath: filePath,
    protocol: body,
    custom: true,
  };
}

async function loadCustomSkills(vault, parseYaml) {
  const known = new Map((vault.getMarkdownFiles?.() || []).filter(file => isSkillPath(file.path)).map(file => [file.path, file]));
  let files = [];
  try { files = (await vault.adapter?.list?.(SKILLS_DIR))?.files || []; }
  catch (_) { /* Indexed vault files remain available. */ }
  const paths = [...new Set([...known.keys(), ...files])].filter(path => isSkillPath(path) && /\.md$/i.test(path)).sort();
  const results = await Promise.all(paths.map(async path => {
    try {
      const file = known.get(path);
      const content = file && vault.cachedRead ? await vault.cachedRead(file) : await vault.adapter.read(path);
      return parseSkillMarkdown(content, path, parseYaml);
    } catch (_) { return null; }
  }));
  return results.filter(Boolean);
}

async function createCustomSkill(vault, fields, existing) {
  const id = fields.id.trim().toLowerCase();
  const name = fields.name.trim();
  const protocol = fields.protocol.trim();
  if (!SKILL_ID.test(id)) throw new Error("命令名需要以英文字母或数字开头，最多 64 个字母、数字、下划线或连字符。");
  if (!name || !protocol) throw new Error("请填写名称与技能指令。");
  if (protocol.length > MAX_SKILL_PROTOCOL) throw new Error(`技能指令最多 ${MAX_SKILL_PROTOCOL} 个字符。`);
  const path = `${SKILLS_DIR}/${id}.md`;
  if (existing.some(skill => skill.id === id) || await vault.adapter.exists(path)) throw new Error("这个命令名已被使用。");
  for (const folder of ["_pinakes", SKILLS_DIR]) {
    if (await vault.adapter.exists(folder)) continue;
    try { await vault.createFolder(folder); }
    catch (error) { if (!await vault.adapter.exists(folder)) throw error; }
  }
  const lines = [`id: ${id}`, `name: ${JSON.stringify(name)}`];
  for (const [key, item] of [["description", fields.description], ["prompt", fields.prompt]])
    if (item?.trim()) lines.push(`${key}: ${JSON.stringify(item.trim())}`);
  if (fields.contexts?.length) lines.push(`contexts: ${JSON.stringify(fields.contexts)}`);
  if (fields.aliases?.length) lines.push(`aliases: ${JSON.stringify(fields.aliases)}`);
  if (fields.requiresFullPdf) lines.push("fullPdf: true");
  return vault.create(path, ["---", ...lines, "---", "", protocol, ""].join("\n"));
}

const normalizeCommand = text => String(text || "").normalize("NFKC").toLowerCase().trim();

function skillRank(skill, term) {
  const id = normalizeCommand(skill.id), name = normalizeCommand(skill.name);
  const aliases = (skill.aliases || []).map(normalizeCommand);
  const names = [id, name, ...aliases];
  if (id === term) return 0;
  if (name === term) return 1;
  if (aliases.includes(term)) return 2;
  if (names.some(value => value.startsWith(term))) return 3;
  if (names.some(value => value.includes(term))) return 4;
  return normalizeCommand(skill.shortDesc).includes(term) ? 5 : Infinity;
}

function searchSkills(skills, contextType, query = "") {
  const text = normalizeCommand(query).replace(/^\//, "");
  const terms = text.split(/\s+/u).filter(Boolean);
  return skills.map(skill => {
    const exact = text ? skillRank(skill, text) : 0;
    const rank = exact < 3 ? exact : terms.reduce((value, term) => Math.max(value, skillRank(skill, term)), 3);
    return { skill, rank, recommended: skillsForContext([skill], contextType).length };
  }).filter(item => Number.isFinite(item.rank)).sort((a, b) => a.rank - b.rank || b.recommended - a.recommended).map(item => item.skill);
}

function mergeSkills(customSkills = []) {
  const byId = new Map(READING_SKILLS.map(skill => [skill.id, skill]));
  for (const skill of customSkills) {
    if (skill?.id && skill.protocol) byId.set(skill.id, skill);
  }
  return [...byId.values()];
}

function skillsForContext(allSkills, contextType) {
  return allSkills.filter(skill => skill.contexts.includes("*") || skill.contexts.includes(contextType));
}

function slashToken(text) {
  const match = String(text || "").match(/^\s*[/／]([^\s@＠]*)([\s\S]*)$/u);
  return match && { command: match[1], end: match[0].length - match[2].length, suffix: match[2] };
}

function parseSlashSkill(text, allSkills) {
  const token = slashToken(text);
  if (!token?.command) return null;
  const query = normalizeCommand(token.command);
  const skill = searchSkills(allSkills, "", query).find(item => skillRank(item, query) < 3);
  return skill ? { skill, rest: token.suffix.trim() } : null;
}

function formatSkillInstruction(skill) {
  if (!skill?.protocol) return "";
  return `\n当前启用阅读技能「${skill.name}」（仅作用于本轮输出结构，仍受上方证据与授权边界约束）：\n${skill.protocol}`;
}

module.exports = {
  READING_SKILLS,
  INGEST_PROFILES,
  LOAD_SKILL_TOOL,
  SKILLS_DIR,
  isSkillPath,
  createCustomSkill,
  searchSkills,
  slashToken,
  parseSkillMarkdown,
  loadCustomSkills,
  mergeSkills,
  skillsForContext,
  parseSlashSkill,
  formatSkillInstruction,
};
