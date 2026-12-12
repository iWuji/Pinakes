"use strict";

const { directionCatalog, directionPicker } = require("../components/directions.js");
const { SELF_CONTAINED_AI_GUIDE } = require("../library-bundle.js");
const { openManagementDialog } = require("./management-dialog.js");

function openAiGuide(plugin, deps, service) {
  return openManagementDialog(plugin.app, deps, "AI 协作", async ({ content, el, button, setStatus, closeButton, isOpen }) => {
    const vaultPath = plugin.app.vault.adapter.getBasePath?.();
    el(content, "p", "pnx-attach-path", vaultPath || "无法获取本地知识库路径");
    const state = await service.snapshot();
    if (!isOpen()) return;
    const row = el(content, "label", "pnx-field");
    el(row, "span", "pnx-field-label", "论文标题、链接或 PDF 路径");
    const paper = el(row, "input", "pnx-form-input");
    paper.setAttribute("placeholder", "https://arxiv.org/abs/…");
    const catalog = directionCatalog(service, state);
    const direction = directionPicker(content, catalog, { emptyLabel: "研究方向（可选）", recents: plugin.settings.recentDirections });
    const guide = el(content, "details", "pnx-form-details");
    el(guide, "summary", "", "查看协作规范");
    el(guide, "pre", "pnx-ai-guide", SELF_CONTAINED_AI_GUIDE);
    const actions = el(content, "div", "pnx-form-actions");
    closeButton(actions);
    const copy = button(actions, "复制 AI 指令", async () => {
      const source = paper.value.trim();
      if (!source) { paper.focus(); throw new Error("请填写论文标题、链接或 PDF 路径。"); }
      const dir = catalog.byPath.get(direction.value);
      const context = [
        `ingest ${source}`,
        "",
        `目标知识库 ${JSON.stringify(vaultPath)}`,
        ...(dir ? [`录入研究方向 ${dir.fullLabel}（方向索引 ${dir.path}）`] : []),
        "遵循目标库的 AGENTS.md 和适用的知识库约定。若目标库缺少约定，遵循下方协作规范。",
        "查重并阅读原文，保留已有阅读随记、评分与状态，维护方向索引和有证据的论文关系。",
        "",
        SELF_CONTAINED_AI_GUIDE,
      ];
      await deps.copyText(context.join("\n"));
      setStatus("已复制 AI 指令。", "is-ok");
    }, { primary: true });
    copy.disabled = !vaultPath;
  });
}

module.exports = { openAiGuide };
