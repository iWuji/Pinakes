"use strict";

const { planResearch, runResearchDraft } = require("./research-draft.js");
const { researchDraftQuestion, RESEARCH_QUESTION_REQUIRED } = require("./research-draft-input.js");
const { saveResearchResult } = require("./research-checkpoint.js");

const RESEARCH_MODES = { research: "深度调研", proposal: "研究方案", review: "审查想法" };
const progressSteps = ["初步检索", "制定研究计划", "核读论文", "比较证据与条件", "复核初稿"];

function queryFor(state) {
  return [state.question, ...state.decisions.map(item => item.answer)].filter(Boolean).join("\n");
}

function addResearchInput(state, text) {
  if (!state.question || state.phase === "collect") {
    const question = researchDraftQuestion(text);
    if (!question) throw new Error(RESEARCH_QUESTION_REQUIRED);
    Object.assign(state, { question, decisions: [], selected: null, plan: null, choice: null, limited: false });
    return;
  }
  const question = state.phase === "choice" ? state.choice?.question :
    state.phase === "direction" ? "研究关注点" : state.phase === "revise" ? "明确研究问题" : "调整研究计划";
  state.decisions.push({ question, answer: text });
  state.choice = null;
}

async function advanceResearch(state, kind, { discover, ask, progress }) {
  const match = await discover(queryFor(state));
  state.selected = match.candidates.map(paper => paper.path);
  state.plan = null;
  state.limited = false;
  state.stepsDone = 1;
  if (!match.candidates.length) return { phase: "blocked", message: "没有匹配的本地论文。请补充研究对象或更具体的术语。" };
  progress("正在根据本地题录制定研究计划…");
  return planResearch({
    kind, question: state.question, decisions: state.decisions, ask, review: state.mode === "review",
    match,
  });
}

async function executeResearch(state, { discover, editPlan, ask, progress }) {
  if (!state.plan || !state.selected?.length) throw new Error("请先确认研究计划。");
  const match = await discover(queryFor(state));
  const selected = new Set(state.selected);
  const candidates = match.candidates.filter(paper => selected.has(paper.path));
  if (candidates.length !== state.selected.length) {
    return { phase: "blocked", message: "匹配的论文已变化，请补充要求并重新确认计划。" };
  }
  const plan = await editPlan();
  const result = await runResearchDraft({
    plan, question: state.question, candidates, answers: state.decisions, limited: state.limited,
    confirmedPlan: state.plan, ask, progress: message => {
      state.stepsDone = message.includes("复核") ? 4 : message.includes("补读") ? 3 : 2;
      progress(message);
    },
    previousDraft: state.result?.changes.filter(change => change.key).map(change => ({
      target: change.id, content: change.previewContent || change.content,
    })),
  });
  if (result.status === "ask") {
    // New constraints can change which sources are relevant. Re-plan and
    // re-confirm before reading more; no excerpt is stored in this checkpoint.
    return { phase: "choice", choice: result.choice, plan: null, stepsDone: 1 };
  }
  if (result.status !== "preview") {
    return { phase: "blocked", message: result.gaps.join("\n"), canLimit: result.canLimit };
  }
  const sources = [...result.evidence.values()].map(({ body, ...source }) => source);
  return {
    phase: "result", stepsDone: progressSteps.length,
    result: saveResearchResult(result.edit, sources), read: result.read,
    cited: new Set(result.edit.changes.flatMap(change => change.sources).map(id => result.evidence.get(id)?.path).filter(Boolean)).size,
    edit: result.edit, evidence: result.evidence, sources,
  };
}

module.exports = { RESEARCH_MODES, progressSteps, addResearchInput, advanceResearch, executeResearch };
