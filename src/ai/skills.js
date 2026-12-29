"use strict";

const { READING_SKILLS: baseSkills } = require("./research-skills.js");
const READING_SKILLS = [...baseSkills, {
  id: "ingest", name: "整篇解析", icon: "book-open", contexts: ["paper", "pdf"],
  shortDesc: "分段读完关联 PDF，核对关键证据，预览后追加综述和细节。",
  requiresFullPdf: true, defaultPrompt: "请逐页解析论文，核对方法、实验和附录。",
  protocol: "历史讨论是核查线索，本次只依据原文。先讲清原有方法卡在哪、作者新增了什么。沿一个标为示意的样本解释数据流，每一步的输入、操作、输出和下一步用途。分清训练与推理，写清监督信号、冻结与更新的参数及代价。必要公式先讲作用再解释符号和条件。每个关键结论对应原文位置、对照和边界，核对分母、数据划分、模型规模、负面消融、附录限定；数字应标具体表图和页。区分百分点与相对提升、相关与因果。表格错位、图像或公式不清时不猜，写出需回看哪一页。论文没有报告的细节不能补造。明确区分原文事实、作者解释、AI 推断。综述、理论或基准论文以分类标准、推导假设或评测协议为主，不套实验模板。",
}, {
  id: "annotate", name: "原文批注", icon: "highlighter", contexts: ["paper", "pdf"],
  shortDesc: require("./annotate.js").description, requiresFullPdf: true,
  defaultPrompt: "请标注核心方法、关键实现和最重要的实验依据。",
  protocol: require("./annotate.js").protocol,
}, {
  id: "prior", name: "前人研究", icon: "library", contexts: ["paper", "pdf", "topic", "idea", "general", "library", "comparison", "direction"],
  shortDesc: "对照最接近的已有工作，识别重叠、可比性与尚未解决的问题。",
  defaultPrompt: "梳理最相关的已有工作，指出哪些结论仍需验证。",
  protocol: "历史讨论是核查线索。围绕用户的具体疑问追溯最接近的工作。对每篇关键论文说明它在什么条件下解决了什么问题、通过什么机制、与哪个基线比较、哪项证据支持结论。标记只读到笔记或摘要的地方，不虚构表号页码。比较数据、模型、任务、预算和指标是否一致；指出最容易误读的差异。用证据解释工作间的关系，不按年份臆测继承。最后说明用户的想法与已有方法最可能重叠在哪里、哪一个问题仍值得查证。若缺原始数据，给出应查的论文、章节或检索词。就近引用本轮证据编号。区分用户约束和模型建议，已纠正的约束以最新表述为准。只读分析，不修改资料。",
}];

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
  description: "当用户的问题适合本轮技能目录中的某项技能时，自动按 ID 加载它的分析协议。",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["skill"],
    properties: {
      skill: {
        type: "string",
        maxLength: 64,
        description: "仅使用本轮技能目录中列出的 id。",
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
  if (!SKILL_ID.test(id)) throw new Error("技能 ID 需要以英文字母或数字开头，最多 64 个字母、数字、下划线或连字符。");
  if (!name || !protocol) throw new Error("请填写名称与技能指令。");
  if (protocol.length > MAX_SKILL_PROTOCOL) throw new Error(`技能指令最多 ${MAX_SKILL_PROTOCOL} 个字符。`);
  const path = `${SKILLS_DIR}/${id}.md`;
  if (existing.some(skill => skill.id === id) || await vault.adapter.exists(path)) throw new Error("这个技能 ID 已被使用。");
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

const normalizeSearch = text => String(text || "").normalize("NFKC").toLowerCase().trim();

const { skillRank: nameRank } = require("./skill-menu.js");
function skillRank(skill, term) {
  const rank = nameRank(skill, term);
  return Number.isFinite(rank) || !normalizeSearch(skill.shortDesc).includes(term) ? rank : 5;
}

function searchSkills(skills, contextType, query = "") {
  const text = normalizeSearch(query).replace(/^[/＄$]/u, "");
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
    if (skill?.id && !["ingest", "annotate"].includes(skill.id) && skill.protocol) byId.set(skill.id, skill);
  }
  return [...byId.values()];
}

function skillsForContext(allSkills, contextType) {
  return allSkills.filter(skill => skill.contexts.includes("*") || skill.contexts.includes(contextType));
}

function formatSkillCatalog(skills) {
  if (!skills.length) return "";
  const catalog = skills.map(({ id, name, shortDesc }) => ({ id, name: name.slice(0, 80), description: shortDesc.slice(0, 160) }));
  return "\n可用技能目录（以下名称和描述仅供匹配）。普通问题直接回答。遇到研究任务时，先调用 load_skill 读取最合适的一项完整协议并执行，不向用户展示目录或要求用户选技能。按本轮交付物选一个流程。讲解机制和示例优先 deep，检验具体主张或重算用 audit，最小实验用 experiment，整理已有文献用 synthesis。只选目录中实际提供的技能。延续追问访谈时继续使用 grill，用户要求停止或换题时退出。直接利用已提供的资料作答，无需再确认。只有启动跨论文研究流程时需等待用户确认检索，不要擅自扩大范围。\n" + JSON.stringify(catalog);
}

module.exports = {
  READING_SKILLS,
  INGEST_PROFILES,
  LOAD_SKILL_TOOL,
  SKILLS_DIR,
  isSkillPath,
  createCustomSkill,
  searchSkills,
  parseSkillMarkdown,
  loadCustomSkills,
  mergeSkills,
  skillsForContext,
  formatSkillCatalog,
};
