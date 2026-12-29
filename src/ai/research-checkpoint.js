"use strict";

const { createHash } = require("crypto");
const { materializeNoteChanges } = require("./note-edits.js");

const digest = text => createHash("sha256").update(text).digest("hex");

function saveResearchResult(edit, sources) {
  return {
    path: edit.path,
    originalHash: digest(edit.original),
    nextHash: digest(edit.next),
    state: edit.state,
    backup: edit.backup,
    changes: edit.changes.map(({ before, ...change }) => change),
    sources,
  };
}

function restoreResearchResult(checkpoint, file, original) {
  if (checkpoint.path !== file.path || digest(original) !== checkpoint.originalHash)
    throw new Error("目标笔记已移动或更改，请重新确认研究计划。");
  const changes = checkpoint.changes.map(change => ({
    ...change, before: original.slice(change.start, change.end),
  }));
  const edit = materializeNoteChanges({ file, path: file.path, original, eol: original.includes("\r\n") ? "\r\n" : "\n" }, changes);
  if (digest(edit.next) !== checkpoint.nextHash) throw new Error("初稿记录与笔记不一致，请重新生成。");
  return { ...edit, state: checkpoint.state, backup: checkpoint.backup };
}

module.exports = { saveResearchResult, restoreResearchResult, digest };
