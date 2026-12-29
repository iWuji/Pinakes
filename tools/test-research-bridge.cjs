"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { fixture, click } = require("./test-host.cjs");
const { projectProgress, researchSections, nextTasks } = require("../src/research-content.js");

async function setup(type, content) {
  const f = fixture();
  const path = type === "idea" ? "ideas/test.md" : "deep-research/test.md";
  const original = "---\nkind: " + type + "\ntitle: 实验\n" + content;
  await f.app.vault.create(path, original);
  const modal = f.plugin.saveAiReply({
    context: { type, path, title: "实验" },
    reply: "只改变温度，其余条件固定。[1]",
    sources: [{ id: 1, path: "papers/test/【2026】a/【2026】a.md" }],
  });
  await modal.opened;
  const [title, task] = modal.contentEl.querySelectorAll("input");
  return { ...f, path, original, modal, title, task };
}

test("topic reply creates an idea with a source link and optional experiment only after review", async () => {
  const f = await setup("topic", "---\n## 研究问题\n");
  let opened;
  f.plugin.activateLibrary = async (mode, filters) => { opened = [mode, filters.scope]; };
  f.title.value = "温度消融";
  f.task.value = "跑固定种子的基线";
  await click(f.modal, "预览修改");
  assert.ok(!opened);
  assert.match(f.modal.contentEl.querySelector("pre").textContent, /来自 \[\[deep-research\/test.md\]\]/);
  await click(f.modal, "保存");
  assert.equal(opened[0], "idea");
  const idea = f.contents.get(opened[1]);
  assert.match(idea, /\[\[deep-research\/test.md\]\]/);
  assert.match(idea, /\[\[papers\/test\//);
  assert.match(idea, /AI 对话摘录/);
  assert.match(idea, /- \[ \] 跑固定种子的基线/);
  assert.equal(f.contents.get(f.path), f.original);
});

test("idea discussion adds an attributed progress record and a task without changing stage or checked tasks", async () => {
  const f = await setup("idea", "stage: 待探索\n---\n## 待办\n- [x] 固定数据集\n");
  f.task.value = "测试不同温度";
  await click(f.modal, "预览修改");
  assert.equal(f.contents.get(f.path), f.original);
  await click(f.modal, "保存");
  const updated = f.contents.get(f.path);
  assert.match(updated, /stage: 待探索/);
  const tasks = nextTasks(researchSections(updated, ["next"]).next);
  assert.deepEqual(tasks.map(t => [t.label,t.checked]), [["固定数据集",true],["测试不同温度",false]]);
  const records = projectProgress(updated);
  assert.equal(records.length, 1);
  assert.match(records[0].text, /AI 对话摘录[\s\S]+只改变温度[\s\S]+\[\[papers\//);
});

test("editing a proposed step invalidates the preview and stale notes are never overwritten", async () => {
  const f = await setup("idea", "---\n## 待办\n");
  await click(f.modal, "预览修改");
  f.task.value = "补齐基线";
  f.task.events.input();
  assert.equal(f.modal.contentEl.querySelectorAll("button").find(b => b.textContent === "保存").disabled, true);
  await click(f.modal, "预览修改");
  f.contents.set(f.path, f.original + "外部修改");
  await click(f.modal, "保存");
  assert.equal(f.contents.get(f.path), f.original + "外部修改");
});

test("archived ideas cannot receive new discussion records", async () => {
  const f = await setup("idea", "archived: true\n---\n");
  await click(f.modal, "预览修改");
  assert.equal(f.modal.contentEl.querySelectorAll("button").find(b => b.textContent === "保存").disabled, true);
  assert.equal(f.contents.get(f.path), f.original);
});

test("adding progress preserves free-form next steps instead of converting them to tasks", async () => {
  const f = await setup("idea", "---\n## 下一步\n暂时保留这个观察。\n");
  f.task.value = "补实验";
  await click(f.modal, "预览修改");
  assert.equal(f.modal.contentEl.querySelectorAll("button").find(b => b.textContent === "保存").disabled, true);
  f.task.value = "";
  await click(f.modal, "预览修改");
  await click(f.modal, "保存");
  assert.ok(f.contents.get(f.path).startsWith(f.original));
  assert.equal(projectProgress(f.contents.get(f.path)).length, 1);
});
