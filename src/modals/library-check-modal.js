"use strict";

const { entityLabel } = require("../components/entity-labels.js");

const { openManagementDialog } = require("./management-dialog.js");

function openLibraryCheck(plugin, deps, service, graphViewType) {
  const { Notice } = deps;
  return openManagementDialog(plugin.app, deps, "检查论文库", async ({ content, el, icon, button, close, closeButton, isOpen }) => {
    const report = await service.preflightAttachment();
    let unreachable = [];
    let hasExternal = false;
    try {
      const state = await service.snapshot({ reuseRecords: true });
      for (const node of state.index.nodes.values()) {
        if (!node.locator) continue;
        hasExternal = true;
        if (node.resourceOk === false) unreachable.push(`${node.path}（${node.resourceError || "不可达"}）`);
      }
    } catch (_) { /* 资源可达性检查失败不阻塞主检查 */ }
    if (!isOpen()) return;
    const issueCount = report.missingPdf.length + report.dangling.length + report.unsupported.length
      + report.basenameCollisions + report.plan.length + report.blockers.length + unreachable.length;
    const advanced = el(content, "section", "pnx-attach-ai");
    const advSummary = el(advanced, "div", "pnx-attach-ai-summary");
    const advTitle = el(advSummary, "span", "pnx-attach-adv-title");
    el(advTitle, "span", "pnx-attach-state" + (issueCount ? " is-warn" : " is-ok"),
      issueCount ? `${issueCount} 项待关注` : "状态良好");

    const checks = el(advanced, "ul", "pnx-attach-checks");
    const check = (label, ok, value, items = [], expanded = false) => {
      const item = el(checks, "li", "pnx-attach-check" + (ok ? "" : " is-warn"));
      const box = items.length ? el(item, "details") : el(item, "div");
      const summary = el(box, items.length ? "summary" : "div", "pnx-attach-check-line");
      icon(summary, ok ? "circle-check" : "triangle-alert", "pnx-attach-check-icon");
      el(summary, "span", "pnx-attach-check-label", label);
      el(summary, "span", "pnx-attach-check-value", value);
      if (!items.length) return;
      if (expanded) box.setAttribute("open", "");
      icon(summary, "chevron-right", "pnx-attach-chevron");
      const list = el(box, "ul", "pnx-attach-issues");
      for (const text of items) el(list, "li", null, text);
    };
    const count = (n, unit) => n ? `${n} ${unit}` : "";
    check("论文", true, `${report.paperCount} 篇`);
    check("PDF 原文", !report.missingPdf.length, report.missingPdf.length ? count(report.missingPdf.length, "份未关联") : `${report.pdfCount} 份已关联`,
      report.missingPdf.map(({ path, reference }) => reference ? `${path} → ${reference}` : path));
    check("论文关系", !report.dangling.length, report.dangling.length ? count(report.dangling.length, "条无法解析") : "全部有效", report.dangling);
    check("目录结构", !report.unsupported.length && !report.basenameCollisions,
      count(report.unsupported.length, "篇不符合") + (report.basenameCollisions && report.unsupported.length ? "，" : "") + (report.basenameCollisions ? `${report.basenameCollisions} 处重名` : "") || "符合规范",
      [...report.unsupported, ...(report.basenameCollisions ? [`${report.basenameCollisions} 处笔记重名，关系目标和自动链接可能指向错误的笔记`] : [])]);
    check("索引", !report.plan.length && !report.blockers.length,
      count(report.plan.length, "个缺失") + (report.plan.length && report.blockers.length ? "，" : "") + (report.blockers.length ? `${report.blockers.length} 个无法补建` : "") || "齐全",
      [...report.plan.map(item => item.path), ...report.blockers.map(path => `${path}（已有同名或同路径的文件，已跳过）`)], true);
    if (hasExternal || unreachable.length) {
      check("外部资源", !unreachable.length,
        unreachable.length ? count(unreachable.length, "处不可达") : "全部可达",
        unreachable);
    }
    let rootSelect;
    if (report.roots.length) {
      const row = el(advanced, "div", "pnx-attach-row");
      el(row, "span", "pnx-attach-row-label", "图谱根索引");
      rootSelect = el(row, "select", "pnx-attach-select", "");
      rootSelect.setAttribute("aria-label", "图谱根索引");
      rootSelect.createEl("option", { text: "暂不选择", attr: { value: "" } });
      for (const root of report.roots) rootSelect.createEl("option", { text: entityLabel(root), attr: { value: root.path, title: root.path } });
      rootSelect.value = report.selectedRoot;
    }
    let attaching = false;
    const enter = async (indexes = null) => {
      if (attaching) return;
      attaching = true;
      let result;
      try { result = await service.confirmAttachment({ rootNote: rootSelect?.value || "", indexes }); }
      finally { attaching = false; }
      if (!isOpen()) return;
      close();
      if (result.created.length) new Notice(`已新建 ${result.created.length} 个索引，原有笔记未改动。`);
      await plugin.activateLibrary("papers");
      for (const leaf of plugin.app.workspace.getLeavesOfType(graphViewType)) await leaf.view.reindexAndRender?.();
    };
    const advActions = el(advanced, "div", "pnx-attach-section-actions");
    if (report.plan.length) button(advActions, `补建 ${report.plan.length} 个索引并打开`, () => enter(report.plan), { primary: true });
    button(advActions, "打开论文库", () => enter());

    closeButton();
  });
}

module.exports = { openLibraryCheck };
