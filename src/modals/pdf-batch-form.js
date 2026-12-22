"use strict";

const { readPdfImportMetadata, filenameMetadata, authorNames } = require("../paper-import-metadata.js");
const { directionPicker } = require("../components/directions.js");

function createPdfBatchForm({ list, pause, status, update, setBusy, getTarget, importPaper, imported, openPaper,
  setIcon, guessFromPdf, extractPaperInfo, slugFromTitle, catalog }) {
  const rows = [];
  let request = 0, reading = false, running = false, paused = false;
  pause.addEventListener("click", () => {
    paused = true;
    pause.disabled = true;
    status.setText("当前文件保存后暂停。");
  });
  const queued = () => rows.filter(row => !row.saved && !row.invalid && !row.duplicate);
  const ready = row => row.title.value.trim() && /^\d{4}$/.test(row.year.value.trim());
  const canSave = () => !running && !reading && queued().length > 0 &&
    queued().every(row => ready(row) && (row.direction?.value || getTarget()));
  function updateForm() {
    for (const row of queued()) row.year.setAttribute("aria-invalid", String(!/^\d{4}$/.test(row.year.value.trim())));
    update();
  }
  function reset() {
    request++;
    reading = false;
    rows.length = 0;
    list.empty();
  }
  function rowLink(parent, path, label) {
    const link = parent.createEl("button", { cls: "pnx-batch-link", text: label, attr: { type: "button" } });
    link.addEventListener("click", () => { if (!running) openPaper(path); });
  }
  function addRow(file) {
    const element = list.createDiv({ cls: "pnx-batch-row" });
    const head = element.createDiv({ cls: "pnx-batch-file" });
    setIcon(head.createSpan({ cls: "pnx-inline-icon", attr: { "aria-hidden": "true" } }), "file-text");
    head.createSpan({ text: file.name, attr: { title: file.name } });
    const remove = head.createEl("button", { cls: "pnx-batch-remove", attr: { type: "button", "aria-label": `从列表移除 ${file.name}` } });
    setIcon(remove, "x");
    const metadataEditor = element.createEl("details", { cls: "pnx-batch-editor" });
    const preview = metadataEditor.createEl("summary");
    const fields = metadataEditor.createDiv({ cls: "pnx-batch-fields" });
    const field = label => {
      const box = fields.createEl("label", { cls: "pnx-field" });
      box.createSpan({ cls: "pnx-field-label", text: label });
      const control = box.createEl("input", { cls: "pnx-form-input", type: "text", attr: { "aria-label": `${file.name} 的${label}` } });
      control.addEventListener("input", () => { updatePreview(); updateForm(); });
      return control;
    };
    const title = field("标题"), year = field("年份");
    const updatePreview = () => {
      const label = [title.value.trim(), year.value.trim()].filter(Boolean).join(" · ");
      preview.setText(label || "待核对论文信息");
    };
    let direction;
    if (catalog.directions.length) {
      direction = directionPicker(element, catalog, {
        label: file.name + " 的研究方向", emptyLabel: "沿用默认方向", resetLabel: "沿用默认方向", onChange: updateForm,
      });
      direction.element.addClass("pnx-batch-direction");
    }
    year.setAttribute("inputmode", "numeric");
    year.setAttribute("maxlength", "4");
    year.setAttribute("placeholder", "四位年份");
    const row = { file, element, title, year, remove, direction, metadataEditor, updatePreview, message: element.createDiv({ cls: "pnx-batch-message" }), metadata: {} };
    rows.push(row);
    remove.addEventListener("click", () => { rows.splice(rows.indexOf(row), 1); element.remove(); updateForm(); });
    return row;
  }
  async function select(files) {
    reset();
    const selection = request;
    reading = true;
    status.addClass("is-neutral");
    updateForm();
    try {
      for (const file of files) {
        if (request !== selection) return;
        status.setText(`正在读取 · ${file.name}`);
        const row = addRow(file);
        row.title.disabled = row.year.disabled = row.remove.disabled = true;
        if (row.direction) row.direction.disabled = true;
        const fallback = filenameMetadata(file, guessFromPdf);
        row.title.value = fallback.title;
        row.year.value = fallback.year;
        row.updatePreview();
        try {
          const info = await readPdfImportMetadata(file, extractPaperInfo);
          if (request !== selection) return;
          row.title.value = info.title || fallback.title;
          row.year.value = info.year || fallback.year;
          row.metadata = { arxiv: info.arxiv, authors: authorNames(info.authors), abstract: info.abstract || "" };
          if (info.unreadable) {
            row.message.setText("请手动核对标题与年份。");
            row.metadataEditor.open = true;
          }
        } catch (error) {
          if (request !== selection) return;
          row.invalid = true;
          row.message.setText(error.message);
          row.element.addClass("needs-review");
        }
        row.title.disabled = row.year.disabled = Boolean(row.invalid);
        if (row.direction) row.direction.disabled = Boolean(row.invalid);
        if (!row.invalid && !ready(row)) row.metadataEditor.open = true;
        row.updatePreview();
        row.remove.disabled = false;
      }
    } finally {
      if (request === selection) {
        reading = false;
        updateForm();
        status.setText(rows.some(row => row.invalid) ? "无法读取的文件会跳过。" : "");
      }
    }
  }
  async function submit() {
    if (!canSave()) return;
    const work = queued();
    let defaultTarget = getTarget();
    running = true;
    status.addClass("is-neutral");
    paused = false;
    pause.show();
    setBusy(true);
    pause.disabled = false;
    let added = 0, duplicates = 0, failed = 0, destination;
    try {
      for (const [i, row] of work.entries()) {
        if (paused) break;
        status.setText(`正在添加 ${i + 1} / ${work.length} · ${row.file.name}`);
        row.message.empty();
        row.message.setText("正在保存…");
        const override = catalog.byPath.get(row.direction?.value);
        const target = override ? { dirName: override.name } : defaultTarget;
        try {
          const title = row.title.value.trim();
          const result = await importPaper({ file: row.file, title, year: row.year.value.trim(),
            slug: slugFromTitle(title), autoSlug: true, ...target, ...row.metadata });
          if (!result?.notePath) throw new Error("暂未确认保存成功，请重试。");
          if (!override) {
            destination = result.direction;
            defaultTarget = { dirName: destination.name };
          }
          row.saved = true;
          row.element.removeClass("needs-review");
          row.element.addClass("is-saved");
          ++added;
          row.message.setText("已添加");
          rowLink(row.message, result.notePath, "打开论文");
        } catch (error) {
          row.duplicate = Boolean(error.duplicates?.length);
          if (row.duplicate) {
            ++duplicates;
            row.message.setText("可能重复，已跳过");
            for (const match of error.duplicates) rowLink(row.message, match.path, match.title);
          } else {
            ++failed;
            row.message.setText(error.message);
          }
          row.element.addClass("needs-review");
          if (error.operationId || (target.newDirection && !row.duplicate)) break;
        }
      }
      if (added) await imported(destination);
    } finally {
      running = false;
      pause.hide();
      setBusy(false);
      for (const row of rows) {
        const disabled = !!(row.saved || row.invalid || row.duplicate);
        row.title.disabled = row.year.disabled = disabled;
        if (row.direction) row.direction.disabled = disabled;
      }
      updateForm();
      status.toggleClass("is-neutral", !failed);
      status.setText([added && `已添加 ${added} 篇`, duplicates && `跳过 ${duplicates} 篇可能重复的论文`,
        failed && `${failed} 篇未完成，可重试`, paused && "已暂停"].filter(Boolean).join(" · "));
    }
  }
  return { select, reset, submit, canSave, count: () => queued().length };
}

module.exports = { createPdfBatchForm };
