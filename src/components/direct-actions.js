"use strict";

function bindInlineInput(input, commit, cancel, { commitOnBlur = true } = {}) {
  input.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" || event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      return event.key === "Enter" ? commit() : cancel();
    }
  });
  if (commitOnBlur) input.addEventListener("blur", commit);
}

function bindPdfDrop(element, accept, { onError = () => {}, enabled = () => true } = {}) {
  const mark = value => element.toggleClass("is-pdf-drop-target", value);
  const fileDrag = event => [...(event.dataTransfer?.types || [])].includes("Files");
  element.addEventListener("dragover", event => {
    if (!enabled() || !fileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
    mark(true);
  });
  element.addEventListener("dragleave", event => {
    if (!element.contains(event.relatedTarget)) mark(false);
  });
  element.addEventListener("drop", event => {
    mark(false);
    if (!enabled() || !fileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    const pdfs = [...(event.dataTransfer.files || [])].filter(file => /\.pdf$/i.test(file.name) || file.type === "application/pdf");
    if (pdfs.length) return Promise.resolve(accept(pdfs)).catch(onError);
    onError(new Error("请拖入 PDF 文件。"));
  });
}

module.exports = { bindInlineInput, bindPdfDrop };
