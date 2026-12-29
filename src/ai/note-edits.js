"use strict";

const { markdownHeadings } = require("../markdown-headings.js");
const { citationClaims, standaloneParagraphLines } = require("./chat-markdown.js");
const { auditCitationClaims } = require("./citation-evidence.js");
const { researchSections } = require("../research-content.js");

const OVERVIEW = /^(整体综述|整体概括|论文概览|overview)$/;
const DETAILS = /^(论文细节|论文详情|paper details)$/;
const NOTES = /^(阅读随记|个人理解|阅读笔记)$/;
const PERSONAL = /^(阅读随记|个人理解|阅读笔记|我的理解|我的批注(?:与\s*open debates)?|批注)$/;
const TOPIC = /^(综合分析|研究综述|整体综述|概览|比较|overview|analysis)$/;
const NAVIGATION = /^(路径|导航|相关论文|参考文献|论文)$/;
const FRONT = /^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
const EDIT_VERB = /(?:更新|完善|扩写|改写|重写|重新写|修正|修改|补充|补全|润色|写入|写进|写到|整理到|整理进|写回|记到|记进|合并到|整合到|整合进|加进去|加到|\b(?:update|rewrite|revise|expand|append|edit)\b)/i;
const EDIT_TARGET = /(?:笔记|随记|综述|论文细节|实验章节|当前章节|这一节|这[一两]?段|前[一两]?段|加进去|专题|\bnotes?\b|\bsection\b|\bparagraph\b)/i;
const REMOVE = /(?:删除|删掉|删去|去掉|移除|去除|清理|\b(?:remove|delete)\b)/i;
const EDIT_ACTION = `(?:${EDIT_VERB.source}|${REMOVE.source}|编辑|改|写|删|动原文|动笔记|保存|覆盖)`;
const NO_EDIT = new RegExp(`(?:不要|不用|无需|不必|不需要|禁止|(?<![分区])别|先不|暂不|不准)(?:实际|直接|先|自动|帮我|再|真的|进行)*(?:[把将][^。！？?!，,\\n]{0,24})?\\s*${EDIT_ACTION}`, "i");
const ASK_ABOUT_EDIT = new RegExp(`(?:怎么|怎样|如何|要不要|是否|该不该|需不需要|有必要|哪里|哪些|如果要)[^。！？?!，,\\n]{0,18}${EDIT_ACTION}`, "i");

