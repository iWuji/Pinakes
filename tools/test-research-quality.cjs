"use strict";

// Deterministic evidence checks. tools/test-chat-live.cjs is the companion
// opt-in check of actual model answers and automatic skills on a synthetic vault.
const test = require("node:test");
const assert = require("node:assert/strict");
const { buildChatTurn } = require("../src/ai/context-builder.js");
const { previousDiscussion, historyMessages, historyContext } = require("../src/ai/history-context.js");

const papers = ["Exact Beam", "Sparse Fusion", "New Budget"].map((title, i) => ({
  title, path: "papers/test/" + i + ".md", basename: String(i), kind: "paper", year: 2026,
}));
const paths = papers.map(paper => paper.path);
const records = papers.map((paper, i) => ({ path: paper.path, content: [
  "## 整体综述", paper.title + " 比较召回率。", "## 论文细节",
  "### 实验设置", "候选预算为 " + (i + 1) * 100,
  "### 分组结果", "新目标命中率提高 " + (i + 1) + " 个百分点。旧目标降低 0.5 个百分点。",
  "## 阅读随记", "PRIVATE-CANARY",
].join("\n\n") }));
const service = {
  paperDomains: () => [], directions: () => [],
  snapshot: async () => ({ index: { nodes: new Map(papers.map(p => [p.path, p])), edges: [] }, records }),
};
const context = { type: "library", title: "论文库", paths };
const comparison = {
  done: true, epoch: 2, question: "按研究顺序列两篇论文，先看哪个？",
  reply: "1. Sparse Fusion 讨论新目标 [37]。\n2. Exact Beam 比较候选预算 [42]。",
  // Deliberately put the second paper first, and add a retrieved but uncited third.
  sources: [42, 37, 53].map((id, i) => ({ ...papers[i], section: "整体综述", id })),
};
const thanks = { done: true, epoch: 2, question: "好的，谢谢", reply: "不客气。" };
const session = { turns: [comparison, thanks], epoch: 2 };
async function ask(question, previous = previousDiscussion(session), scope = context) {
  const request = await buildChatTurn({ service, parseFrontmatter: () => ({}) }, scope, question, [], previous);
  assert.doesNotMatch(request.prompt, /PRIVATE-CANARY|\[37\]|\[42\]/);
  return request;
}
const selected = request => new Set(request.sources.map(source => source.path));

test("A brief acknowledgement preserves the numbered reading list across turns", async () => {
  for (const [question, path] of [["第二篇实验条件呢？", paths[0]], ["第一篇的结果呢？", paths[1]], ["the second paper?", paths[0]]]) {
    const request = await ask(question);
    assert.deepEqual(selected(request), new Set([path]), question);
    assert.ok(request.preview.some(record => record.section !== "整体综述"));
    assert.equal(request.automatic, null);
  }
});

test("Do not infer order from citations, experiment numbers or ambiguous lists", async () => {
  const both = new Set(paths.slice(0, 2));
  assert.deepEqual(selected(await ask("第二个实验呢？")), both);
  assert.deepEqual(selected(await ask("对比第一篇和第二篇的结果")), both);
  for (const reply of ["两个方案各有利弊 [37][42]。", "2. Exact Beam 和 Sparse Fusion [37][42]。"]) {
    assert.deepEqual(selected(await ask("第二篇呢？", { ...comparison, reply })), both);
  }
});

test("Narrowing scope cannot silently replace an inaccessible second paper with the first", async () => {
  const restricted = { ...context, filtered: true, paths: [paths[1]] };
  const request = await ask("第二篇实验结果呢？", comparison, restricted);
  assert.equal(request.sources.length, 0);
  assert.equal(request.supplemental, null);
  const local = await ask("别查我的库，第二篇呢？");
  assert.equal(local.sources.length, 0);
  assert.equal(local.supplemental, null);
});

test("Corrections retain the original argument, relevant evidence and the new denominator", async () => {
  const prior = { ...comparison, question: "新目标占10%，能提升吗？", reply: "按10%估计下降 [37]。" };
  const request = await ask("改成40%，其余不变。重算全量结果。", prior);
  assert.equal(request.sources[0].path, paths[1]);
  assert.match(request.prompt, /40%/);
  const sections = new Set(request.sources.filter(s => s.path === paths[1]).map(s => s.section));
  assert.ok(sections.has("实验设置") && sections.has("分组结果"));
  assert.doesNotMatch(request.promptWithoutDiscussion(), /按10%估计下降/);
});

test("No history crosses connection boundaries or includes incomplete answers", () => {
  const turns = [comparison, thanks, { ...comparison, done: false, question: "中断的追问" },
    ...["上次生成未完成", "已停止生成", "连接失败"].map(phase => ({ ...comparison, phase, question: "中断的追问" }))];
  assert.equal(previousDiscussion({ epoch: 3, turns }), undefined);
  assert.equal(previousDiscussion({ epoch: 2, turns }), comparison);
  assert.equal(historyMessages(turns, 2).length, 2);
  assert.doesNotMatch(historyContext(turns, 2, true), /中断的追问|\[37\]|\[42\]/);
  assert.equal(historyContext(turns, 3, true), "");
});
