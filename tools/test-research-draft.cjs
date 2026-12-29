"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { runResearchDraft, planResearch } = require("../src/ai/research-draft.js");
const { canStartResearchDraft, researchDraftPlan } = require("../src/ai/note-edits.js");
const { researchDraftSources } = require("../src/ai/context-builder.js");
const { advanceResearch, addResearchInput, executeResearch } = require("../src/ai/research-workflow.js");
const { createChatSessions } = require("../src/ai/sessions.js");
const { saveResearchResult, restoreResearchResult } = require("../src/ai/research-checkpoint.js");
const { mkdtempSync, rmSync, readFileSync } = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { researchDraftQuestion } = require("../src/ai/research-draft-input.js");
const { writeAiNoteEdit } = require("../src/views/ai-edit-view.js");
const { parseFrontmatter } = require("../src/core/frontmatter.js");

const file = { path: "ideas/memory.md" };
const idea = "---\nkind: idea\nstage: 待探索\n---\n\n## 研究目标\n\n保留我原来的研究动机。\n\n## 下一步\n\n## 来自阅读随记\n\n不能发送的私密记录。\n";
const topic = "---\nkind: topic\n---\n\n## 研究问题\n\n## 论文与发现\n\n## 参考论文\n\n- [[papers/existing.md]]\n";
const context = type => ({ type, title: "记忆压缩" });
const works = count => Array.from({ length: count }, (_, index) => {
  const path = `papers/work-${index}.md`;
  const title = `Work ${index}`;
  return { path, title, passages: [{ path, title, section: "方法", kind: "paper",
    body: "作者使用固定容量，处理历史序列时采用选择式记忆。实验只报告了公开短序列。"}] };
});
const completion = (plan, ids, extra = "") => ({ status: "preview", edits: plan.targets.map(target => ({
  target: target.id, content: `先核对固定容量的选择式记忆。${ids.map(id => `[${id}]`).join("")}${extra}`, sources: ids,
})) });
const payload = prompt => JSON.parse(prompt.split("\n").at(-1));
const confirmedPlan = { focus: "比较固定容量下的记忆压缩", steps: ["比较机制", "核对适用条件"] };
const readyScope = JSON.stringify({ status: "ready", ...confirmedPlan });
const run = (plan, count, ask, extra = {}) => runResearchDraft({
  plan, candidates: works(count), question: "研究固定容量下的记忆压缩", progress: () => {},
  confirmedPlan, ask, ...extra,
});

test("a concrete research question is required before matching or calling AI", async () => {
  const plan = researchDraftPlan(context("topic"), file, topic);
  const service = { snapshot: () => assert.fail("must not scan the library") };
  for (const question of ["", "   ", "…", "test", "ＴＥＳＴ-2", "测试 01", "研究主题", "2026", "RAG", "量化", "RAG RAG RAG"]) {
    assert.equal(researchDraftQuestion(question), "");
    assert.deepEqual(await researchDraftSources(service, parseFrontmatter, question), { options: [], candidates: [] });
    await assert.rejects(run(plan, 5, () => assert.fail("must not contact provider"), { question }), /研究的对象/);
  }
  for (const question of ["记忆压缩", "RAG 评测", "Memory compression", "A/B test design", "固定预算下如何比较长序列压缩？"])
    assert.equal(researchDraftQuestion(question), question);
});

test("initial planning uses light public metadata and can decline a broad input", async () => {
  const output = await planResearch({
    kind: "topic", question: "研究一下人工智能的未来", decisions: [],
    match: { count: 5, options: [], candidates: works(5) },
    ask: prompt => {
      const data = payload(prompt);
      assert.equal(data.phase, "scope");
      assert.equal(data.preview.papers.length, 5);
      assert.doesNotMatch(prompt, /papers\/work|选择式记忆/);
      return JSON.stringify({ status: "revise", reason: "范围过宽。", suggestion: "加入具体应用或待比较的方法。" });
    },
  });
  assert.deepEqual(output, { phase: "revise", message: "范围过宽。\n加入具体应用或待比较的方法。" });
});

test("insufficient local position stops before any call and offers a bounded comparison", async () => {
  const plan = researchDraftPlan(context("topic"), file, topic);
  const runResult = await run(plan, 2, () => assert.fail("must not contact provider"));
  assert.equal(runResult.status, "insufficient");
  assert.equal(runResult.canLimit, true);
  const zero = await run(plan, 0, () => assert.fail("must not contact provider"));
  assert.equal(zero.canLimit, false);
});

