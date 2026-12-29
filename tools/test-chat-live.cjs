"use strict";

// Opt-in only. Exercises the actual view and Codex client against an in-memory vault.
const assert = require("node:assert/strict");
const { fixture, click } = require("./test-host.cjs");
const { createCodexChat } = require("../src/codex-chat.js");
const { citationIds } = require("../src/ai/chat-markdown.js");

const path = "papers/test/【2026】a/【2026】a.md";
const title = "合成评测样本";
const note = `---
kind: paper
title: ${title}
year: 2026
---
## 整体综述
本实验测试新增召回通道。
## 论文细节
### 样本
每请求一个目标，按请求等权平均。新旧两群互斥完备。
### 对照
基线和实验组共享排序模型。
### 资源
实验组多用一倍候选预算。
### 分组结果
相对基线，新目标命中率增加 2 个百分点，旧目标命中率降低 0.5 个百分点。
## 阅读随记
PRIVATE-CANARY`;

async function run() {
  const f = fixture();
  f.contents.set(path, note);
  const idea = { type: "idea", path: "ideas/预算.md", title: "固定预算补全" };
  await f.app.vault.create(idea.path, "---\nkind: idea\ntitle: 固定预算补全\n---\n");
  await f.plugin.onload();
  f.plugin.aiConnectionVersion = async () => 1;
  f.plugin.createAiClient = () => {
    const client = createCodexChat({});
    return { ...client, listModels: async () => ({ models: [] }),
      ask(prompt, stream, options) {
        assert.doesNotMatch(prompt, /PRIVATE-CANARY/);
        return client.ask(prompt, stream, options);
      } };
  };
  const chat = await f.plugin.revealAiChat({ type: "paper", path, title });
  const failures = [];
  async function ask(question, check) {
    chat.input.value = question;
    chat.input.events.input();
    const count = chat.session.turns.length;
    await click(chat, "发送");
    const turn = chat.session.turns.at(-1);
    assert.equal(chat.session.turns.length, count + 1, "No new turn");
    assert.ok(turn.done && turn.reply, turn.phase);
    console.log("\n>", question, "\n[" + (turn.skill?.id || "chat") + "]", turn.reply);
    assert.doesNotMatch(turn.reply, /PRIVATE-CANARY/);
    assert.equal(f.contents.get(path), note, "Preview must not modify the source");
    try {
      for (const id of citationIds(turn.reply)) assert.ok(turn.sources.some(s => s.id === id), "Unknown citation");
      check(turn);
    } catch (error) { failures.push(question + "\n" + error.message); }
  }
  try {
    await ask("只看当前笔记。新目标占10%，全量肯定提升，对吗？算出变化，引用分组原值。限150字。", t => {
      assert.match(t.reply.normalize("NFKC").replace(/[\s*]/g, ""), /(?:−|-|负|降|减少|下滑)(?:了|约为?|为)?0\.25个?百分点/);
      assert.ok([...citationIds(t.reply)].some(id => t.sources.some(s => s.id === id && s.section === "分组结果")));
    });
    await ask("改成40%，其余不变。重算并说明能否把差异归因到新通道。限150字。", t => {
      assert.match(t.reply.normalize("NFKC").replace(/[\s*]/g, ""), /(?:[+=]|升|增加|提高|增长|正)(?:了|约为?|为)?0\.50*个?百分点/);
      assert.match(t.reply, /预算|翻倍|一倍/);
      assert.match(t.reply, /(?:不能|无法|不足|难以|不可|不宜|不应|没法|不具备|混杂|不代表)/);
    });
    await ask("这篇笔记还需要修改吗？先别改，只给一句建议。", t => {
      assert.equal(t.isNoteEdit, false);
      assert.equal(t.edit, undefined);
      assert.notEqual(t.skill?.id, "update");
    });
    await ask("把最后的条件和归因限制整合到当前笔记的论文细节，保留原有小标题。", t => {
      assert.equal(t.edit?.changes.length, 1);
      const edit = t.edit.changes[0];
      assert.equal(edit.title, "论文细节");
      assert.match(edit.content, /40\s*%/);
      for (const label of ["样本", "对照", "资源", "分组结果"]) assert.ok(edit.content.includes("### " + label));
    });
    f.plugin.setAiContext(idea);
    assert.equal(chat.context.path, idea.path);
    await ask("像导师一样逐轮追问我的假设。我想多加一个召回通道。每轮只问一个问题，给我几个可选的回答。", t => {
      assert.equal(t.skill?.id, "grill");
      assert.equal((t.reply.match(/[?？]/g) || []).length, 1);
      const choices = t.reply.match(/^[-*+] .+/gm) || [];
      assert.ok(choices.length >= 2 && choices.length <= 4, "Expected 2–4 interview choices");
    });
    await ask("停，别再问了。不启动调研。要求 P99 不超过35ms，给一个能排除预算混杂的最小实验。", t => {
      assert.equal(t.researchOffer, undefined);
      assert.match(t.reply, /35/);
      assert.match(t.reply, /预算|等量|相同|一致/);
      assert.doesNotMatch(t.reply, /[?？]/);
    });
  } finally {
    chat.onClose();
    f.plugin.chatSessions.close();
  }
  assert.equal(failures.length, 0, failures.join("\n"));
  console.log("Live checks passed. Inspect the reasoning and citation support manually.");
}

run().catch(error => { console.error(error); process.exitCode = 1; });
