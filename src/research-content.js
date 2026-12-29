"use strict";

const { markdownHeadings } = require("./markdown-headings.js");
const { splitFrontmatter, patchScalarField } = require("./core/frontmatter.js");

const sectionNames = {
  question: ["核心问题", "研究问题", "问题定义", "调研问题"],
  conclusions: ["主要结论", "核心结论", "调研结论", "结论", "总结与展望"],
  abstract: ["摘要", "概述", "综述", "整体综述", "内容摘要", "执行摘要", "abstract", "overview"],
  goal: ["研究目标", "想法", "目标", "项目目标", "核心思路"],
  current: ["当前进展", "最新进展"],
  next: ["下一步", "下一步计划", "后续计划", "待办", "待验证"],
  progress: ["进展记录", "研究进展记录", "进展日志", "研究日志"],
  routes: ["研究路线", "论文与发现", "综合分析"],
  open: ["开放问题"],
  proposal: ["研究方案"],
  validation: ["验证计划", "实验计划"],
  critique: ["想法审查"],
  references: ["参考论文", "参考文献"],
};

function researchSections(text, keys) {
  const tail = splitFrontmatter(text)?.tail ?? text;
  const headings = markdownHeadings(tail, text.length - tail.length);
  return Object.fromEntries(keys.map(key => {
    const matches = [];
    for (const [index, heading] of headings.entries()) {
      if (!sectionNames[key].includes(heading.name)) continue;
      const end = headings.slice(index + 1).find(next => next.level <= heading.level)?.start ?? text.length;
      matches.push({ ...heading, end, text: text.slice(heading.contentStart, end).trim() });
    }
    const selected = matches.find(section => section.text) || matches[0];
    return [key, selected ? { ...selected, ambiguous: matches.length > 1 } : null];
  }));
}

function researchSection(text, key) {
  return researchSections(text, [key])[key];
}

function ideaGoal(section) {
  if (!section?.text) return "";
  const text = section.text;
  const nested = markdownHeadings(text)[0];
  return text.slice(0, nested?.start).replace(/<!--[\s\S]*?-->/g, "").trim().slice(0, 2000);
}

function projectProgress(text, section = researchSection(text, "progress")) {
  if (!section) return [];
  const body = text.slice(section.contentStart, section.end);
  const headings = markdownHeadings(body);
  return headings.flatMap((heading, index) => {
    if (heading.level !== section.level + 1 || !/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(heading.title)) return [];
    const end = headings.slice(index + 1).find(h => h.level <= heading.level)?.start ?? body.length;
    const entry = body.slice(heading.contentStart, end).trim();
    const stamp = Date.parse(heading.title);
    return entry && Number.isFinite(stamp) ? [{ stamp, text: entry, start: heading.start, end }] : [];
  }).reverse().sort((a, b) => b.stamp - a.stamp);
}

// Display only. Progress offsets are relative to the original log, before sorting by date.
function ideaNoteContent(content, sections, records) {
  const { next, current, progress, goal } = sections;
  const blocks = [next, !records.length && current, progress, !goal?.text && goal]
    .filter(section => section?.level === 2 && !section.ambiguous);
  for (const section of blocks.sort((a, b) => b.start - a.start)) {
    let retained = "";
    if (section === progress) {
      let log = content.slice(section.contentStart, section.end);
      for (const { start, end } of [...records].sort((a, b) => b.start - a.start)) {
        log = log.slice(0, start) + log.slice(end);
      }
      if (log.trim()) retained = content.slice(section.start, section.contentStart) + log;
    }
    content = content.slice(0, section.start) + retained + content.slice(section.end);
  }
  return content;
}

function patchResearchStatus(text, field, value) {
  const parts = splitFrontmatter(text);
  if (!parts && /^---\r?\n/.test(text)) throw new Error("请在原笔记中检查属性区。");
  const tail = parts?.tail ?? text;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const head = text.slice(0, text.length - tail.length).replace(/\r\n/g, "\n");
  return patchScalarField(head || "---\n\n---\n", field, value).replace(/\n/g, eol) + tail;
}

