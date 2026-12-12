"use strict";

const { formatBytes } = require("../library-bundle.js");
const { openManagementDialog } = require("./management-dialog.js");

function openBundleModal(plugin, deps, service, importMode, invalidateSearch) {
  return openManagementDialog(plugin.app, deps, "导入与导出", async dialog => {
    const { content, el, button, closeButton, setStatus, isOpen, isBusy } = dialog;
    content.addClass("pnx-transfer");
    const tabs = el(content, "div", "pnx-bundle-tabs");
    const exportTab = el(tabs, "button", "", "导出");
    const importTab = el(tabs, "button", "", "导入");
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
      pane.empty();
      setStatus("");
      const activeDialog = { ...dialog, isOpen: () => isOpen() && request === version,
        setStatus: (...args) => { if (request === version) setStatus(...args); },
      };
      if (next === "export") showExport(pane, plugin, service, activeDialog, deps.copyText);
      else showImport(pane, plugin, service, activeDialog, invalidateSearch);
    };
    exportTab.addEventListener("click", () => setView("export"));
    importTab.addEventListener("click", () => setView("import"));
    closeButton();
    setView(importMode ? "import" : "export");
  });
}

function showExport(pane, plugin, service, { el, button, setStatus, isBusy, isOpen }, copyText) {
  const preferences = plugin.settings.bundleExport || {};
  el(pane, "h3", "pnx-attach-vault-name", plugin.app.vault.getName?.() || "当前研究库");
  const counts = el(pane, "div", "pnx-bundle-hint");
  const check = (label, checked) => {
    const row = el(pane, "label", "pnx-bundle-check");
    const input = el(row, "input");
    input.setAttribute("type", "checkbox");
    input.checked = checked;
    el(row, "span", null, label);
    return input;
  };
  const attachments = check("包含 PDF 与附件", preferences.attachments !== false);
  const aiGuide = check("附带 AI 协作指南", preferences.aiGuide !== false);
  const estimate = el(pane, "p", "pnx-bundle-hint");
  const manifest = el(pane, "details", "pnx-attach-changes");
  const title = el(manifest, "summary", "pnx-attach-ai-summary", "查看文件范围");
  el(manifest, "p", "pnx-bundle-hint", "清单可能包含同一知识库中的普通 Markdown 笔记。");
  const list = el(manifest, "ul", "pnx-attach-issues");
  const actions = el(pane, "div", "pnx-bundle-actions");
  let preview, version = 0;
  const options = () => ({ mode: attachments.checked ? "full" : "notes", includeAiGuide: !!aiGuide.checked });
  const refresh = async () => {
    const request = ++version;
    const config = options();
    preview = null;
    result.hide();
    counts.setText("");
    list.empty();
    title.setText("查看文件范围");
    setStatus("");
    exportButton.disabled = true;
    estimate.setText("正在统计文件范围…");
    try {
      const next = await service.previewBundleExport(config);
      if (!isOpen() || request !== version) return;
      preview = next;
      title.setText(`查看文件范围（${next.files.length + 1}）`);
      const paperCount = next.paths.filter(path => /\/【\d{4}】[^/]+\/【\d{4}】[^/]+\.md$/.test(path)).length;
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
  const exportButton = button(actions, "导出知识库", async () => {
    if (!preview) return;
    result.hide();
    attachments.disabled = aiGuide.disabled = true;
    try {
      setStatus("正在打包知识库…");
      const output = await service.exportBundle({ ...options(), expectedPaths: preview.paths,
        onProgress: ({ done, total }) => setStatus(`正在打包（${done} / ${total}）…`),
      });
      plugin.settings.bundleExport = { attachments: attachments.checked, aiGuide: aiGuide.checked };
      await plugin.saveData(plugin.settings).catch(console.warn);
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
    } finally { attachments.disabled = aiGuide.disabled = false; }
  }, { primary: true });
  for (const input of [attachments, aiGuide]) input.addEventListener("change", () => { if (!isBusy()) return refresh(); });
  refresh();
}

function showImport(pane, plugin, service, { el, button, setStatus, isOpen, isBusy }, invalidateSearch) {
  const drop = el(pane, "div", "pnx-bundle-drop");
  el(drop, "p", null, "拖入 .pinakes.zip 压缩包");
  const fileInput = el(drop, "input", "pnx-bundle-file");
  fileInput.setAttribute("type", "file");
  fileInput.setAttribute("accept", ".zip,application/zip");
  fileInput.setAttribute("aria-label", "选择要导入的 Pinakes 知识库包");
  const details = el(pane, "div", "pnx-bundle-preview");
  details.hide();
  let selection;
  const show = async file => {
    if (!file || isBusy()) return;
    selection = file;
    details.hide();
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
    el(details, "h3", "pnx-bundle-preview-meta", file.name || preview.sourceVault || "Pinakes 知识库");
    for (const [label, count] of [["新增文件", preview.added.length], ["内容相同", preview.identical.length], ["与本地不同", preview.conflicts.length]]) {
      const line = el(details, "div", "pnx-import-count");
      el(line, "span", null, label); el(line, "b", null, String(count));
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
    const itemCount = () => preview.added.length + (policy === "backup-and-replace" ? preview.conflicts.length : 0);
    const label = () => preview.pending ? "继续导入" : `导入 ${itemCount()} 项`;
    if (preview.pending) el(details, "p", "pnx-bundle-hint", "将继续上次导入，并保留期间手动修改的文件。");
    else if (preview.conflicts.length) {
      el(details, "p", "pnx-attach-row-label", "遇到不同内容时");
      const row = el(details, "label", "pnx-attach-row");
      const select = el(row, "select", "pnx-attach-select");
      select.setAttribute("aria-label", "导入冲突处理策略");
      select.createEl("option", { text: "保留本地文件", attr: { value: "keep-local" } });
      select.createEl("option", { text: "备份后覆盖", attr: { value: "backup-and-replace" } });
      select.value = policy;
      select.addEventListener("change", () => { policy = select.value; apply.setText(label()); apply.disabled = !preview.pending && itemCount() === 0; });
    }
    if (!preview.pending && !preview.added.length && !preview.conflicts.length) {
      el(details, "p", "pnx-bundle-hint", "本地已包含所有文件。");
      return;
    }
    const bar = el(details, "div", "pnx-bundle-actions");
    apply = button(bar, label(), async () => {
      fileInput.disabled = true;
      try {
        const result = await service.importBundle(file, { conflictPolicy: policy, expectedPreview: preview.planKey,
          onProgress: ({ done, total }) => setStatus(`正在导入（${done} / ${total}）…`),
        });
        invalidateSearch();
        try { await plugin.refreshBrowseViews(); } catch (_) { /* Files are already imported. */ }
        selection = null; fileInput.value = ""; details.hide();
        const missing = result.missingDirections.length ? "。缺少方向索引 " + result.missingDirections.join("、") : "";
        setStatus(`已导入 ${result.added} 项，更新 ${result.updated} 项，保留 ${result.skipped} 项` + missing, "is-ok");
      } catch (error) {
        const updated = await service.previewBundleImport(file).catch(() => null);
        if (isOpen() && updated) render(file, updated);
        throw error;
      } finally { fileInput.disabled = false; }
    }, { primary: true });
    apply.disabled = !preview.pending && itemCount() === 0;
  }
}

module.exports = { openBundleModal };
