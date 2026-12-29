"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { wantsNoteEdit, declinesNoteEdit } = require("../src/ai/note-edits.js");
const { declinesResearch } = require("../src/ai/research-methods.js");
const { researchRequest } = require("../src/ai/research-skills.js");
const { fixture, click } = require("./test-host.cjs");

const context = { type: "paper", path: "papers/test/【2026】a/【2026】a.md", title: "论文 A" };

test("Discussion and opt-outs override keywords, including selection and deletion requests", () => {
  for (const question of [
    "这篇笔记还需要修改吗？", "先别改笔记，只讨论如何完善论文细节",
    "阅读随记需要修改吗？只给建议，不要动原文。", "怎么完善这篇笔记？",
    "如果要改写这段，应该怎么改？", "请给我笔记修改建议", "有必要删除文档里的依据吗？",
    "不要把结果写进笔记", "先别将推断整合到当前笔记", "这些笔记有哪些需要修改的地方？",
    "不要重写笔记", "仅讨论是否补充综述", "先不更新笔记",
    "How should I edit this note?", "Please do not update my notes.", "Should we delete this section?",
  ]) {
    assert.equal(declinesNoteEdit(question), true, question);
    assert.equal(wantsNoteEdit({ ...context, selection: "已有选区" }, question), false, question);
  }
  for (const question of ["解释之前更新过的笔记", "What is the updated note about?", "笔记中的模型为什么有效？"])
    assert.equal(wantsNoteEdit(context, question), false, question);
});

test("Explicit requests, including polite questions, keep editing available", () => {
  for (const question of [
    "帮我更新笔记", "能帮我修改一下这篇笔记吗？", "请重写论文细节，保留公式",
    "结合刚才讨论的纠错整合到当前笔记", "帮我删除文档里的依据", "只补充论文细节的实验部分",
    "分别写入整体综述和论文细节", "Can you rewrite this paragraph?", "Please update the note.",
  ]) assert.equal(wantsNoteEdit(context, question), true, question);
});

test("Cancelled research cannot start via a prefilled question", () => {
  for (const question of [
    "先不要搜论文，只想聊聊", "别查我的库", "只在聊天里讨论，不查资料", "不用再检索",
    "先不启动深度调研", "Do not start a new research task", "Stop searching",
  ]) {
    assert.equal(declinesResearch(question), true, question);
    assert.equal(researchRequest("请深度调研：" + question, "topic"), undefined, question);
  }
  assert.deepEqual(researchRequest("请深度调研：只讨论检索预算", "topic"), { mode: "research", text: "只讨论检索预算" });
  assert.deepEqual(researchRequest("请制定研究方案：固定时延", "idea"), { mode: "proposal", text: "固定时延" });
});

test("Advice and cancelled shortcuts stay read-only in an elevated session", async () => {
  const f = fixture();
  await f.plugin.onload();
  f.plugin.aiConnectionVersion = async () => 1;
  f.plugin.aiFullAccessDirectory = () => "/test/Pinakes";
  const calls = [];
  f.plugin.createAiClient = ({ fullAccess } = {}) => ({
    listModels: async () => ({ models: [] }), close() {},
    ask: async (prompt, _, options) => {
      calls.push(prompt);
      assert.equal(fullAccess, false);
      assert.throws(() => options.onTool("load_skill", { skill: "update" }), /不适用/);
      assert.throws(() => options.onTool("propose_note_edits", {}), /未授权/);
      return { text: "只给建议。" };
    },
  });
  const chat = await f.plugin.revealAiChat(context);
  const original = f.contents.get(context.path);
  try {
    chat.session.fullAccess = { version: 1 };
    for (const question of ["这篇笔记还需要修改吗？", "先别改笔记，只讨论如何完善论文细节", "$update 只给建议，不要修改笔记"]) {
      chat.input.value = question;
      chat.input.events.input();
      await click(chat, "发送");
      const turn = chat.session.turns.at(-1);
      assert.equal(turn.phase, "已完成");
      assert.equal(turn.isNoteEdit, false);
      assert.doesNotMatch(calls.at(-1), /propose_note_edits/);
      assert.equal(f.contents.get(context.path), original);
    }
    assert.equal(calls.length, 3);
    assert.equal(chat.session.turns.at(-1).question, "只给建议，不要修改笔记");
    assert.equal(chat.skillCall("$research 先不要搜论文，只想聊聊").skill, undefined);
  } finally {
    chat.onClose();
    f.plugin.chatSessions.close();
  }
});

test("A request to stay in the current document excludes implicit paper search", async () => {
  const f = fixture();
  const topic = { type: "topic", title: "公开专题", path: "deep-research/test.md" };
  await f.app.vault.create(topic.path, "---\nkind: topic\ntitle: 公开专题\n---\n## 核心问题\n验证研究范围\n## 参考论文\n[[【2026】a]]");
  await f.plugin.onload();
  try {
    const normal = await f.plugin.buildAiTurn(topic, "有哪些相关论文？", []);
    assert.ok(normal.preview.some(source => source.kind === "paper") || normal.supplemental);
    const local = await f.plugin.buildAiTurn(topic, "别查我的库，只看当前笔记，问题是什么？", []);
    assert.ok(local.preview.some(source => source.kind === "topic"));
    assert.ok(local.preview.every(source => source.path === topic.path));
    assert.equal(local.supplemental, null);
    assert.equal(local.automatic, null);
  } finally {
    f.plugin.chatSessions.close();
  }
});
