"use strict";

const { restorePendingEdit } = require("../ai/edit-checkpoint.js");
const { operationLabel } = require("./ai-edit-view.js");

// Only enhance an unambiguous question. The original reply remains the source
// for copying, storage, citations and subsequent turns.
function bindInterviewChoices(body, choose) {
  const lists = body.querySelectorAll(":scope > ul");
  if (lists.length !== 1 || !/[?？]/.test(body.textContent)) return;
  const list = lists[0];
  const items = [...list.children];
  if (items.length < 2 || items.length > 4 || items.some(item =>
    !item.textContent.trim() || item.textContent.length > 160 || item.querySelector("a, button, code, ul, ol, .pnx-chat-math"))) return;
  list.classList.add("pnx-chat-interview");
  const buttons = items.map(item => {
    const button = body.ownerDocument.createElement("button");
    button.type = "button";
    button.title = "填入回答，发送前可以修改";
    button.append(...item.childNodes);
    button.addEventListener("click", () => choose(button.textContent.trim()));
    item.append(button);
    return button;
  });
  return () => {
    list.classList.remove("pnx-chat-interview");
    for (const button of buttons) button.replaceWith(...button.childNodes);
  };
}

const states = { pending: "待应用", applied: "已应用", undone: "已撤销" };

function renderEditCard(view, entry, turn, Notice) {
  const edit = turn.edit || turn.editCheckpoint;
  if (!edit) {
    if (!entry.editStatus && (turn.editUnavailable || turn.editState))
      entry.editStatus = entry.row.createDiv({ cls: "pnx-chat-research-detail",
        text: states[turn.editState] || "此预览未保留，请重新提出修改。" });
    return;
  }
  if (entry.editCard) {
    entry.editStatus.setText(states[edit.state]);
    return;
  }
  const session = view.session;
  const card = entry.editCard = entry.row.createDiv({ cls: "pnx-chat-edit-card" });
  const heading = card.createDiv({ cls: "pnx-chat-edit-header" });
  heading.createEl("strong", { text: turn.isResearchDraft ? "AI 研究初稿" : "笔记修改建议" });
  entry.editStatus = heading.createSpan({ text: states[edit.state] });
  card.createEl("p", { text: edit.title.replace(/^【\d{4}】\s*/, "") });
  const list = card.createEl("ul");
  for (const change of edit.changes) {
    const row = list.createEl("li");
    row.createSpan({ text: change.title });
    row.createSpan({ cls: "pnx-chat-edit-operation", text: operationLabel[change.operation] });
  }
  const open = card.createEl("button", { cls: "mod-cta", text: turn.isResearchDraft ? "查看初稿并应用" : "查看修改" });
  open.addEventListener("click", async () => {
    if (open.disabled || view.session !== session) return;
    if (entry.retryEdit) {
      if (!view.sessions.canCompose(session) || session.busy) return;
      if (view.input.value.trim()) return view.focusComposer();
      return view.insertDraft(turn.question);
    }
    if (turn.isResearchDraft && session.researchTurn === turn)
      return view.openResearchResult(session).catch(error => new Notice(error.message));
    open.disabled = true;
    try {
      if (!turn.edit) {
        turn.edit = await restorePendingEdit(view.plugin.app.vault, turn.editCheckpoint);
        if (view.closed || view.session !== session || !session.turns.includes(turn)) return;
      }
      await view.plugin.showAiNoteEdit(turn, () => {
        view.sessions.changed(session);
        const current = view.rendered.get(turn);
        if (current) current.editStatus.setText(states[turn.edit.state]);
      });
    } catch (error) {
      if (!turn.edit && !turn.isResearchDraft) {
        entry.editStatus.setText("需重新核对原文");
        entry.retryEdit = true;
        open.setText("重新编辑问题");
        open.removeClass("mod-cta");
      }
      new Notice(error.message);
    } finally { open.disabled = false; }
  });
}

module.exports = { bindInterviewChoices, renderEditCard };
