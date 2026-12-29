"use strict";

const { digest, restoreResearchResult } = require("./research-checkpoint.js");

const MAX_BYTES = 256 * 1024;
const PRIVATE = /阅读随记|个人理解|阅读笔记|我的理解|我的批注|私人随记|读书笔记/;

// Store the proposed body only. Before/after documents, selections, evidence
// excerpts, backups and permissions are never part of the restart record.
function pending(edit) {
  if (edit.state !== "pending" || !Array.isArray(edit.changes) ||
      !edit.changes.length || edit.changes.length > 4 ||
      typeof edit.path !== "string" || !edit.path.endsWith(".md") || typeof edit.title !== "string") return;
  const changes = [];
  for (const change of edit.changes) {
    if (!change || !Number.isSafeInteger(change.id) || !["append", "replace", "create"].includes(change.operation) ||
        typeof change.title !== "string" || PRIVATE.test(change.title) || typeof change.content !== "string" ||
        !Number.isSafeInteger(change.start) || change.start < 0 || !Number.isSafeInteger(change.end) ||
        change.end < change.start || !Array.isArray(change.sources) || !change.sources.every(Number.isSafeInteger) ||
        !Array.isArray(change.audit) || !change.audit.every(item => Array.isArray(item?.numbers) && item.numbers.every(value => typeof value === "string"))) return;
    const { id, operation, title, start, end, content, sources, audit } = change;
    changes.push({ id, operation, title, start, end, content, sources, audit: audit.map(({ numbers }) => ({ numbers })) });
  }
  const pdf = edit.ingestPdf;
  if (pdf && (typeof pdf.path !== "string" || typeof pdf.version !== "string")) return;
  return { ...(pdf && { ingestPdf: { path: pdf.path, version: pdf.version } }), path: edit.path, title: edit.title, state: "pending", changes,
    originalHash: typeof edit.original === "string" ? digest(edit.original) : edit.originalHash,
    nextHash: typeof edit.next === "string" ? digest(edit.next) : edit.nextHash };
}

// On overflow prefer the latest proposals, without trimming the conversation.
function copyEditRecords(turns, records) {
  let remaining = MAX_BYTES;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (!turn.isNoteEdit || turn.isResearchDraft || turn.done === false) continue;
    const edit = turn.done && turn.edit || turn.editCheckpoint;
    const state = edit?.state || turn.editState;
    if (state === "applied" || state === "undone") {
      records[i].editState = state;
      continue;
    }
    if (!edit && !turn.editUnavailable) continue;
    const privateInput = turn.context.selection ||
      turn.attachments?.some(item => item.type === "selection" || item.type === "idea");
    const checkpoint = edit && remaining && !turn.editUnavailable && !privateInput && pending(edit);
    const size = checkpoint && Buffer.byteLength(JSON.stringify(checkpoint));
    if (size && size <= remaining) {
      records[i].editCheckpoint = checkpoint;
      remaining -= size;
    } else records[i].editUnavailable = true;
  }
  return records;
}

async function restorePendingEdit(vault, checkpoint) {
  const saved = checkpoint && pending(checkpoint);
  const file = saved && vault.getAbstractFileByPath(saved.path);
  if (!file || file.path !== saved.path) throw new Error("找不到原笔记，请重新生成修改建议。");
  const original = await vault.read(file);
  try {
    if (saved.changes.some(change => change.end > original.length)) throw new Error();
    const edit = { ...restoreResearchResult(saved, file, original), title: saved.title };
    if (saved.ingestPdf) {
      edit.ingestPdf = saved.ingestPdf;
      edit.verifyPdf = () => {
        const pdf = vault.getAbstractFileByPath(saved.ingestPdf.path);
        if (pdf?.extension !== "pdf" || [pdf.stat?.mtime, pdf.stat?.size].join("/") !== saved.ingestPdf.version)
          throw new Error("原文已变化，请重新解析。");
      };
      edit.verifyPdf();
      for (const change of edit.changes)
        change.previewContent = change.content.replace(/\[\[[^\]\r\n]+#page=(\d+)\|第 \d+ 页\]\]/g, "[$1]");
    }
    return edit;
  } catch (_) {
    throw new Error("原笔记或修改建议已变化，请重新生成修改建议。");
  }
}

module.exports = { copyEditRecords, restorePendingEdit };