function nextStepFormat(section) {
  const text = section?.text || "";
  const lines = text.split(/\r?\n/);
  const tasks = lines.flatMap((line, index) => {
    const task = /^( {0,3}[-+*] +\[)([ xX])(?=\] +\S)/.exec(line);
    return task ? [{ line: index, checked: task[2].toLowerCase() === "x",
      label: line.slice(task[0].length + 1).trim(), column: task[1].length }] : [];
  });
  if (section?.ambiguous) return { type: "markdown" };
  if (tasks.length && tasks.length === lines.filter(line => line.trim()).length) return { type: "tasks", tasks };
  const structural = /^(?: {4}|\t|[#!>|~`*+-]|\d+[.)]\s|<!--|\$\$)|(?:!?(?:\[\[|\[[^\]]+\]\()|<[^>]+>|`)/;
  if (lines.some(line => structural.test(line))) return { type: "markdown" };
  return { type: lines.length === 1 ? "line" : "paragraphs" };
}

function replaceResearchSection(text, key, expected, value) {
  const section = researchSection(text, key);
  if (section?.ambiguous || (section?.text ?? "") !== expected) throw new Error("原文已更改，请刷新后重试。");
  if (!splitFrontmatter(text) && /^---\r?\n/.test(text)) throw new Error("请在原笔记中检查属性区。");
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const content = value.trim().replace(/\r?\n/g, eol);
  let result;
  if (section) {
    const oldBody = text.slice(section.contentStart, section.end);
    if (section.text) {
      const start = section.contentStart + oldBody.indexOf(section.text);
      result = text.slice(0, start) + content + text.slice(start + section.text.length);
    } else {
      const prefix = text.slice(0, section.contentStart);
      result = prefix + (prefix.endsWith("\n") ? "" : eol) + eol + content + eol + eol + text.slice(section.end);
    }
  } else {
    const heading = key === "question" ? "研究问题" : "待办";
    result = text + (text ? eol + eol : "") + "## " + heading + eol + eol + content + eol;
  }
  if ((researchSection(result, key)?.text ?? "") !== content) throw new Error("请在原笔记中编辑这段 Markdown。");
  return result;
}

function replaceNextStep(text, expected, value) {
  if ([expected, value.trim()].some(content => nextStepFormat({ text: content }).type === "markdown")) {
    throw new Error("请在原笔记中编辑这段 Markdown。");
  }
  return replaceResearchSection(text, "next", expected, value);
}

function toggleNextTask(section, index, checked) {
  const task = nextStepFormat(section).tasks?.[index];
  if (!task) throw new Error("找不到要更新的任务。");
  const eol = section.text.includes("\r\n") ? "\r\n" : "\n";
  const lines = section.text.split(/\r?\n/);
  const line = lines[task.line];
  lines[task.line] = line.slice(0, task.column) + (checked ? "x" : " ") + line.slice(task.column + 1);
  return lines.join(eol);
}

function nextTasks(section) {
  const format = nextStepFormat(section);
  if (format.type === "markdown") return null;
  if (format.tasks) return format.tasks;
  return (section?.text || "").split(/\r?\n\s*\r?\n/)
    .map(text => ({ label: text.trim().replace(/\r?\n/g, " "), checked: false })).filter(task => task.label);
}

function changeNextTasks(section, { type, index, label, checked }) {
  const tasks = nextTasks(section);
  if (!tasks) throw new Error("请在原笔记中编辑待办。");
  const text = section?.text || "";
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const list = nextStepFormat(section).type === "tasks" ? text :
    tasks.map(task => "- [ ] " + task.label).join(eol);
  if (type === "add") return [list, "- [ ] " + label].filter(Boolean).join(eol);
  if (type === "toggle") return toggleNextTask({ text: list }, index, checked);
  const task = nextStepFormat({ text: list }).tasks?.[index];
  if (!task) throw new Error("找不到要更新的待办。");
  const lines = list.split(/\r?\n/);
  if (label) lines[task.line] = lines[task.line].slice(0, task.column + 2) + " " + label;
  else lines.splice(task.line, 1);
  return lines.join(eol).trim();
}

function appendProjectProgress(text, value, date = new Date()) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const section = researchSection(text, "progress");
  const stamp = date.toISOString().replace(/\.\d{3}Z$/, "Z");
  const content = value.trim().split(/\r?\n/).map(line => "> " + line).join(eol);
  const depth = (section?.level ?? 2) + 1;
  if (depth > 6) throw new Error("请在原笔记中调整进展记录的标题层级。");
  const entry = "#".repeat(depth) + " " + stamp + eol + eol + content + eol + eol;
  const next = section
    ? text.slice(0, section.end) + eol + eol + entry + text.slice(section.end)
    : text + eol + eol + "## 进展记录" + eol + eol + entry;
  if (!projectProgress(next).some(record => record.stamp === Date.parse(stamp) && record.text === content.trim())) {
    throw new Error("请在原笔记中检查进展记录章节。");
  }
  return next;
}

module.exports = { researchSections, ideaGoal, ideaNoteContent, projectProgress, patchResearchStatus, nextStepFormat, nextTasks, changeNextTasks, replaceResearchSection,
  replaceNextStep, toggleNextTask, appendProjectProgress };
