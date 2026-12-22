"use strict";

const { formatBytes } = require("../library-bundle.js");
const { directionCatalog, directionPicker } = require("../components/directions.js");
const { attachSegmentedIndicator } = require("../components/segmented-control.js");
const { openManagementDialog } = require("./management-dialog.js");

function openBundleModal(plugin, deps, service, importMode, invalidateSearch) {
  return openManagementDialog(plugin.app, deps, "导入与导出", async dialog => {
    const { content, el, icon, footerActions, setStatus, isOpen, isBusy } = dialog;
    content.addClass("pnx-transfer");
    const tabs = el(content, "div", "pnx-bundle-tabs");
    tabs.setAttribute("role", "group");
    tabs.setAttribute("aria-label", "导入与导出");
    const tab = (label, glyph) => {
      const node = el(tabs, "button");
      node.setAttribute("type", "button");
      icon(node, glyph, "pnx-inline-icon");
      el(node, "span", null, label);
      return node;
    };
    const exportTab = tab("导出", "upload");
    const importTab = tab("导入", "download");
    const tabsIndicator = attachSegmentedIndicator(tabs);
    dialog.onClose?.(() => tabsIndicator.dispose());
    const pane = el(content, "section", "pnx-bundle-pane");
    let view, version = 0;
    const setView = next => {
      if (isBusy() || next === view) return;
      view = next;
      const request = ++version;
      exportTab.toggleClass("is-on", next === "export");
      importTab.toggleClass("is-on", next === "import");
      exportTab.setAttribute("aria-pressed", String(next === "export"));
      importTab.setAttribute("aria-pressed", String(next === "import"));
      tabsIndicator.sync(true);
      pane.empty();
      footerActions.empty();
      setStatus("");
      const activeDialog = { ...dialog, isOpen: () => isOpen() && request === version,
        setStatus: (...args) => { if (request === version) setStatus(...args); },
      };
      if (next === "export") showExport(pane, plugin, service, activeDialog, deps.copyText);
      else showImport(pane, plugin, service, activeDialog, invalidateSearch);
    };
    exportTab.addEventListener("click", () => setView("export"));
    importTab.addEventListener("click", () => setView("import"));
    setView(importMode ? "import" : "export");
  });
}