test("an explicit pair can be read in limited mode, and verification must produce its own approved sections", async () => {
  const plan = researchDraftPlan(context("topic"), file, topic);
  const stages = [];
  const result = await run(plan, 2, async prompt => {
    stages.push(JSON.parse(prompt.split("\n").at(-1)).phase);
    return JSON.stringify(completion(plan, [1, 2]));
  }, { limited: true });
  assert.deepEqual(stages, ["draft", "verify"]);
  assert.equal(result.status, "preview");
  assert.match(result.edit.next, /## 主要结论[\s\S]*## 论文与发现[\s\S]*## 开放问题[\s\S]*## 参考论文/);
  assert.match(result.edit.next, /\[\[papers\/work-0\.md#方法\|Work 0 · 方法\]\]/);
  assert.match(result.edit.next, /\[\[papers\/existing.md\]\]/);
  assert.equal(canStartResearchDraft("topic", result.edit.next), false);
});

test("progressive planning can ask twice and reading begins only after plan confirmation", async () => {
  const plan = researchDraftPlan(context("idea"), file, idea);
  const state = { mode: "proposal", phase: "collect", decisions: [] };
  addResearchInput(state, "比较固定容量下的记忆压缩");
  const discover = async () => ({ scope: "a", candidates: works(10), count: 10,
    options: [{ path: "a", label: "记忆", matches: 8 }, { path: "b", label: "压缩", matches: 2 }] });
  const progress = () => {};
  for (const [i, question] of ["能重训吗？", "优先优化哪个指标？"].entries()) {
    Object.assign(state, await advanceResearch(state, "idea", { discover, progress, ask: async prompt => {
      const data = payload(prompt);
      assert.equal(data.decisions.length, i);
      assert.equal(data.preview.directions.length, 2);
      assert.ok(!data.evidence);
      return JSON.stringify({ status: "ask", question, options: [{ label: "有明确约束", recommended: true }] });
    } }));
    assert.equal(state.phase, "choice");
    addResearchInput(state, i ? "优先检索质量" : "只改变推理阶段");
  }
  Object.assign(state, await advanceResearch(state, "idea", { discover, progress, ask: async () => readyScope }));
  assert.equal(state.phase, "confirm");
  assert.equal(state.selected.length, 10);
  let calls = 0;
  const result = await executeResearch(state, { discover, editPlan: async () => plan, progress, ask: async prompt => {
    calls++;
    assert.ok(!prompt.includes("不能发送的私密记录"));
    const data = payload(prompt);
    assert.equal(data.answers.length, 2);
    if (calls === 1) {
      assert.equal(data.evidence.length, 8);
      return JSON.stringify({ status: "read_more", works: [9, 2000] });
    }
    assert.equal(data.evidence.length, 9);
    return JSON.stringify(completion(plan, [1, 2, 9]));
  } });
  assert.equal(calls, 3);
  assert.equal(result.phase, "result");
  assert.match(result.edit.next, /保留我原来的研究动机。/);
  assert.match(result.edit.next, /## 研究方案[\s\S]*## 验证计划[\s\S]*## 下一步[\s\S]*## 参考论文[\s\S]*## 来自阅读随记/);
  assert.match(result.edit.next, /不能发送的私密记录。/);
});

test("research checkpoints survive restart alongside ordinary turns and reject stale previews", async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), "pinakes-workflow-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const vault = { adapter: { getFullPath: relative => path.join(root, relative) } };
  const target = { ...context("idea"), path: file.path };
  const first = createChatSessions(vault);
  const study = first.get(target);
  study.turns.push({ context: target, question: "普通问题", reply: "普通回答", sources: [], done: true });
  study.research = { mode: "proposal", question: "如何控制预算？", decisions: [] };
  study.research.phase = "running";
  study.research.plan = confirmedPlan;
  study.research.selected = ["papers/work-0.md"];
  study.research.decisions = [{ question: "预算？", answer: "固定容量" }];
  assert.equal(first.get(target), study);
  const plan = researchDraftPlan(target, file, idea);
  const output = await run(plan, 3, async () => JSON.stringify(completion(plan, [1, 2, 3])));
  study.research.result = saveResearchResult(output.edit, []);
  first.changed(study);
  first.close();
  const stored = readFileSync(vault.adapter.getFullPath(`.obsidian/plugins/pinakes-explorer/ai-chats/${study.id}.json`), "utf8");
  assert.doesNotMatch(stored, /不能发送的私密记录/);
  const second = createChatSessions(vault);
  assert.equal(second.researchTasks().length, 1);
  const restored = second.get(target);
  assert.equal(restored.turns[0].reply, "普通回答");
  assert.equal(restored.research.phase, "paused");
  assert.equal(restored.research.resume, "run");
  assert.deepEqual(restored.research.decisions, study.research.decisions);
  assert.deepEqual(restored.research.selected, study.research.selected);
  assert.equal(restoreResearchResult(restored.research.result, file, idea).next, output.edit.next);
  assert.throws(() => restoreResearchResult(restored.research.result, file, idea + "手动修改"), /更改/);
  second.close();
});

test("unknown evidence, unsupported reported metrics and blocked model reviews cannot become previews", async () => {
  const plan = researchDraftPlan(context("idea"), file, idea);
  for (const output of [
    completion(plan, [1, 2, 99]),
    completion(plan, [1, 2, 3], "固定容量下延迟降低 45% [1]。"),
    { status: "insufficient", gaps: ["缺少可比较的推理预算。"] },
  ]) {
    let calls = 0;
    const result = await run(plan, 3, async () => JSON.stringify(++calls === 1 ? completion(plan, [1, 2, 3]) : output));
    assert.equal(result.status, "insufficient");
    assert.equal(result.edit, undefined);
  }
});

test("the shared edit writer applies and undoes the verified draft and rejects stale content", async () => {
  const plan = researchDraftPlan(context("idea"), file, idea);
  const review = await run(plan, 3, async () => JSON.stringify(completion(plan, [1, 2, 3])));
  const files = new Map();
  let content = idea;
  const vault = { getAbstractFileByPath: () => file, read: async () => content,
    process: async (_file, change) => { content = change(content); }, adapter: {
      exists: async () => true, mkdir: async () => {},
      write: async (path, value) => files.set(path, value), read: async path => files.get(path),
    } };
  const plugin = { app: { vault, workspace: { getLeavesOfType: () => [] } }, refreshBrowseViews: async () => {} };
  assert.equal(content, idea);
  await writeAiNoteEdit(plugin, review.edit);
  assert.equal(content, review.edit.next);
  await writeAiNoteEdit(plugin, review.edit, true);
  assert.equal(content, idea);
  const stale = await run(plan, 3, async () => JSON.stringify(completion(plan, [1, 2, 3])));
  content += "用户新写的内容";
  await assert.rejects(() => writeAiNoteEdit(plugin, stale.edit), /已修改/);
  assert.match(content, /用户新写的内容$/);
});

test("authored notes hide the starter and a sidebar study only adds to the existing body", async () => {
  const original = "# 自定义主题\n\n这段正文由用户撰写。\n\n## 自定义章节\n\n原有分析。\n";
  assert.equal(canStartResearchDraft("topic", original), false);
  const plan = researchDraftPlan(context("topic"), file, original, { appendExisting: true });
  const reply = await run(plan, 5, async () => JSON.stringify(completion(plan, [1, 2, 3, 4, 5])));
  assert.equal(reply.status, "preview");
  assert.ok(reply.edit.next.startsWith(original));
  assert.match(reply.edit.next, /## AI 调研 · 主要结论/);
});

test("candidate matching excludes archives, deduplicates versions and withholds private sections", async () => {
  const paper = (name, tags) => ({ path: `papers/${name}.md`, basename: name,
    content: `---\nkind: paper\ntitle: Memory compression ${tags.title}\narxiv: ${tags.arxiv}\narchived: ${!!tags.archived}\n---\n\n## 论文细节\n\n### 方法\nMemory compression selects state under fixed budget across different sequence lengths.\n\n### 阅读随记\nPrivate note must stay local.\n` });
  const records = [paper("base", { title: "A", arxiv: "2601.10001v1" }), paper("duplicate", { title: "A", arxiv: "2601.10001v2" }),
    paper("archived", { title: "B", arxiv: "2601.10002", archived: true })];
  records.push(paper("other", { title: "C", arxiv: "2601.10003" }));
  const directions = ["memory", "compression"].map(name => ({ name, path: `papers/${name}/index.md` }));
  const nodes = new Map(records.map(record => [record.path, { ...record, kind: "paper",
    parent: directions[record.basename === "other" ? 1 : 0].path }]));
  for (const dir of directions) nodes.set(dir.path, { ...dir, kind: "direction", basename: dir.name, title: dir.name });
  const service = { snapshot: async () => ({ records, index: { nodes } }), paperDomains: () => [], directions: () => directions };
  const result = await researchDraftSources(service, parseFrontmatter, "Memory compression");
  assert.deepEqual(result.candidates.map(item => item.path), ["papers/base.md", "papers/other.md"]);
  assert.equal(result.candidates[0].passages[0].section, "方法");
  assert.ok(!JSON.stringify(result).includes("Private note"));
});

test("a decision uncovered during reading goes back to the same conversation and requires a fresh plan", async () => {
  const state = { mode: "proposal", phase: "collect", decisions: [] };
  addResearchInput(state, "对比不同压缩方法的实际开销");
  const discover = async () => ({ candidates: works(4), count: 4, options: [] });
  const progress = () => {};
  Object.assign(state, await advanceResearch(state, "idea", { discover, progress, ask: async () => readyScope }));
  const choice = await executeResearch(state, { discover, progress, editPlan: async () => researchDraftPlan(context("idea"), file, idea),
    ask: async prompt => {
      assert.equal(payload(prompt).phase, "draft");
      return JSON.stringify({ status: "ask", question: "是否只比较延迟？", options: [{label: "仅延迟"}, {label: "同时看吞吐"}] });
    } });
  assert.equal(choice.phase, "choice");
  assert.equal(choice.plan, null);
  assert.doesNotMatch(JSON.stringify(choice), /固定容量下组织|公开短序列/);
  Object.assign(state, choice);
  addResearchInput(state, "仅延迟");
  const next = await advanceResearch(state, "idea", { discover, progress, ask: async prompt => {
    assert.equal(payload(prompt).decisions[0].answer, "仅延迟");
    return readyScope;
  } });
  assert.equal(next.phase, "confirm");
});