// Advice and explicit opt-outs take priority over keywords and skill shortcuts.
// A polite request ("能帮我修改吗？") can still be an instruction.
function declinesNoteEdit(question) {
  if (NO_EDIT.test(question) || ASK_ABOUT_EDIT.test(question)) return true;
  if (/(?:只|仅|先)(?:想|要|需要)?(?:讨论|聊聊|(?:给我?|说|提(?:供)?)(?:一下|点)?(?:修改|改写|优化|完善)?(?:建议|意见|思路|方案))/.test(question)) return true;
  if (/(?:修改|完善|改写)(?:建议|思路|意见)[？?。！!\s]*$/.test(question)) return true;
  if (/(?:吗|么|嘛|[?？])[?？。\s]*$/.test(question) && (EDIT_VERB.test(question) || REMOVE.test(question)) &&
      !/(?:能否|能不能|能|可以|可否)(?:请你|帮我|麻烦你)|\b(?:can|could|will|would) you\b/i.test(question)) return true;
  return /\b(?:do not|don['’]t|without|should (?:i|we)|how (?:to|(?:can|should|do) (?:i|we)))\s+(?:actually\s+|directly\s+)?(?:edit|updat|rewrit|revis|sav|writ|remov|delet|chang|modif|expand|append)\w*\b|\b(?:advice|suggestions?) only\b/i.test(question);
}

const PROPOSE_NOTE_EDITS = {
  name: "propose_note_edits", description: "生成当前笔记的待审阅修改方案。保留原有引用；删减和润色不需要新证据时，sources 提交空数组。",
  inputSchema: { type: "object", additionalProperties: false, required: ["edits"], properties: {
    edits: { type: "array", minItems: 1, maxItems: 4, items: {
      type: "object", additionalProperties: false, required: ["target", "content", "sources"],
      properties: {
        target: { type: "integer", minimum: 1 },
        content: { type: "string", maxLength: 22000, description: "修改后的 Markdown 正文。追加时仅提交新增内容。保留未修改正文的原有引用编号。" },
        sources: { type: "array", maxItems: 20, items: { type: "integer", minimum: 1 } },
      },
    } },
  } },
};

// Describing existing text ("专题已经写到的内容") is not an edit request.
function editRequestText(question) {
  return question.replace(/(?:已经|之前|曾经|刚才|原先|前面|已)?(?:写到|写进|写入|补充|修改|更新|整理进|整合到|整合进|记到|记进)(?:过)?的/g, "");
}

function wantsNoteEdit(context, question) {
  if (declinesNoteEdit(question)) return false;
  if (REMOVE.test(question) && (EDIT_TARGET.test(question) || /(?:文档|依据|选中|当前页)/.test(question))) return true;
  question = editRequestText(question);
  if (!EDIT_VERB.test(question)) return false;
  return EDIT_TARGET.test(question) || Boolean(context.selection && /(?:帮我|请|一下|please)/i.test(question) &&
    /(?:这[里些]|选中|替换|修正|润色|改写|重新写|rewrite|revise)/i.test(question));
}

function evidenceCleanupRequest(question) {
  return /^(?:请|麻烦)?(?:帮我)?(?:把)?\s*(?:(?:这[篇份])?(?:文档|笔记|论文)(?:里|中|里面)?的)?(?:删除|删掉|删去|去掉|移除|去除|清理)\s*(?:(?:这[篇份])?(?:文档|笔记|论文)(?:里|中|里面)?的)?(?:所有|两段|末尾的)?[「“"『]?依据(?:清单|列表|段落)?[」”"』]?(?:都?(?:删掉|删除|去掉))?(?:[，,。\s]*(?:保留正文(?:和引用)?|保留正文引用))?[。！!\s]*$/.test(question.trim());
}

function wantsFullPaper(question) {
  if (/(?:只|仅)(?:依据|根据|看|读|用|总结|概括)(?:这篇论文的|当前|可见|现有)?(?:摘要|笔记|选中)|(?:不要|无需|不用)(?:看|读|读取|检索|访问)?\s*(?:全文|PDF)/i.test(question)) return false;
  if (/(?:总结|概括|精读|评审)(?:一下)?(?:这篇|该|当前)(?:论文|文章)(?!的)|(?:完整|详细)(?:地)?(?:总结|概括)(?:一下)?(?:论文|文章)|(?:summari[sz]e|review) (?:this|the) paper\b/i.test(question)) return true;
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
  const mode = /(?:写进|写入|写到|加进去|加到|追加|补充|append|add (?:it|this))/i.test(editRequestText(question)) &&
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
    add("综合分析", analysis, /(?:整理到|整理进|写回|记到|记进|合并到|整合到|整合进|写进|加到)/.test(question) ? "append" : mode);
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

const RESEARCH_DRAFT_SECTIONS = {
  topic: [["question", "研究问题"], ["conclusions", "主要结论"], ["routes", "研究路线"], ["open", "开放问题"]],
  idea: [["goal", "研究目标"], ["proposal", "研究方案"], ["validation", "验证计划"], ["next", "待办"]],
};
const readable = section => Boolean(section?.text.replace(/<!--[\s\S]*?-->/g, "").trim());

function canStartResearchDraft(kind, text) {
  const keys = RESEARCH_DRAFT_SECTIONS[kind]?.map(([key]) => key);
  if (!keys) return false;
  const sections = researchSections(text, keys);
  if (!keys.every((key, index) => !sections[key]?.ambiguous && (index === 0 || !readable(sections[key])))) return false;
  const bodyStart = text.match(FRONT)?.[0].length || 0;
  const headings = markdownHeadings(text.slice(bodyStart), bodyStart).filter(heading => heading.level <= 2);
  if (readable({ text: text.slice(bodyStart, headings[0]?.start) })) return false;
  return headings.every((heading, index) =>
    heading.start === sections[keys[0]]?.start || PERSONAL.test(heading.name) ||
    /^(?:来自阅读随记|参考论文|参考文献|路径|导航|相关论文)$/.test(heading.name) ||
    !readable({ text: text.slice(heading.contentStart, headings[index + 1]?.start) }));
}

function researchDraftPlan(context, file, original, { review = false, appendExisting = false } = {}) {
  const bodyStart = original.match(FRONT)?.[0].length || 0;
  if (!bodyStart && /^\uFEFF?---(?:\r?\n|$)/.test(original)) throw new Error("请先核对笔记属性。");
  if (review) {
    const eol = original.includes("\r\n") ? "\r\n" : "\n";
    const sections = researchSections(original, ["critique", "references"]);
    const section = sections.critique;
    if (section?.ambiguous) throw new Error("请先核对重复的想法审查章节。");
    const start = section?.contentStart ?? original.length;
    return { path: file.path, file, title: context.title, original, eol, researchDraft: true, kind: "idea",
      targets: [{ id: 1, key: "review", title: "想法审查", operation: section ? "append" : "create",
        level: section?.level || 2, start, end: section?.end ?? start }],
      references: sections.references, referenceAt: original.length };
  }
  const headings = RESEARCH_DRAFT_SECTIONS[context.type];
  const sections = researchSections(original, [...headings.map(([key]) => key), "references"]);
  if (sections.references?.ambiguous) throw new Error("请先核对重复的参考论文章节。");
  if (!canStartResearchDraft(context.type, original)) {
    if (!appendExisting) throw new Error("这份笔记已有研究正文或重复章节，请回到笔记核对。");
    const method = context.type === "topic" ? "AI 调研" : "AI 方案";
    const existing = new Set(markdownHeadings(original.slice(bodyStart), bodyStart).map(heading => heading.title));
    const end = original.length;
    const targets = headings.map(([key, title], index) => {
      const base = `${method} · ${title}`;
      let heading = base;
      for (let n = 2; existing.has(heading); n++) heading = `${base} ${n}`;
      return { id: index + 1, title: heading, key, level: 2, operation: "create", start: end, end };
    });
    return { path: file.path, file, title: context.title, original, eol: original.includes("\r\n") ? "\r\n" : "\n",
      targets, researchDraft: true, kind: context.type, references: sections.references, referenceAt: end };
  }
  const insertAt = sections.references?.start ?? markdownHeadings(original.slice(bodyStart), bodyStart)
    .find(heading => heading.name === "来自阅读随记" || PERSONAL.test(heading.name))?.start ?? original.length;
  const targets = headings.flatMap(([key, title], index) => {
    const section = sections[key];
    if (readable(section)) return [];
    const beforeNext = headings.slice(index + 1).map(([next]) => sections[next]).find(Boolean)?.start;
    return [{ id: index + 1, title: section?.title || title, key, level: section?.level || 2,
      operation: section ? "replace" : "create", start: section?.contentStart ?? beforeNext ?? insertAt,
      end: section?.end ?? beforeNext ?? insertAt }];
  });
  return { path: file.path, file, title: context.title, original, eol: original.includes("\r\n") ? "\r\n" : "\n",
    targets, researchDraft: true, kind: context.type, references: sections.references, referenceAt: insertAt };
}

function noteEvidence(source, targetPath) {
  const location = source.page ? `PDF 第 ${source.page} 页` + (source.locator?.label ? ` · ${source.locator.label}` : "") :
    source.section || "笔记";
  const label = [source.title, location].filter(Boolean).join(" · ").replace(/[\[\]|\r\n]/g, "");
  if (!source.path || source.path === targetPath || /[#|\[\]\r\n]/.test(source.path)) return label;
  const anchor = source.page ? "#page=" + source.page : source.section && !/[#|\[\]\r\n]/.test(source.section) ? "#" + source.section : "";
  return `[[${source.path}${anchor}|${label}]]`;
}

function newCitationClaims(before, content) {
  const existing = new Map();
  const keyOf = ({ claim, ids }) => JSON.stringify([claim, ids]);
  for (const claim of citationClaims(before)) {
    if (!claim.ids.length) continue;
    const key = keyOf(claim);
    existing.set(key, (existing.get(key) || 0) + 1);
  }
  return citationClaims(content).filter(claim => {
    if (!claim.ids.length) return false;
    const key = keyOf(claim);
    const remaining = existing.get(key) || 0;
    if (remaining) existing.set(key, remaining - 1);
    return remaining === 0;
  });
}

function buildEvidenceCleanup(plan) {
  const changes = [];
  for (const target of plan.targets) {
    const { start, end } = target;
    const before = plan.original.slice(start, end);
    const paragraphs = standaloneParagraphLines(before);
    const lines = before.match(/[^\n]*\n|[^\n]+$/g) || [];
    // Only match the separate paragraphs emitted by buildNoteChange.
    const isEvidence = at => paragraphs.has(at) && /^依据 \[\d{1,3}\] \S/.test(lines[at]);
    const content = lines.filter((line, index) => !isEvidence(index) &&
      !(!line.trim() && isEvidence(index - 1) && index > 1 && !lines[index - 2].trim())).join("");
    if (content !== before) changes.push({ ...target, operation: "cleanup", before, content, sources: [], audit: [] });
  }
  if (!changes.length) return null;
  let next = plan.original;
  for (const { start, end, content } of changes.slice().sort((a, b) => b.start - a.start))
    next = next.slice(0, start) + content + next.slice(end);
  return { ...plan, changes, next, state: "pending" };
}

function materializeNoteChanges(plan, changes) {
  const { eol, original } = plan;
  let next = original;
  const order = changes.slice().sort((a, b) => b.start - a.start || b.end - a.end || b.id - a.id);
  for (const change of order) {
    const { operation, title, start, end, before } = change;
    const text = operation === "selection" ? change.content : operation === "create" ?
      `${eol}## ${title}${eol}${eol}${change.content}${eol}${eol}` :
      operation === "append" ? `${before.trimEnd()}${eol}${eol}${change.content}${eol}${eol}` :
      `${eol}${change.content}${eol}${eol}`;
    next = next.slice(0, start) + text + next.slice(end);
  }
  if (next === original) throw new Error("这份方案没有修改内容。");
  return { ...plan, changes, next, state: "pending" };
}

function buildNoteChange(plan, args, evidence) {
  if (!args || Object.keys(args).some(key => key !== "edits") || !Array.isArray(args.edits) ||
    !args.edits.length || args.edits.length > plan.targets.length) throw new Error("修改方案格式无效。");
  const used = new Set();
  const changes = args.edits.map(edit => {
    const target = plan.targets.find(item => item.id === edit?.target);
    if (!target || used.has(target.id) || Object.keys(edit).some(key => !["target", "content", "sources"].includes(key)) ||
      typeof edit.content !== "string" || edit.content.length > 22000 || !Array.isArray(edit.sources) ||
      edit.sources.length > 20 || edit.sources.some(id => !Number.isSafeInteger(id) || !evidence.get(id)?.body))
      throw new Error("修改必须使用本轮提供的目标和证据编号。");
    used.add(target.id);
    const content = edit.content.trim().replace(/\r?\n/g, plan.eol);
    if (!content || /^---[ \t]*$/m.test(content) ||
      /原文\s*PDF\s*[：:]|!\[|<\/?(?:script|iframe|object|img|video|audio|svg|link|style|embed|form|a|div|span)\b[^<>\r\n]*>/i.test(content) ||
      markdownHeadings(content).some(h => h.level <= target.level || NAVIGATION.test(h.name) || PERSONAL.test(h.name)))
      throw new Error("请只提交该章节的正文，保留原有属性、导航和阅读随记。");
    const ids = [...new Set(edit.sources)];
    const before = plan.original.slice(target.start, target.end);
    const claims = newCitationClaims(target.operation === "append" ? "" : before, content);
    const missingIds = [...new Set(claims.flatMap(claim => claim.ids))].filter(id => !ids.includes(id));
    if (missingIds.length) throw new Error(`新增或改写的正文引用了未登记的本轮编号 ${missingIds.map(id => `[${id}]`).join("、")}。原文中的引用可以随原句保留。`);
    const references = ids.map(id => `[${id}] ${noteEvidence(evidence.get(id), plan.path)}`).join("；");
    const audit = auditCitationClaims(claims, evidence);
    if (plan.researchDraft && audit.length) throw new Error("初稿中的数字或指标无法从引用资料核对。");
    const annotated = plan.researchDraft ? content.replace(/\[(\d+)\]/g, (marker, id) =>
      ids.includes(Number(id)) ? noteEvidence(evidence.get(Number(id)), plan.path) : marker) :
      !references ? content : target.operation === "selection" ? content + `（依据 ${references}）` :
      content + plan.eol + plan.eol + "依据 " + references;
    return { ...target, before, content: annotated, previewContent: plan.researchDraft ? content : undefined, sources: ids, audit };
  });
  const { eol } = plan;
  if (plan.researchDraft && !plan.references?.ambiguous) {
    const papers = new Map();
    for (const id of changes.flatMap(change => change.sources)) {
      const source = evidence.get(id);
      if (!papers.has(source.path)) papers.set(source.path, source);
    }
    const section = plan.references;
    const before = section ? plan.original.slice(section.contentStart, section.end) : "";
    const refs = [...papers.values()].filter(source => {
      const basename = source.path.split("/").pop().replace(/\.md$/i, "");
      return !before.includes(source.path) && !before.includes("[[" + basename);
    }).map(source => "- " + noteEvidence(source, plan.path));
    if (refs.length) changes.push({ id: 5, title: section?.title || "参考论文", level: 2,
      operation: section ? "append" : "create", start: section?.contentStart ?? plan.referenceAt,
      end: section?.end ?? plan.referenceAt, before, content: refs.join(eol),
      previewContent: refs.join(eol).replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, "$1"), sources: [], audit: [] });
  }
  return materializeNoteChanges(plan, changes);
}

module.exports = { PROPOSE_NOTE_EDITS, wantsNoteEdit, declinesNoteEdit, wantsFullPaper, noteEditPlan, describeNoteEdit, buildNoteChange,
  evidenceCleanupRequest, buildEvidenceCleanup, canStartResearchDraft, researchDraftPlan, materializeNoteChanges };
