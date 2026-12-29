"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { createChatSessions } = require("../src/ai/sessions.js");
const { noteEditPlan, buildNoteChange, buildEvidenceCleanup } = require("../src/ai/note-edits.js");
const { restorePendingEdit } = require("../src/ai/edit-checkpoint.js");

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pinakes-edits-"));
  const file = { path: "papers/test.md" };
  const context = { type: "paper", path: file.path, title: "测试论文" };
  const original = "## 整体综述\r\n原文标记\r\n\r\n依据 [1] 内容\r\n\r\n## 论文细节\r\n旧细节\r\n## 阅读随记\r\n私人标记";
  const vault = { adapter: { getFullPath: () => directory },
    getAbstractFileByPath: name => name === file.path ? file : null,
    read: async () => original };
  let sessions = createChatSessions(vault);
  const sources = [{ id: 1, title: "来源", section: "实验", body: "原始证据标记" }];
  function turn(question = "完善论文细节", content = "更新后的解释", selected = context) {
    const plan = noteEditPlan(selected, question, file, original);
    const edit = buildNoteChange(plan, { edits: [{ target: 1, content, sources: [1] }] }, new Map([[1, sources[0]]]));
    return { isNoteEdit: true, edit, context: selected, question, reply: "建议已生成", sources, done: true, phase: "已完成" };
  }
  const restart = () => {
    sessions.close();
    sessions = createChatSessions(vault);
    return sessions.get(context);
  };
  t.after(() => {
    sessions.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return { sessions, directory, context, file, vault, original, turn, restart };
}

test("pending proposals round trip twice, keeping only suggestions and source locators on disk", async t => {
  const f = fixture(t);
  const chat = f.sessions.get(f.context);
  const turn = f.turn();
  chat.turns.push(turn);
  f.sessions.changed(chat);
  f.sessions.flush();
  const record = fs.readFileSync(path.join(f.directory, chat.id + ".json"), "utf8");
  assert.doesNotMatch(record, /原文标记|旧细节|私人标记|原始证据标记/);
  assert.match(record, /更新后的解释/);
  f.restart();
  const [restored] = f.restart().turns;
  assert.equal(restored.edit, undefined);
  const edit = restored.edit = await restorePendingEdit(f.vault, restored.editCheckpoint);
  assert.equal(edit.title, f.context.title);
  assert.equal(edit.next, turn.edit.next);
  assert.equal(edit.changes[0].before, turn.edit.changes[0].before);
  assert.equal(edit.file, f.file);
  assert.deepEqual(edit.changes[0].sources, [1]);
  edit.state = "applied";
  const [applied] = f.restart().turns;
  assert.equal(applied.editState, "applied");
  assert.equal(applied.editCheckpoint, undefined);
  assert.doesNotMatch(fs.readFileSync(path.join(f.directory, chat.id + ".json"), "utf8"), /更新后的解释/);
});

test("changes to the source or proposed text prevent recovery", async t => {
  const f = fixture(t);
  const chat = f.sessions.get(f.context);
  chat.turns.push(f.turn("补充论文细节"));
  f.sessions.changed(chat);
  const saved = f.restart().turns[0].editCheckpoint;
  assert.equal((await restorePendingEdit(f.vault, saved)).changes[0].operation, "append");
  f.vault.read = async () => f.original + "变化";
  await assert.rejects(restorePendingEdit(f.vault, saved), /重新生成/);
  f.vault.read = async () => f.original;
  saved.changes[0].content = "替换";
  await assert.rejects(restorePendingEdit(f.vault, saved), /重新生成/);
  f.file.path = "moved.md";
  await assert.rejects(restorePendingEdit(f.vault, saved), /找不到原笔记/);
});

test("private sections, cleanup, selections and temporary chats have no saved draft", t => {
  const f = fixture(t);
  const temporary = f.sessions.start(f.context, { temporary: true });
  temporary.turns.push(f.turn("完善论文细节", "临时标记"));
  f.sessions.changed(temporary);
  const chat = f.sessions.start(f.context);
  const cleanup = buildEvidenceCleanup(noteEditPlan(f.context, "删除笔记依据", f.file, f.original));
  assert.ok(cleanup);
  chat.turns.push(f.turn("补充阅读随记", "不应保存的个人记录"),
    { ...f.turn(), edit: cleanup },
    f.turn("改写选中段落", "选区标记", { ...f.context, selection: "旧细节" }),
    { ...f.turn(), edit: { state: "undone" } });
  f.sessions.changed(chat);
  const turns = f.restart().turns;
  assert.ok(turns.slice(0, 3).every(turn => turn.editUnavailable && !turn.editCheckpoint));
  assert.equal(turns[3].editState, "undone");
  assert.equal(fs.existsSync(path.join(f.directory, temporary.id + ".json")), false);
  assert.doesNotMatch(fs.readFileSync(path.join(f.directory, chat.id + ".json"), "utf8"), /不应保存的个人记录|原文标记|旧细节|私人标记|选区标记/);
});

test("the per-chat byte limit keeps recent proposals and all earlier messages", t => {
  const f = fixture(t);
  const chat = f.sessions.get(f.context);
  for (let index = 0; index < 6; index++) chat.turns.push(f.turn("完善论文细节", "测".repeat(21000)));
  f.sessions.changed(chat);
  const restored = f.restart();
  assert.equal(restored.turns.length, 6);
  assert.equal(restored.turns[0].editUnavailable, true);
  assert.equal(restored.turns.at(-1).editCheckpoint.state, "pending");
  const size = restored.turns.reduce((n, turn) => n + (turn.editCheckpoint ? Buffer.byteLength(JSON.stringify(turn.editCheckpoint)) : 0), 0);
  assert.ok(size <= 256 * 1024);
});

test("renaming a different target invalidates a pending suggestion even for an unopened chat", t => {
  const f = fixture(t);
  const chat = f.sessions.get(f.context);
  const turn = f.turn();
  turn.edit.path = "deep-research/topic.md";
  chat.turns.push(turn);
  f.sessions.changed(chat);
  f.sessions.close();
  const next = createChatSessions(f.vault);
  next.rename("deep-research/topic.md", "deep-research/renamed.md");
  const restored = next.get(f.context).turns[0];
  assert.equal(restored.editUnavailable, true);
  assert.equal(restored.editCheckpoint, undefined);
  next.close();
});
