"use strict";

// Keep the menu and dispatch in sync. A space commits the token, so choosing
// a suggestion never reopens the popup or submits the user's draft.
const slashToken = /^\s*[/／]([\p{L}\p{N}_-]+)(?=[\s:：]|$)/u;
const normalize = value => value.normalize("NFKC").toLowerCase();
const commandQuery = text => text.trimStart().normalize("NFKC").toLowerCase().match(/^\/([\p{L}\p{N}_-]*)$/u)?.[1];
const aliases = new Map([
  ["annotate", ["批注", "标注", "原文标注"]],
  ["ingest", ["解析", "全文解析"]],
  ["update", ["edit", "修改笔记"]],
  ["experiment", ["实验设计", "设计验证"]],
  ["compare", ["论文对比"]],
  ["grillme", ["grill", "grill-me", "追问"]],
  ["grill", ["grillme", "grill-me", "追问"]],
]);
// IDs take precedence over display names and aliases, including those in custom skills.
function skillRank(skill, key) {
  const id = normalize(skill.id), name = normalize(skill.name);
  if (id === key) return 0;
  if (name === key) return 1;
  const terms = [id, name, ...(skill.aliases || []), ...(aliases.get(skill.id) || [])].map(normalize);
  if (terms.includes(key)) return 2;
  if (terms.some(term => term.startsWith(key))) return 3;
  if (terms.some(term => term.includes(key))) return 4;
  return Infinity;
}
// Limit only the initial menu. Explicit commands, automatic routing and
// permission checks always use the full context-specific catalog.
const shortcuts = ["annotate", "ingest", "grillme", "grill", "compare", "research", "update"];
function matchSkills(skills, query) {
  if (!query) {
    const primary = shortcuts.map(id => skills.find(skill => skill.id === id)).filter(Boolean);
    const custom = skills.filter(skill => skill.custom && !shortcuts.includes(skill.id));
    return primary.length || custom.length ? primary.concat(custom) : skills.slice(0, 3);
  }
  const key = normalize(query);
  return skills.map(skill => ({ skill, rank: skillRank(skill, key) }))
    .filter(item => Number.isFinite(item.rank))
    .sort((a, b) => a.rank - b.rank)
    .map(item => item.skill);
}
function resolveSkill(skills, name) {
  const first = matchSkills(skills, name)[0];
  if (first && skillRank(first, normalize(name)) < 3) return first;
}
const pdfSkills = [{ id: "annotate", name: "原文批注" }, { id: "ingest", name: "整篇解析" }];
function missingSkillHint(query, paper) {
  const pdf = query && matchSkills(pdfSkills, query).find(item => skillRank(item, normalize(query)) <= 3);
  if (pdf) return pdf.name + (paper ? "需在设置中启用相应技能。" : "需要先打开已关联 PDF 的论文。");
  return "没有匹配的技能，请检查名称、当前资料或技能设置。";
}
module.exports = { skillRank, slashToken, commandQuery, resolveSkill, matchSkills, missingSkillHint };
