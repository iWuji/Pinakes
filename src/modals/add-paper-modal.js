"use strict";

const { normalizeDoi, normalizeArxiv } = require("../paper-identity.js");

const { directionPicker } = require("../components/directions.js");
const { createPdfBatchForm } = require("./pdf-batch-form.js");
const { filenameMetadata, authorNames, readPdfImportMetadata } = require("../paper-import-metadata.js");

function slugFromTitle(title) {
  const normalized = title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  const words = normalized.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (words) return words.slice(0, 80).replace(/-+$/, "");
  const hash = require("crypto").createHash("sha256").update(title.normalize("NFC")).digest("hex");
  return "paper-" + hash.slice(0, 10);
}

function createAddPaperModal({ Modal, Notice, setIcon, styleModal, paperClassificationFields, guessFromPdf, extractPaperInfo, fetchArxivMeta, fetchDoiMeta }) {
  return class AddPaperModal extends Modal {
    constructor(app, catalog, onSubmit, opts) {
      super(app);
      styleModal(this);
      this.catalog = catalog;
      this.onSubmit = onSubmit;
      this.opts = opts;
      this.request = 0;
    }

    onOpen() {
      this.setTitle("添加论文");
      const root = this.contentEl;
      root.addClass("pnx-add-paper");
      const fresh = !this.catalog.directions.some(dir => dir.name !== "_unfiled");
      const location = root.createDiv({ cls: "pnx-field" });
      const category = root.createDiv({ cls: "pnx-add-row pnx-classification-fields" });
      const lockedLocation = root.createDiv({ cls: "pnx-batch-destination" });
      lockedLocation.hide();
      const readCategory = paperClassificationFields(category, this.catalog.domains, this.opts.domainPath);
      const preferred = this.opts.directionPath;
      const initial = this.catalog.byPath.has(preferred) ? preferred : fresh ? ":new" : "";
      if (!fresh || initial !== ":new") location.createSpan({ cls: "pnx-field-label", text: "研究方向" });
      const picker = directionPicker(location, this.catalog, {
        value: initial, recents: this.opts.recents, allowNew: true,
        onChange: value => { category.toggle(value === ":new"); refreshBatch(); },
      });
      location.toggle(!fresh || initial !== ":new");
      category.toggle(initial === ":new");

      const drop = root.createDiv({ cls: "pnx-pdf-drop" });
      root.insertBefore(drop, location);
      const line = drop.createDiv({ cls: "pnx-pdf-drop-main" });
      setIcon(line.createSpan({ cls: "pnx-pdf-drop-icon" }), "file-text");
      const text = line.createDiv({ cls: "pnx-pdf-drop-text" });
      const name = text.createDiv({ cls: "pnx-pdf-drop-title" });
      const fileInfo = text.createDiv({ cls: "pnx-form-hint" });
      const fileInput = drop.createEl("input", { type: "file", cls: "pnx-pdf-native-input", attr: { accept: ".pdf,application/pdf", multiple: "", tabindex: "-1", "aria-label": "选择论文 PDF" } });
      const chooseFile = drop.createEl("button", { text: "选择 PDF", attr: { type: "button" } });
      chooseFile.addEventListener("click", () => fileInput.click());
      const removeFile = drop.createEl("button", { attr: { type: "button", "aria-label": "移除 PDF" } });
      setIcon(removeFile, "x");

      const form = root.createDiv({ cls: "pnx-add-form" });
      const fields = {};
      const edited = new Set();
      const field = (parent, key, label, placeholder, tag = "input") => {
        const box = parent.createEl("label", { cls: "pnx-field" });
        box.createSpan({ cls: "pnx-field-label", text: label });
        const input = box.createEl(tag, { cls: "pnx-form-input", attr: { "aria-label": label } });
        input.placeholder = placeholder;
        fields[key] = input;
        input.addEventListener("input", () => edited.add(key));
        return input;
      };
      const referenceRow = root.createDiv({ cls: "pnx-add-link" });
      root.insertBefore(referenceRow, location);
      const reference = field(referenceRow, "reference", "论文链接或标识", "DOI 或 arXiv，可选");
      const lookup = referenceRow.createEl("button", { text: "读取信息", attr: { type: "button" } });
      const referenceStatus = root.createDiv({ cls: "pnx-form-hint", attr: { role: "status" } });
      root.insertBefore(referenceStatus, location);
      const manual = root.createEl("button", { text: "手动填写", cls: "pnx-add-manual", attr: { type: "button" } });
      root.insertBefore(manual, location);
      let showFields = false;
      const showMetadata = () => {
        showFields = true;
        manual.hide();
        form.show();
      };
      manual.addEventListener("click", () => {
        showMetadata();
        fields.title.focus();
      });
      form.hide();
      let lookedUp;
      lookup.addEventListener("click", async () => {
        const entered = reference.value.trim();
        const doi = normalizeDoi(entered), arxiv = normalizeArxiv(entered);
        if (!doi && !arxiv) { referenceStatus.setText("请输入 DOI 或 arXiv 链接。"); reference.focus(); return; }
        const currentSelection = this.request;
        lookup.disabled = true;
        referenceStatus.setText("正在读取论文信息…");
        try {
          const metadata = arxiv ? await fetchArxivMeta(arxiv) : await fetchDoiMeta?.(doi);
          if (this.closed || this.submitting || currentSelection !== this.request || reference.value.trim() !== entered) return;
          showMetadata();
          if (!metadata) { referenceStatus.setText("暂未查到论文信息，可以手动填写。"); return; }
          lookedUp = { entered, ...metadata, authors: authorNames(metadata.authors).join(", ") };
          for (const key of ["title", "year", "authors"])
            if (lookedUp[key] && !edited.has(key)) fields[key].value = lookedUp[key];
          if (metadata.abstract) this.info = { ...this.info, abstract: metadata.abstract };
          referenceStatus.setText("已读取，可核对后添加。");
        } finally { if (!this.closed && !this.submitting) lookup.disabled = false; }
      });
      reference.addEventListener("input", () => { lookedUp = null; referenceStatus.setText(""); });
      reference.addEventListener("paste", event => {
        const pasted = event.clipboardData?.getData("text/plain")?.trim();
        if (!pasted || (!normalizeDoi(pasted) && !normalizeArxiv(pasted))) return;
        event.preventDefault();
        reference.value = pasted;
        lookedUp = null;
        if (!lookup.disabled) lookup.click();
      });
      field(form, "title", "论文标题", "输入论文原题");
      const year = field(form, "year", "年份", "例如 " + new Date().getFullYear());
      year.setAttribute("inputmode", "numeric");
      year.setAttribute("maxlength", "4");
      const details = form.createEl("details", { cls: "pnx-form-details" });
      details.createEl("summary", { text: "更多信息" });
      field(details, "authors", "作者", "用逗号分隔");
      field(details, "tags", "标签", "如 observation, dataset");
      field(details, "summary", "一句话简介", "概括论文的问题与方法", "textarea");
      field(details, "slug", "文件名", "随标题生成");
      const batchList = root.createDiv({ cls: "pnx-batch-list" });
      batchList.hide();
      let batching = false, destination;

      const setFile = async file => {
        if (this.submitting) return;
        const request = ++this.request;
        this.file = file;
        this.info = null;
        this.invalidPdf = false;
        save.disabled = Boolean(file);
        drop.toggleClass("has-file", !!file);
        chooseFile.setText(file ? "更换 PDF" : "选择 PDF");
        removeFile.toggle(!!file);
        name.setText(file ? file.name : "拖入 PDF 或选择文件");
        removeFile.setAttribute("aria-label", "移除 PDF");
        fileInfo.setText(file ? "正在读取论文信息…" : "可一次选择多份 PDF");
        for (const key of ["title", "year", "authors"]) if (!edited.has(key)) fields[key].value = "";
        if (!edited.has("reference")) fields.reference.value = "";
        if (!file) return;
        showMetadata();
        const size = Number.isFinite(file.size) ? (file.size >= 1048576 ? (file.size / 1048576).toFixed(1) + " MB" : Math.ceil(file.size / 1024) + " KB") : "PDF";
        const current = () => request === this.request && !this.closed && !this.submitting;
        const referenceMetadata = lookedUp?.entered === fields.reference.value.trim() ? lookedUp : null;
        const fill = (key, value) => { if (current() && value && !edited.has(key)) fields[key].value = value; };
        const fallback = filenameMetadata(file, guessFromPdf);
        fill("title", fallback.title);
        fill("year", fallback.year);
        try {
          const info = await readPdfImportMetadata(file, extractPaperInfo);
          if (!current()) return;
          this.info = info;
          fill("title", info.title);
          fill("authors", authorNames(info.authors).join(", "));
          fill("year", info.year);
          if (referenceMetadata) {
            for (const key of ["title", "year", "authors"]) fill(key, referenceMetadata[key]);
            if (referenceMetadata.abstract) this.info = { ...info, abstract: referenceMetadata.abstract };
          }
          if (info.arxiv && !edited.has("reference")) fields.reference.value = info.arxiv;
          save.disabled = false;
          if (info.arxiv && !edited.has("reference")) {
            const arxiv = await fetchArxivMeta(info.arxiv);
            if (!current()) return;
            if (arxiv && !edited.has("reference")) {
              fill("title", arxiv.title); fill("authors", authorNames(arxiv.authors).join(", ")); fill("year", arxiv.year);
              this.info = { ...info, ...arxiv };
            }
          }
          fileInfo.setText(info.unreadable ? size + " · 请核对论文信息" : fields.year.value ? size : size + " · 请填写年份");
        } catch (error) {
          if (current()) {
            this.invalidPdf = true;
            fileInfo.setText("无法读取 PDF，请更换或移除文件。");
          }
        }
      };

      const status = root.createDiv({ cls: "pnx-form-error", attr: { role: "status", "aria-live": "polite" } });
      const duplicateList = root.createDiv({ cls: "pnx-add-duplicates" });
      duplicateList.hide();
      const actions = root.createDiv({ cls: "pnx-form-actions" });
      actions.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
      const pause = actions.createEl("button", { text: "暂停", attr: { type: "button" } });
      pause.hide();
      const save = actions.createEl("button", { text: "添加论文", cls: "mod-cta" });
      const getTarget = () => {
        if (destination) return { dirName: destination.name };
        if (picker.value === ":new") {
          const category = readCategory();
          return category.direction && (category.domainPath || category.domain) ? { newDirection: category } : null;
        }
        const selected = this.catalog.byPath.get(picker.value);
        return selected ? { dirName: selected.name } : null;
      };
      const setBusy = busy => {
        this.submitting = busy;
        picker.element.inert = busy;
        if (busy) picker.element.open = false;
        for (const control of root.querySelectorAll("input, textarea, select, button")) control.disabled = busy;
      };
      const batch = createPdfBatchForm({
        list: batchList, pause, status, update: () => refreshBatch(), setBusy, getTarget,
        importPaper: this.opts.batchImport, imported: async value => {
          if (value) {
            destination = value;
            lockedLocation.setText(value.label);
            lockedLocation.show();
            location.hide();
            category.hide();
          }
          await this.opts.batchImported(value);
        },
        openPaper: this.opts.openPaper, setIcon, guessFromPdf, extractPaperInfo, slugFromTitle, catalog: this.catalog,
      });
      function refreshBatch() {
        if (!batching) return;
        save.setText(batch.count() ? `添加 ${batch.count()} 篇论文` : "添加论文");
        save.disabled = !batch.canSave();
      }
      const acceptFiles = files => {
        if (this.submitting) return;
        ++this.request;
        batching = files.length > 1;
        root.toggleClass("is-batch", batching);
        referenceRow.toggle(!batching);
        referenceStatus.toggle(!batching);
        manual.toggle(!batching && !showFields);
        form.toggle(!batching && showFields);
        batchList.toggle(batching);
        status.removeClass("is-neutral");
        status.setText("");
        if (!batching) {
          batch.reset();
          save.disabled = false;
          save.setText("添加论文");
          return setFile(files[0] || null);
        }
        drop.addClass("has-file");
        this.file = null;
        this.info = null;
        name.setText(`已选 ${files.length} 份 PDF`);
        fileInfo.setText("逐篇核对标题和年份");
        chooseFile.setText("更换 PDF");
        removeFile.setAttribute("aria-label", "移除全部 PDF");
        removeFile.show();
        return batch.select(files);
      };
      removeFile.addEventListener("click", () => { fileInput.value = ""; return acceptFiles([]); });
      fileInput.addEventListener("change", () => {
        const files = Array.from(fileInput.files || []);
        fileInput.value = "";
        if (files.length) return acceptFiles(files);
      });
      drop.addEventListener("dragover", event => { event.preventDefault(); if (!this.submitting) drop.addClass("is-drag"); });
      drop.addEventListener("dragleave", () => drop.removeClass("is-drag"));
      drop.addEventListener("drop", event => {
        event.preventDefault(); drop.removeClass("is-drag");
        return acceptFiles(Array.from(event.dataTransfer?.files || []));
      });
      category.addEventListener("input", refreshBatch);
      category.addEventListener("change", refreshBatch);
      let confirmedDuplicates = [];
      const submit = async () => {
        if (this.submitting || this.invalidPdf || save.disabled) return;
        const value = key => fields[key].value.trim();
        const values = key => value(key).split(/[,，;；]/).map(s => s.trim()).filter(Boolean);
        const title = value("title"), year = value("year");
        const reference = value("reference");
        const doi = normalizeDoi(reference), arxiv = normalizeArxiv(reference);
        if (reference && !doi && !arxiv) { details.open = true; status.setText("请输入有效的 DOI 或 arXiv 链接。"); fields.reference.focus(); return; }
        const manualSlug = value("slug").toLowerCase().replace(/\s+/g, "-");
        const target = getTarget();
        if (!title) { showMetadata(); status.setText("请填写论文标题。"); fields.title.focus(); return; }
        if (!/^\d{4}$/.test(year)) { status.setText("请填写四位年份。"); fields.year.focus(); return; }
        if (manualSlug && !/^[a-z0-9][a-z0-9-]{0,79}$/.test(manualSlug)) {
          details.open = true; status.setText("文件名可使用英文字母、数字和短横线，最多 80 个字符。"); fields.slug.focus(); return;
        }
        if (!target) { status.setText(picker.value === ":new" ? "请填写大类别和研究方向。" : "请选择研究方向。"); return; }
        setBusy(true);
        ++this.request;
        save.setText("正在保存…");
        status.setText("");
        duplicateList.hide();
        try {
          const result = await this.onSubmit({ file: this.file, ...target, confirmedDuplicates, title, year, doi, arxiv,
            slug: manualSlug || slugFromTitle(title), autoSlug: !manualSlug, tags: values("tags"), authors: values("authors"),
            summary: value("summary"), abstract: this.info?.abstract || "" });
          const { direction } = result || {};
          if (!result?.notePath) throw new Error("暂未确认保存成功，请重试。");
          this.submitting = false;
          this.close();
          if (this.opts.firstPaper) this.opts.openPaper(result.notePath);
          else {
            const doc = root.ownerDocument;
            const message = "已添加到「" + direction.label + "」";
            if (!doc?.createDocumentFragment) new Notice(message);
            else {
              const notice = doc.createDocumentFragment();
              notice.append(doc.createTextNode(message + "  "));
              const open = doc.createElement("a");
              open.href = "#";
              open.textContent = "打开论文 →";
              open.addEventListener("click", event => { event.preventDefault(); this.opts.openPaper(result.notePath); });
              notice.append(open);
              new Notice(notice, 6500);
            }
          }
        } catch (error) {
          setBusy(false);
          save.setText(error.duplicates?.length ? "添加论文" : "重试导入");
          status.setText(error.message);
          if (error.duplicates?.length) {
            duplicateList.empty();
            duplicateList.show();
            for (const match of error.duplicates) {
              const result = duplicateList.createDiv({ cls: "pnx-add-duplicate" });
              const open = result.createEl("button", { text: match.title, attr: { title: match.path } });
              open.addEventListener("click", () => this.opts.openPaper(match.path));
              result.createEl("small", { text: match.reasons.join(" · ") });
              if (this.file && !match.hasPdf) {
                result.createEl("button", { text: "补充 PDF" })
                  .addEventListener("click", () => this.opts.attachPdf(match.path, this.file));
              }
            }
            duplicateList.createEl("button", { text: "仍然添加" })
              .addEventListener("click", () => {
                confirmedDuplicates = [...confirmedDuplicates, ...error.duplicates.map(match => match.path)];
                return submit();
              });
          }
        }
      };
      save.addEventListener("click", () => batching ? batch.submit() : submit());
      const resetDuplicates = () => {
        confirmedDuplicates = [];
        duplicateList.empty();
        duplicateList.hide();
      };
      for (const event of ["input", "change", "drop"]) root.addEventListener(event, resetDuplicates);
      this.resetBatch = batch.reset;
      return acceptFiles(this.opts.files || []);
    }

    close() { if (!this.submitting) super.close(); }
    onClose() { this.closed = true; ++this.request; this.resetBatch?.(); this.contentEl.empty(); }
  };
}

module.exports = { createAddPaperModal, slugFromTitle };
