"use strict";

const { directionPicker } = require("../components/directions.js");

function slugFromTitle(title) {
  const normalized = title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  const words = normalized.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (words) return words.slice(0, 80).replace(/-+$/, "");
  const hash = require("crypto").createHash("sha256").update(title.normalize("NFC")).digest("hex");
  return "paper-" + hash.slice(0, 10);
}

function createAddPaperModal({ Modal, Notice, setIcon, styleModal, paperClassificationFields, guessFromPdf, extractPaperInfo, fetchArxivMeta }) {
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
      const readCategory = paperClassificationFields(category, this.catalog.domains, this.opts.domainPath);
      const preferred = this.opts.directionPath;
      const initial = this.catalog.byPath.has(preferred) ? preferred : fresh ? ":new" : "";
      if (!fresh || initial !== ":new") location.createSpan({ cls: "pnx-field-label", text: "研究方向" });
      const picker = directionPicker(location, this.catalog, {
        value: initial, recents: this.opts.recents, allowNew: true,
        onChange: value => category.toggle(value === ":new"),
      });
      location.toggle(!fresh || initial !== ":new");
      category.toggle(initial === ":new");

      const drop = root.createDiv({ cls: "pnx-pdf-drop" });
      const line = drop.createDiv({ cls: "pnx-pdf-drop-main" });
      setIcon(line.createSpan({ cls: "pnx-pdf-drop-icon" }), "file-text");
      const text = line.createDiv({ cls: "pnx-pdf-drop-text" });
      const name = text.createDiv({ cls: "pnx-pdf-drop-title" });
      const fileInfo = text.createDiv({ cls: "pnx-form-hint" });
      const fileInput = drop.createEl("input", { type: "file", cls: "pnx-pdf-native-input", attr: { accept: ".pdf,application/pdf", "aria-label": "选择论文 PDF" } });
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

      const setFile = async file => {
        if (this.submitting) return;
        if (file && !/\.pdf$/i.test(file.name)) { fileInfo.setText("请选择 PDF 文件。"); return; }
        const request = ++this.request;
        this.file = file;
        this.info = null;
        drop.toggleClass("has-file", !!file);
        chooseFile.toggle(!file);
        removeFile.toggle(!!file);
        name.setText(file ? file.name : "拖入 PDF 或选择文件");
        fileInfo.setText(file ? "正在读取论文信息…" : "PDF 可选");
        for (const key of ["title", "year", "authors"]) if (!edited.has(key)) fields[key].value = "";
        if (!file) return;
        const size = Number.isFinite(file.size) ? (file.size >= 1048576 ? (file.size / 1048576).toFixed(1) + " MB" : Math.ceil(file.size / 1024) + " KB") : "PDF";
        const current = () => request === this.request && !this.closed && !this.submitting;
        const fill = (key, value) => { if (current() && value && !edited.has(key)) fields[key].value = value; };
        fill("title", guessFromPdf(file.name).title);
        fill("year", file.name.match(/\b(?:19|20)\d{2}\b/)?.[0]);
        try {
          const bytes = await file.arrayBuffer();
          if (!current()) return;
          const info = this.info = extractPaperInfo(bytes);
          if (info.title?.length > 6) fill("title", info.title);
          fill("authors", info.authors);
          fill("year", info.year);
          if (info.arxivId) {
            fill("year", info.year || "20" + info.arxivId.slice(0, 2));
            const arxiv = await fetchArxivMeta(info.arxivId);
            if (!current()) return;
            if (arxiv) {
              fill("title", arxiv.title); fill("authors", arxiv.authors); fill("year", arxiv.year);
              this.info = { ...info, ...arxiv };
            }
          }
          fileInfo.setText(fields.year.value ? size : size + " · 请填写年份");
        } catch (error) {
          if (current()) fileInfo.setText(size + " · 读取信息失败，可手动填写");
        }
      };
      name.setText("拖入 PDF 或选择文件");
      fileInfo.setText("PDF 可选");
      removeFile.hide();
      removeFile.addEventListener("click", () => { fileInput.value = ""; return setFile(null); });
      fileInput.addEventListener("change", () => fileInput.files?.[0] && setFile(fileInput.files[0]));
      drop.addEventListener("dragover", event => { event.preventDefault(); if (!this.submitting) drop.addClass("is-drag"); });
      drop.addEventListener("dragleave", () => drop.removeClass("is-drag"));
      drop.addEventListener("drop", event => {
        event.preventDefault(); drop.removeClass("is-drag");
        const file = event.dataTransfer?.files?.[0];
        if (file) return setFile(file);
      });

      const status = root.createDiv({ cls: "pnx-form-error", attr: { role: "status", "aria-live": "polite" } });
      const actions = root.createDiv({ cls: "pnx-form-actions" });
      actions.createEl("button", { text: "取消" }).addEventListener("click", () => this.close());
      const save = actions.createEl("button", { text: "添加论文", cls: "mod-cta" });
      save.addEventListener("click", async () => {
        if (this.submitting) return;
        const value = key => fields[key].value.trim();
        const values = key => value(key).split(/[,，;；]/).map(s => s.trim()).filter(Boolean);
        const title = value("title"), year = value("year");
        const manualSlug = value("slug").toLowerCase().replace(/\s+/g, "-");
        const newDirection = picker.value === ":new" ? readCategory() : null;
        let direction = this.catalog.byPath.get(picker.value);
        if (!title) { status.setText("请填写论文标题。"); fields.title.focus(); return; }
        if (!/^\d{4}$/.test(year)) { status.setText("请填写四位年份。"); fields.year.focus(); return; }
        if (manualSlug && !/^[a-z0-9][a-z0-9-]{0,79}$/.test(manualSlug)) {
          details.open = true; status.setText("文件名可使用英文字母、数字和短横线，最多 80 个字符。"); fields.slug.focus(); return;
        }
        if (newDirection && ((!newDirection.domainPath && !newDirection.domain) || !newDirection.direction)) {
          status.setText("请填写大类别和研究方向。"); return;
        }
        if (!newDirection && !direction) { status.setText("请选择研究方向。"); return; }
        this.submitting = true;
        ++this.request;
        const controls = root.querySelectorAll("input, textarea, select, button");
        for (const control of controls) control.disabled = true;
        save.setText("正在保存…");
        status.setText("");
        try {
          if (newDirection) {
            const created = await this.opts.createClassification(newDirection);
            direction = { path: created.path, name: created.dirName, label: newDirection.direction };
          }
          const result = await this.onSubmit({ file: this.file, dirName: direction.name, title, year,
            slug: manualSlug || slugFromTitle(title), autoSlug: !manualSlug, tags: values("tags"), authors: values("authors"),
            summary: value("summary"), abstract: this.info?.abstract || "" }, direction);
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
          this.submitting = false;
          for (const control of controls) control.disabled = false;
          save.setText("重试导入");
          status.setText(error.message);
        }
      });
    }

    close() { if (!this.submitting) super.close(); }
    onClose() { this.closed = true; ++this.request; this.contentEl.empty(); }
  };
}

module.exports = { createAddPaperModal, slugFromTitle };
