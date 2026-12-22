"use strict";

const fs = require("fs");
const path = require("path");
const { createHash } = require("crypto");
const sha256 = value => createHash("sha256").update(value || "").digest("hex");
const { linkedPdfPath } = require("./paper-identity.js");
const builtInSchema = require("../installer/template/_schema/.compiled.json");

function loadText(bundled, source) {
  try { return bundled(); }
  catch (error) {
    // Node-based tools read the same files directly. Esbuild embeds them for standalone installs.
    const file = path.resolve(__dirname, "..", source);
    if (!fs.existsSync(file)) throw error;
    return fs.readFileSync(file, "utf8");
  }
}

const conventions = loadText(() => require("../docs/wiki-conventions.md"), "docs/wiki-conventions.md");
const relations = loadText(() => require("../tools/relation_vocabulary.yml"), "tools/relation_vocabulary.yml");
const version = require("../manifest.json").version;
const scopeParagraphs = conventions.split("\n\n").filter(text => text.startsWith("`deep-research/` 只放") || text.startsWith("自己或团队的工作只写入"));
const RESEARCH_SCOPE = scopeParagraphs.join("\n\n");

function buildAiGuide(schema = builtInSchema) {
  const fields = (schema.fields || builtInSchema.fields).filter(field => field.applies_to?.includes("paper"));
  const summary = fields.map(field => {
    const description = field.description ? "，" + field.description : "";
    return `- \`${field.id}\`（${field.type}${description}）`;
  });
  return [
    "# Pinakes 论文知识库协作指南（自包含副本）",
    `适用插件 ${version} · Schema ${schema.schema_version || builtInSchema.schema_version}`,
    "## 阅读入口",
    "先读研究总览，再看大类别和方向索引。通过摘要和标签筛选候选论文，然后按需阅读整体综述、论文细节和 PDF。",
    conventions.trim(),
    "## 当前 Schema 的论文字段",
    summary.join("\n"),
    "## 关系词表",
    "```yaml\n" + relations.trim() + "\n```",
  ].join("\n\n") + "\n";
}

const TASKS = [
  { id: "complete", label: "补全论文笔记", instruction: "读原文后补全整体综述和论文细节。引用实验时写明设置、结果和适用边界，更新方向索引。" },
  { id: "explain", label: "深入解释方法", instruction: "按问题、输入输出、训练和推理顺序解释核心方法。给关键公式和图表补充原文依据。将答复发给用户，等待用户要求后再写入。" },
  { id: "related", label: "查找相关工作", instruction: "先在当前方向和已有关系中查找相关工作，逐条解释关系依据。将候选和依据发给用户审阅。" },
  { id: "verify", label: "核对原文", instruction: "逐条核对已有笔记中的重要数字、公式和结论，指出原文章节、页码或图表。将差异及建议发给用户审阅。" },
];

async function paperAiContext(plugin, service, notePath, { parseFrontmatter, browseNoteSnapshot, relationTypes }) {
  const state = await service.snapshot();
  const node = state.index.nodes.get(notePath);
  const record = state.records.find(item => item.path === notePath);
  if (node?.kind !== "paper" || !record) throw new Error("这篇论文已移动或删除，请从当前列表重新打开。");
  const fm = parseFrontmatter(record.content);
  const sections = browseNoteSnapshot(record.content);
  const pdf = linkedPdfPath(notePath, fm.pdf);
  const parent = state.index.nodes.get(node.parent);
  const directory = path.posix.dirname(path.posix.dirname(notePath));
  const physical = service.directions(state).find(item => path.posix.dirname(item.path) === directory)?.path || "";
  const destination = node.mainDir.replace(/\.md$/i, "");
  const declared = state.index.nodes.get(destination + ".md") || state.index.byBasename.get(destination);
  const mismatch = !physical || parent?.path !== physical || Boolean(fm.direction && declared?.path !== physical);
  const fields = relationTypes.map(key => [key, fm[key] || "", node.rels[key] || []]);
  const resolved = state.index.edges.filter(edge => (edge.src === notePath || edge.dst === notePath) && relationTypes.includes(edge.type))
    .map(edge => [edge.type, edge.src, edge.dst]).sort((a, b) => a.join("\0").localeCompare(b.join("\0")));
  return {
    title: fm.title || node.title, path: notePath, pdf: pdf && plugin.app.vault.getAbstractFileByPath(pdf) ? pdf : "",
    direction: parent?.path || "", summary: fm.summary || "",
    classification: { declared: fm.direction || "", directory, physical, parent: parent?.path || "", mismatch },
    related: resolved.filter(([, src]) => src === notePath).slice(0, 12).map(([type, , dst]) => `${type} → ${dst}`),
    status: fm.reading || "未读", schema: state.schema,
    // Keep only safe-to-compare public content and fingerprints of personal fields.
    review: {
      version: 2,
      overview: sections.overview, details: sections.details,
      title: fm.title || "", authors: (fm.authors || []).join(", "), venue: fm.venue || "", summary: fm.summary || "",
      personal: {
        notes: sha256(sections.notes), status: sha256(fm.reading), importance: sha256(String(fm.importance ?? "")),
        direction: sha256(JSON.stringify([fm.direction || "", directory, physical, parent?.path || ""])),
        relations: sha256(JSON.stringify([fields, resolved])),
      },
    },
  };
}

function paperTaskPrompt(context, vaultPath, task) {
  const scope = [
    `任务 ${task.label}`, task.instruction, "",
    `目标知识库 ${JSON.stringify(vaultPath)}`,
    `当前论文 ${JSON.stringify(context.title)}`,
    `笔记路径 ${JSON.stringify(context.path)}`,
    `原文 ${context.pdf ? JSON.stringify(context.pdf) : "库内尚无关联 PDF"}`,
    `主方向索引 ${context.direction ? JSON.stringify(context.direction) : "待定"}`,
    `当前阅读状态 ${context.status}`,
    ...(context.summary ? [`索引简介 ${JSON.stringify(context.summary)}`] : []),
    ...context.related.map(item => `已有关系 ${item}`),
    "只处理这篇已有笔记。保留用户的阅读随记、阅读状态、评分和主方向。关系变更需要原文依据。",
    "对重要主张记录对应原文页码或图表编号。PDF 在库内时可用 [[文件名.pdf#page=7|原文图表]] 直接定位，页码需以这份 PDF 为准。",
    "先查看目标库的 AGENTS.md。完成时汇报修改内容、核对过的证据和需要用户决定的事项。",
  ];
  if (task.id === "complete") scope.push(
    "若论文改变了方向的技术路线、代表工作或尚未解决的问题，列出建议更新的位置与对应原文依据，请用户确认后再编辑方向综述。",
    "", buildAiGuide(context.schema));
  else scope.push("先读当前笔记与关联原文，按任务需要查看主方向介绍、索引及已关联论文。缺少原文时明确说明待核实的内容。保留原文件和笔记，等待用户确认后再写入。");
  return scope.join("\n");
}

module.exports = { RESEARCH_SCOPE, buildAiGuide, TASKS, paperAiContext, paperTaskPrompt };