function showExport(pane, plugin, service, { el, icon, button, footerActions, setStatus, isBusy, isOpen }, copyText) {
  const preferences = plugin.settings.bundleExport || {};
  const choice = (label, values) => {
    const row = el(pane, "label", "pnx-transfer-field");
    el(row, "span", "pnx-field-label", label);
    const select = el(el(row, "span", "pnx-select-wrap"), "select", "pnx-attach-select");
    select.setAttribute("aria-label", label);
    for (const [value, text] of values) select.createEl("option", { text, attr: { value } });
    select.value = values[0][0];
    return { row, select };
  };
  const purpose = choice("用途", [["backup", "备份研究库"], ["share", "分享论文"]]).select;
  const directionRow = el(pane, "div", "pnx-transfer-field");
  el(directionRow, "span", "pnx-field-label", "研究方向");
  const byDirection = new Map();
  const direction = directionPicker(directionRow, { domains: [], other: [], byPath: new Map(), byDomain: new Map() }, {
    emptyLabel: "选择要分享的方向", allowUnfiled: false, onChange: updateSharePapers,
  });
  directionRow.hide();
  const paper = choice("论文", [["", "方向内全部论文"]]);
  paper.row.hide();
  const checks = el(pane, "div", "pnx-transfer-options");
  const check = (label, checked) => {
    const row = el(checks, "label", "pnx-bundle-check");
    const input = el(row, "input");
    input.setAttribute("type", "checkbox");
    input.checked = checked;
    el(row, "span", null, label);
    return { input, row };
  };
  const backupAttachments = check("包含 PDF 与附件", preferences.attachments !== false);
  const shareAttachment = check("附带所选论文的 PDF", false);
  const guide = check("附带 AI 协作指南", preferences.aiGuide !== false);
  const attachments = backupAttachments.input, sharePdf = shareAttachment.input, aiGuide = guide.input;
  shareAttachment.row.hide();
  const receipt = el(pane, "div", "pnx-transfer-receipt");
  const receiptHead = el(receipt, "div", "pnx-transfer-receipt-head");
  icon(receiptHead, "package", "pnx-transfer-emblem");
  const receiptText = el(receiptHead, "div");
  const counts = el(receiptText, "b");
  const estimate = el(receiptText, "div", "pnx-transfer-estimate");
  const manifest = el(receipt, "details", "pnx-transfer-files");
  const summary = el(manifest, "summary", "pnx-attach-ai-summary");
  const title = el(summary, "span", null, "查看文件范围");
  icon(summary, "chevron-right", "pnx-attach-chevron");
  const scopeInfo = el(receipt, "p", "pnx-bundle-hint");
  const list = el(manifest, "ul", "pnx-attach-issues");
  let preview, version = 0;
  let exporting;
  const stopExport = el(footerActions, "button", "", "取消导出");
  stopExport.setAttribute("type", "button");
  stopExport.hide();
  stopExport.addEventListener("click", () => exporting?.abort());
  const options = () => {
    const share = purpose.value === "share";
    return { mode: (share ? sharePdf.checked : attachments.checked) ? "full" : "notes",
      purpose: share ? "share" : "backup", directionPath: share ? direction.value : undefined,
      paperPath: share ? paper.select.value : undefined, includeAiGuide: !share && !!aiGuide.checked };
  };
  const refresh = async () => {
    const request = ++version;
    const config = options();
    preview = null;
    const share = config.purpose === "share";
    directionRow.toggle(share);
    paper.row.toggle(share && !!config.directionPath);
    shareAttachment.row.toggle(share);
    backupAttachments.row.toggle(!share);
    guide.row.toggle(!share);
    scopeInfo.setText(share
      ? "分享包包含所选论文的综述与细节。请核对这些章节和随包分发的 PDF。"
      : "备份可能包含阅读随记、研究想法和库内的其他 Markdown 笔记。");
    exportButton.setText(share ? "导出分享包" : "导出备份");
    result.hide();
    counts.setText(share ? "分享范围" : plugin.app.vault.getName?.() || "当前研究库");
    list.empty();
    manifest.hide();
    setStatus("");
    exportButton.disabled = true;
    estimate.setText(share && !config.directionPath ? "选择研究方向后查看分享范围。" : "正在统计文件范围…");
    if (share && !config.directionPath) return;
    try {
      const next = await service.previewBundleExport(config);
      if (!isOpen() || request !== version) return;
      preview = next;
      title.setText(`查看文件范围（${next.files.length + 1}）`);
      manifest.show();
      const paperCount = next.paperCount ?? next.paths.filter(path => /\/【\d{4}】[^/]+\/【\d{4}】[^/]+\.md$/.test(path)).length;
      const pdfCount = next.paths.filter(path => /\.pdf$/i.test(path)).length;
      counts.setText(`${paperCount} 篇论文 · ${pdfCount} 份 PDF`);
      estimate.setText(next.complete ? "打包前约 " + formatBytes(next.bytes) : "已计入 " + formatBytes(next.bytes) + "，部分文件大小未知");
      if (manifest.open) renderFiles();
      exportButton.disabled = false;
    } catch (error) {
      if (isOpen() && request === version) estimate.setText(error.message);
    }
  };
  const renderFiles = () => {
    if (!preview || list.children.length) return;
    // Single text node keeps expanded previews responsive even in very large vaults.
    el(list, "li", "pnx-bundle-file-list", [...preview.files, "pinakes-manifest.json"].join("\n"));
  };
  manifest.addEventListener("toggle", () => { if (manifest.open) renderFiles(); });
  const result = el(pane, "div", "pnx-bundle-result");
  result.hide();
  const exportButton = button(footerActions, "导出备份", async () => {
    if (!preview) return;
    result.hide();
    const controls = [attachments, aiGuide, sharePdf, purpose, direction, paper.select];
    for (const control of controls) control.disabled = true;
    const config = options();
    exporting = new AbortController();
    stopExport.show();
    try {
      setStatus("正在打包知识库…");
      const output = await service.exportBundle({ ...config, expectedPaths: preview.paths, expectedSharePlan: preview.planKey, signal: exporting.signal,
        onProgress: ({ done, total, current, bytesDone }) => setStatus(
          `正在打包 ${done} / ${total} · ${formatBytes(bytesDone)} · ${current}`),
      });
      if (config.purpose === "backup") {
        plugin.settings.bundleExport = { attachments: attachments.checked, aiGuide: aiGuide.checked };
        await plugin.saveData(plugin.settings).catch(console.warn);
      }
      if (!isOpen()) return;
      setStatus("");
      result.empty(); result.show();
      el(result, "b", null, `已导出 ${output.fileCount} 个文件 · ${formatBytes(output.size)}`);
      if (output.outputPath) {
        el(result, "div", "pnx-attach-path", output.outputPath);
        button(result, "复制路径", () => copyText(output.outputPath));
        button(result, "在文件夹中显示", () => {
          const shell = require("electron").shell;
          shell.showItemInFolder(output.outputPath);
        });
      }
    } catch (error) {
      await refresh();
      throw error;
    } finally {
      exporting = null;
      stopExport.hide();
      for (const control of controls) control.disabled = false;
    }
  }, { primary: true, enabled: () => Boolean(preview) });
  for (const input of [attachments, aiGuide, sharePdf, paper.select]) input.addEventListener("change", () => { if (!isBusy()) return refresh(); });
  function updateSharePapers() {
    if (isBusy()) return;
    paper.select.empty();
    paper.select.createEl("option", { text: "方向内全部论文", attr: { value: "" } });
    for (const item of byDirection.get(direction.value) || [])
      paper.select.createEl("option", { text: item.title, attr: { value: item.path } });
    paper.select.value = "";
    return refresh();
  }
  let loadedDirections = false;
  purpose.addEventListener("change", async () => {
    if (isBusy()) return;
    await refresh();
    if (purpose.value !== "share" || loadedDirections || !isOpen()) return;
    try {
      const state = await service.snapshot();
      const directions = await service.shareDirections(state);
      if (!isOpen() || loadedDirections) return;
      loadedDirections = true;
      for (const item of directions) byDirection.set(item.path, item.papers);
      const catalog = directionCatalog(service, state);
      for (const domain of catalog.domains) domain.directions = domain.directions.filter(item => byDirection.has(item.path));
      catalog.other = catalog.other.filter(item => byDirection.has(item.path));
      direction.setCatalog(catalog);
      if (purpose.value === "share" && !directions.length) estimate.setText("没有可分享的研究方向。");
    } catch (error) { if (isOpen() && purpose.value === "share") estimate.setText(error.message); }
  });
  refresh();
}

