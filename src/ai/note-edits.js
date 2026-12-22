"use strict";

const { markdownHeadings } = require("../markdown-headings.js");
const { citationIds } = require("./chat-markdown.js");
const { auditCitations } = require("./citation-evidence.js");

const OVERVIEW = /^(整体综述|整体概括|论文概览|overview)$/;
const DETAILS = /^(论文细节|论文详情|paper details)$/;
const NOTES = /^(阅读随记|个人理解|阅读笔记)$/;
const PERSONAL = /^(阅读随记|个人理解|阅读笔记|我的理解|我的批注(?:与\s*open debates)?|批注)$/;
const TOPIC = /^(综合分析|研究综述|整体综述|概览|比较|overview|analysis)$/;
const NAVIGATION = /^(路径|导航|相关论文|参考文献|论文)$/;
const FRONT = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const EDIT_VERB = /(?:更新|完善|扩写|改写|重写|重新写|修正|修改|补充|润色|写入|写进|写到|整理到|加进去|加到|update|rewrite|revise|expand|append|edit)/i;
const EDIT_TARGET = /(?:笔记|随记|综述|论文细节|实验章节|当前章节|这一节|这[一两]?段|前[一两]?段|加进去|专题|\bnotes?\b|\bsection\b|\bparagraph\b)/i;
const NO_EDIT = /(?:不要|不用|无需|不必|禁止|先别|别(?:再|帮我)?)(?:实际|直接|先|自动|帮我|再)*\s*(?:更新|完善|改写|修改|写入|写进|写到|补充|编辑|整理到)|\b(?:do not|don['’]t|without)\s+(?:edit|update|rewrite|save|write)\b/i;

const PROPOSE_NOTE_EDITS = {
  name: "propose_note_edits", description: "生成当前笔记的待审阅修改方案。只能提交当前请求提供的目标编号，不会写文件。",
  inputSchema: { type: "object", additionalProperties: false, required: ["edits"], properties: {
    edits: { type: "array", minItems: 1, maxItems: 4, items: {
      type: "object", additionalProperties: false, required: ["target", "content", "sources"],
      properties: {
        target: { type: "integer", minimum: 1 },
        content: { type: "string", maxLength: 22000, description: "修改后的 Markdown 正文。追加时仅提交新增内容。保留证据编号 [n]。" },
        sources: { type: "array", minItems: 1, maxItems: 20, items: { type: "integer", minimum: 1 } },
      },
    } },
  } },
};

function wantsNoteEdit(context, question, skill) {
  if (NO_EDIT.test(question)) return false;
  if (skill?.id === "update") return true;
  if (!EDIT_VERB.test(question)) return false;
  return EDIT_TARGET.test(question) || Boolean(context.selection && /(?:帮我|请|一下|please)/i.test(question) &&
    /(?:这[里些]|选中|替换|修正|润色|改写|重新写|rewrite|revise)/i.test(question));
}

function wantsFullPaper(question) {
  return /(?:整篇|全篇|全文|通读|整份|full (?:paper|text|pdf)|entire paper)/i.test(question) &&
    /(?:总结|综述|概括|阅读|通读|解读|summari[sz]e|review|read)/i.test(question);
}

function noteEditPlan(context, question, file, original) {
  const bodyStart = original.match(FRONT)?.[0].length || 0;
  const headings = markdownHeadings(original.slice(bodyStart), bodyStart);
  const sections = headings.filter(heading => heading.level <= 2);
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const insertAt = sections.find(item => item.level === 2 && NAVIGATION.test(item.name))?.start ?? original.length;
  const targets = [];
  const mode = /(?:写进|写入|写到|加进去|加到|追加|补充|append|add (?:it|this))/i.test(question) &&
    !/(?:重写|改写|替换|rewrite|replace)/i.test(question) ? "append" : "replace";
  const notes = /(?:阅读随记|读书笔记|阅读笔记|reading notes)/i.test(question);
  const overview = /(?:整体综述|论文概览|overall summary)/i.test(question);
  const details = /(?:论文细节|论文详情|实验章节|方法章节|paper details)/i.test(question);
  const finish = () => ({ path: file.path, file, title: context.title, original, eol, targets });
  const endOf = heading => headings.find(item => item.start > heading.start && (item.level <= heading.level ||
    !PERSONAL.test(heading.name) && PERSONAL.test(item.name)))?.start ?? original.length;
  function add(title, matches, operation = mode) {
    if (matches.length > 1) throw new Error(`「${title}」出现多次，请先确定修改位置。`);
    const heading = matches[0];
    const bounds = heading ? [heading.contentStart, endOf(heading)] : [insertAt, insertAt];
    if (operation === "replace" && bounds[1] - bounds[0] > 18000)
      throw new Error(`「${title}」篇幅较长。请选择一个小节或一段正文再改写。`);
    targets.push({ id: targets.length + 1, title: heading?.title || title, level: heading?.level || 2,
      operation: heading ? operation : "create", start: bounds[0], end: bounds[1] });
  }
  if (context.type === "topic") {
    const analysis = sections.filter(item => item.level === 2 && TOPIC.test(item.name));
    add("综合分析", analysis, /(?:整理到|写进|加到)/.test(question) ? "append" : mode);
    return finish();
  }
  if (context.type === "direction") {
    add("方向综述", sections.filter(item => item.level === 2 && /^(方向综述|研究综述)$/.test(item.name)));
    return finish();
  }
  const paperSections = sections.filter(item => item.level === 2);
  const publicSections = paperSections.filter(item => OVERVIEW.test(item.name) || DETAILS.test(item.name));
  const selection = context.type === "paper" && context.selection;
  if (selection && /(?:选中|这[一]?段|这部分|这句|selected|this (?:text|paragraph))/i.test(question)) {
    const text = selection.replace(/\r?\n/g, eol);
    const candidates = notes || NOTES.test(context.section || "") ?
      headings.filter(item => NOTES.test(item.name)) : publicSections;
    const start = original.indexOf(text, bodyStart);
    const section = candidates.find(item => start >= item.contentStart && start + text.length <= endOf(item));
    if (start < 0 || !section || original.indexOf(text, start + 1) >= 0 ||
      headings.some(item => item.start >= start && item.start < start + text.length))
      throw new Error("找不到唯一的可编辑原文。请在完整笔记里选中一段正文后重试。");
    targets.push({ id: 1, title: section.title, operation: "selection", level: 6, start, end: start + text.length });
    return finish();
  }
  const named = headings.filter(item => item.level >= 3 && item.title.length > 1 && question.includes(item.title) &&
    publicSections.some(section => item.start > section.contentStart && item.start < endOf(section)));
  if (!notes && named.length === 1) {
    add(named[0].title, named);
    return finish();
  }
  if (notes) add("阅读随记", paperSections.filter(item => NOTES.test(item.name)), "append");
  if (overview || (!details && !notes && !/(?:实验|消融)/.test(question))) add("整体综述", paperSections.filter(item => OVERVIEW.test(item.name)));
  if (details || (!overview && !notes)) {
    const main = paperSections.filter(item => DETAILS.test(item.name));
    const experiment = /(?:实验|消融)/.test(question) && main.length === 1 && headings.filter(item => item.level === 3 &&
      item.start > main[0].start && item.start < endOf(main[0]) && /^(?:实验|消融|experiments?|evaluation|results)/i.test(item.name));
    if (experiment?.length === 1) add(experiment[0].title, experiment);
    else add("论文细节", main, main.length && /(?:实验|消融)/.test(question) ? "append" : mode);
  }
  return finish();
}

function describeNoteEdit(plan) {
  return JSON.stringify({ target: plan.title, sections: plan.targets.map(({ id, title, operation, start, end }) =>
    ({ id, title, operation, current: operation === "append" && NOTES.test(title.toLowerCase()) ?
      undefined : operation === "append" ? plan.original.slice(start, Math.min(end, start + 4000)) : plan.original.slice(start, end) })) });
}

function noteEvidence(source, targetPath) {
  const location = source.page ? `PDF 第 ${source.page} 页` + (source.locator?.label ? ` · ${source.locator.label}` : "") :
    source.section || "笔记";
  const label = [source.title, location].filter(Boolean).join(" · ").replace(/[\[\]|\r\n]/g, "");
  if (!source.path || source.path === targetPath || /[#|\[\]\r\n]/.test(source.path)) return label;
  const anchor = source.page ? "#page=" + source.page : source.section && !/[#|\[\]\r\n]/.test(source.section) ? "#" + source.section : "";
  return `[[${source.path}${anchor}|${label}]]`;
}

function buildNoteChange(plan, args, evidence) {
  if (!args || Object.keys(args).some(key => key !== "edits") || !Array.isArray(args.edits) ||
    !args.edits.length || args.edits.length > plan.targets.length) throw new Error("修改方案格式无效。");
  const used = new Set();
  const changes = args.edits.map(edit => {
    const target = plan.targets.find(item => item.id === edit?.target);
    if (!target || used.has(target.id) || Object.keys(edit).some(key => !["target", "content", "sources"].includes(key)) ||
      typeof edit.content !== "string" || edit.content.length > 22000 || !Array.isArray(edit.sources) ||
      !edit.sources.length || edit.sources.length > 20 || edit.sources.some(id => !Number.isSafeInteger(id) || !evidence.get(id)?.body))
      throw new Error("修改必须使用本轮提供的目标和证据编号。");
    used.add(target.id);
    const content = edit.content.trim().replace(/\r?\n/g, plan.eol);
    if (!content || /^---[ \t]*$/m.test(content) ||
      /原文\s*PDF\s*[：:]|!\[|<\/?(?:script|iframe|object|img|video|audio|svg|link|style|embed|form|a|div|span)\b[^<>\r\n]*>/i.test(content) ||
      markdownHeadings(content).some(h => h.level <= target.level || NAVIGATION.test(h.name) || PERSONAL.test(h.name)))
      throw new Error("请只提交该章节的正文，保留原有属性、导航和阅读随记。");
    const ids = [...new Set(edit.sources)];
    if ([...citationIds(content)].some(id => !ids.includes(id))) throw new Error("正文含有未列出的证据编号。");
    const before = plan.original.slice(target.start, target.end);
    const references = ids.map(id => `[${id}] ${noteEvidence(evidence.get(id), plan.path)}`).join("；");
    const annotated = target.operation === "selection" ? content + `（依据 ${references}）` :
      content + plan.eol + plan.eol + "依据 " + references;
    return { ...target, before, content: annotated, sources: ids, audit: auditCitations(content, evidence) };
  });
  const { eol } = plan;
  let next = plan.original;
  const order = changes.slice().sort((a, b) => b.start - a.start || b.end - a.end || b.id - a.id);
  for (const change of order) {
    const { operation, title, start, end, before } = change;
    const text = operation === "selection" ? change.content : operation === "create" ?
      `${eol}## ${title}${eol}${eol}${change.content}${eol}${eol}` :
      operation === "append" ? `${before.trimEnd()}${eol}${eol}${change.content}${eol}${eol}` :
      `${eol}${change.content}${eol}${eol}`;
    next = next.slice(0, start) + text + next.slice(end);
  }
  if (next === plan.original) throw new Error("这份方案没有修改内容。");
  return { ...plan, changes, next, state: "pending" };
}

module.exports = { PROPOSE_NOTE_EDITS, wantsNoteEdit, wantsFullPaper, noteEditPlan, describeNoteEdit, buildNoteChange };
