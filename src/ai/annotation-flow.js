"use strict";

const { ask } = require("./pdf-study.js");
const { propose } = require("./annotate.js");
const { annotationCandidates } = require("./annotation-candidates.js");

async function generateAnnotations(plugin, request, question, options) {
  const { fullPdf, verifyPdf } = request;
  const { signal, progress, checkProvider } = options;
  const store = plugin.annotationStore;
  if (!store) throw Error("当前库无法保存 PDF 批注。");
  signal.throwIfAborted();
  verifyPdf();
  const input = await plugin.annotationText(fullPdf, signal, progress);
  verifyPdf();
  signal.throwIfAborted();
  await checkProvider();
  progress("选择核心方法与实验证据…");
  const entries = await propose(
    { ...input, question },
    store.list(fullPdf.path),
    (prompt) => ask(plugin, prompt, options),
  );
  signal.throwIfAborted();
  verifyPdf();
  await checkProvider();
  return { entries, verifyPdf, path: fullPdf.path };
}

async function annotationText(plugin, api, file, signal, progress) {
  const pdfjs = await api.loadPdfJs();
  const data = new Uint8Array(await plugin.app.vault.readBinary(file));
  signal.throwIfAborted();
  const task = pdfjs.getDocument({
    data,
    isEvalSupported: false,
    enableXfa: false,
  });
  const stop = () => task.destroy();
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await annotationCandidates(
      await task.promise,
      signal,
      progress,
      document.createElement("canvas").getContext("2d"),
    );
  } finally {
    signal.removeEventListener("abort", stop);
    if (!signal.aborted) await task.destroy();
  }
}

function renderAnnotationPreview(plugin, entry, batch, Notice) {
  if (entry.annotationPanel) return;
  const box = (entry.annotationPanel = entry.row.createDiv({
    cls: "pnx-chat-edit-card",
  }));
  const selected = new Set(batch.entries);
  const choices = box.createDiv({ cls: "pnx-anno-choices" });
  for (const item of batch.entries) {
    const label = choices.createEl("label");
    const check = label.createEl("input", { type: "checkbox" });
    check.checked = true;
    const text = label.createSpan();
    text.createEl("strong", {
      text: "第 " + item.page + " 页 · " + item.comment,
    });
    text.createEl("small", { text: item.quote });
    check.onchange = () => {
      if (check.checked) selected.add(item);
      else selected.delete(item);
      apply.disabled = !selected.size;
    };
  }
  const state = box.createEl("p", {
    text: "仅保存勾选项，原始 PDF 保持不变。",
  });
  const apply = box.createEl("button", { text: "添加批注", cls: "mod-cta" });
  const discard = box.createEl("button", { text: "放弃" });
  discard.addEventListener("click", () => {
    batch.done = true;
    batch.entries = [];
    batch.saved = null;
    box.remove();
  });
  function sync() {
    if (!batch.saved) return;
    choices.remove();
    apply.setText("撤销本批");
    discard.setText("完成");
    state.setText(
      "已添加 " + batch.saved.length + " 条批注。撤销时保留已编辑的内容。",
    );
  }
  sync();
  apply.addEventListener("click", () => {
    try {
      batch.verifyPdf();
      if (batch.saved) {
        const removed = plugin.annotationStore.undoBatch(
          batch.path,
          batch.saved,
        );
        batch.done = true;
        batch.entries = [];
        batch.saved = null;
        box.empty();
        box.createEl("small", {
          text: "已撤销 " + removed + " 条，已修改的批注保留。",
        });
      } else {
        batch.saved = plugin.annotationStore.addBatch(batch.path, [
          ...selected,
        ]);
        sync();
      }
      plugin.refreshAnnotations(batch.path);
    } catch (error) {
      new Notice(error.message);
    }
  });
}

module.exports = {
  generateAnnotations,
  annotationText,
  renderAnnotationPreview,
};