function showImport(pane, plugin, service, { el, icon, button, footerActions, setStatus, isOpen, isBusy }, invalidateSearch) {
  const drop = el(pane, "div", "pnx-bundle-drop");
  icon(drop, "package-open", "pnx-transfer-emblem");
  el(drop, "b", null, "导入 Pinakes 压缩包");
  const selectedName = el(drop, "span", "pnx-transfer-estimate", "拖入 .pinakes.zip 文件，先预览再导入");
  const fileInput = el(drop, "input", "pnx-pdf-native-input");
  fileInput.setAttribute("type", "file");
  fileInput.setAttribute("accept", ".zip,application/zip");
  fileInput.setAttribute("tabindex", "-1");
  fileInput.setAttribute("aria-label", "选择要导入的 Pinakes 知识库包");
  const choose = el(drop, "button", null, "选择文件");
  choose.setAttribute("type", "button");
  choose.addEventListener("click", () => fileInput.click());
  const details = el(pane, "div", "pnx-bundle-preview");
  details.hide();
  let selection;
  const show = async file => {
    if (!file || isBusy()) return;
    selection = file;
    details.hide();
    footerActions.empty();
    selectedName.setText(file.name);
    setStatus("正在比较导入包与本地文件…");
    try {
      const preview = await service.previewBundleImport(file);
      if (!isOpen() || selection !== file) return;
      setStatus("");
      render(file, preview);
    } catch (error) {
      if (isOpen() && selection === file) {
        fileInput.value = "";
        setStatus(error.message, "is-error");
      }
    }
  };
  fileInput.addEventListener("change", () => show(fileInput.files?.[0]));
  drop.addEventListener("dragover", event => { event.preventDefault(); if (!isBusy()) drop.addClass("is-drag"); });
  drop.addEventListener("dragleave", () => drop.removeClass("is-drag"));
  drop.addEventListener("drop", event => {
    event.preventDefault(); drop.removeClass("is-drag");
    return show(event.dataTransfer?.files?.[0]);
  });

  function render(file, preview) {
    details.empty(); details.show();
    footerActions.empty();
    const counts = el(details, "div", "pnx-transfer-counts");
    for (const [label, count] of [["新增文件", preview.added.length], ["内容相同", preview.identical.length], ["与本地不同", preview.conflicts.length]]) {
      const line = el(counts, "div", "pnx-import-count");
      el(line, "b", null, String(count)); el(line, "span", null, label);
    }
    const diff = el(details, "details", "pnx-attach-changes");
    el(diff, "summary", "pnx-attach-ai-summary", "查看文件明细");
    diff.addEventListener("toggle", () => {
      if (!diff.open || diff.children.length > 1) return;
      const lines = [];
      for (const [label, files] of [["新增", preview.added], ["相同", preview.identical], ["不同", preview.conflicts]]) {
        for (const item of files) lines.push(label + "  " + (item.path || item));
      }
      el(diff, "div", "pnx-bundle-file-list", lines.join("\n"));
    });
    let policy = "keep-local";
    let apply;
    let confirmDuplicates;
    if (!preview.pending && preview.duplicates?.length) {
      const review = el(details, "details", "pnx-attach-changes");
      el(review, "summary", "pnx-attach-ai-summary", `可能重复的论文（${preview.duplicates.length}）`);
      const lines = preview.duplicates.flatMap(item => [item.title,
        ...item.matches.map(match => `  ${match.title} · ${match.reasons.join("、")} · ${match.path}`)]);
      el(review, "div", "pnx-bundle-file-list", lines.join("\n"));
      const row = el(details, "label", "pnx-bundle-check");
      confirmDuplicates = row.createEl("input", { attr: { type: "checkbox", "aria-label": "仍然导入可能重复的论文" } });
      el(row, "span", null, "已核对，仍然导入");
      confirmDuplicates.addEventListener("change", () => { apply.disabled = blocked(); });
    }
    const repairs = preview.hierarchyRepairs?.length || 0;
    const itemCount = () => preview.added.length + (policy === "backup-and-replace" ? preview.conflicts.length : 0);
    const blocked = () => !preview.pending && ((!itemCount() && !repairs) || Boolean(confirmDuplicates && !confirmDuplicates.checked));
    const label = () => preview.pending ? "继续导入" : !itemCount() && repairs ? "补齐方向归属" : `导入 ${itemCount()} 项`;
    if (repairs && !preview.pending) el(details, "p", "pnx-bundle-hint", `导入时会补齐 ${repairs} 个研究方向的分类入口。`);
    if (preview.pending) el(details, "p", "pnx-bundle-hint", "将继续上次导入，并保留期间手动修改的文件。");
    else if (preview.conflicts.length && preview.purpose === "share") {
      el(details, "p", "pnx-bundle-hint", "分享包保留同路径的本地笔记，并根据新增论文刷新方向索引。");
    } else if (preview.conflicts.length) {
      el(details, "p", "pnx-attach-row-label", "遇到不同内容时");
      const row = el(details, "label", "pnx-attach-row");
      const select = el(el(row, "span", "pnx-select-wrap"), "select", "pnx-attach-select");
      select.setAttribute("aria-label", "导入冲突处理策略");
      select.createEl("option", { text: "保留本地文件", attr: { value: "keep-local" } });
      select.createEl("option", { text: "备份后覆盖", attr: { value: "backup-and-replace" } });
      select.value = policy;
      select.addEventListener("change", () => { policy = select.value; apply.setText(label()); apply.disabled = blocked(); });
    }
    if (!preview.pending && !preview.added.length && !preview.conflicts.length && !repairs) {
      el(details, "p", "pnx-bundle-hint", "本地已包含所有文件。");
      return;
    }
    let importing;
    const stopImport = el(footerActions, "button", "", "暂停导入");
    stopImport.setAttribute("type", "button");
    stopImport.hide();
    stopImport.addEventListener("click", () => importing?.abort());
    apply = button(footerActions, label(), async () => {
      fileInput.disabled = true;
      choose.disabled = true;
      importing = new AbortController();
      stopImport.show();
      try {
        const result = await service.importBundle(file, { conflictPolicy: policy, expectedPreview: preview.planKey, signal: importing.signal, allowIdentityDuplicates: !!confirmDuplicates?.checked,
          onProgress: ({ done, total, current, bytesDone }) => setStatus(
            `正在导入 ${done} / ${total} · ${formatBytes(bytesDone)} · ${current}`),
        });
        invalidateSearch();
        try { await plugin.refreshBrowseViews(); } catch (_) { /* Files are already imported. */ }
        selection = null; fileInput.value = ""; details.hide(); footerActions.empty();
        const missing = result.missingDirections.length ? "。缺少方向索引 " + result.missingDirections.join("、") : "";
        setStatus(!itemCount() && repairs ? "方向归属已补齐。" :
          `已导入 ${result.added} 项，更新 ${result.updated} 项，保留 ${result.skipped} 项` + missing, "is-ok");
      } catch (error) {
        const updated = await service.previewBundleImport(file).catch(() => null);
        if (isOpen() && updated) render(file, updated);
        throw error;
      } finally {
        importing = null;
        stopImport.hide();
        fileInput.disabled = false;
        choose.disabled = false;
      }
    }, { primary: true });
    apply.disabled = blocked();
  }
}

module.exports = { openBundleModal };
