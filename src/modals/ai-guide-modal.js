"use strict";

const { directionCatalog, directionPicker } = require("../components/directions.js");
const { buildAiGuide, TASKS, paperAiContext, paperTaskPrompt } = require("../ai-instructions.js");
const { INGEST_PROFILES } = require("../ai/skills.js");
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
    const guideText = buildAiGuide(state.schema);
    const direction = directionPicker(content, catalog, { emptyLabel: "研究方向（可选）", recents: plugin.settings.recentDirections });
    const profileRow = el(content, "label", "pnx-field");
    el(profileRow, "span", "pnx-field-label", "论文类型侧重");
    const profileSelect = el(el(profileRow, "span", "pnx-select-wrap"), "select", "pnx-form-input");
    profileSelect.setAttribute("aria-label", "论文类型侧重");
    for (const profile of INGEST_PROFILES) {
      profileSelect.createEl("option", { text: profile.label, attr: { value: profile.id } });
    }
    profileSelect.value = INGEST_PROFILES[0].id;
    const guide = el(content, "details", "pnx-form-details");
    el(guide, "summary", "", "查看协作规范");
    el(guide, "pre", "pnx-ai-guide", guideText);
    const actions = el(content, "div", "pnx-form-actions");
    closeButton(actions);
    const copy = button(actions, "复制 AI 指令", async () => {
      const source = paper.value.trim();
      if (!source) { paper.focus(); throw new Error("请填写论文标题、链接或 PDF 路径。"); }
      const dir = catalog.byPath.get(direction.value);
      const selectedProfile = INGEST_PROFILES.find(item => item.id === profileSelect.value) || INGEST_PROFILES[0];
      const context = [
        `ingest ${source}`,
        "",
        `目标知识库 ${JSON.stringify(vaultPath)}`,
        ...(dir ? [`录入研究方向 ${dir.fullLabel}（方向索引 ${dir.path}）`] : []),
        "遵循目标库的 AGENTS.md 和适用的知识库约定。若目标库缺少约定，遵循下方协作规范。",
        "查重并阅读原文，保留已有阅读随记、评分与状态，维护方向索引和有证据的论文关系。",
        ...(selectedProfile.patch ? ["", selectedProfile.patch] : []),
        "",
        guideText,
      ];
      await deps.copyText(context.join("\n"));
      setStatus("已复制 AI 指令。", "is-ok");
    }, { primary: true });
    copy.disabled = !vaultPath;
  });
}

function openPaperAiTask(plugin, deps, service, path, { review = false } = {}) {
  return openManagementDialog(plugin.app, deps, review ? "查看 AI 改动" : "论文 AI 协作", async dialog => {
    const { content, el, icon, button, setStatus, isOpen } = dialog;
    const context = await paperAiContext(plugin, service, path, deps);
    if (!isOpen()) return;
    content.addClass("pnx-paper-ai");
    const header = el(content, "div", "pnx-paper-ai-header");
    icon(header, review ? "file-diff" : "sparkles", "pnx-transfer-emblem");
    const identity = el(header, "div", "pnx-paper-ai-identity");
    el(identity, "strong", null, context.title.replace(/^【\d{4}】\s*/, ""));
    el(identity, "span", "pnx-transfer-estimate", context.pdf ? "已关联 PDF 原文" : "原文待补");
    if (review) {
      const baseline = (plugin.settings.paperAiReview || []).find(item => item.path === path);
      if (!baseline) { el(content, "p", "pnx-bundle-hint", "从命令面板复制论文 AI 指令后，这里会显示笔记的改动。"); return; }
      const titles = { overview: "整体综述", details: "论文细节", title: "标题", authors: "作者", venue: "录用状态", summary: "一句话简介" };
      const current = context.review;
      const changes = Object.entries(titles).filter(([key]) => current[key] !== baseline.review[key]);
      const protectedFields = { notes: "阅读随记", status: "阅读状态", importance: "重要度", direction: "主方向", relations: "论文关系" };
      const legacy = baseline.review.version !== current.version;
      const affected = Object.entries(protectedFields).filter(([key]) => !legacy || !["direction", "relations"].includes(key))
        .filter(([key]) => current.personal[key] !== baseline.review.personal[key]).map(([, label]) => label);
      const { classification } = context;
      const warning = affected.length || legacy || classification.mismatch;
      const status = el(content, "div", "pnx-ai-review-status");
      icon(status, warning ? "triangle-alert" : "shield-check", "pnx-inline-icon");
      const findings = [
        affected.length && `${affected.join("、")}有变动，请核对。`,
        legacy && "此任务的旧基线未记录目录归属与关系详情，无法完整复核。",
        classification.mismatch && "主方向声明、文件所在目录与分类树归属不一致。",
      ].filter(Boolean);
      el(status, "span", null, findings.join(" ") || "阅读随记、状态、重要度、主方向和关系均已保留。");
      if (classification.mismatch) {
        const details = el(content, "details", "pnx-attach-changes");
        el(details, "summary", "pnx-attach-ai-summary", "查看分类归属");
        const rows = el(details, "dl", "pnx-ai-classification");
        for (const [label, value] of [["笔记声明", classification.declared], ["文件目录", classification.directory],
          ["目录索引", classification.physical], ["分类树父项", classification.parent]]) {
          el(rows, "dt", null, label);
          el(rows, "dd", null, value || "待补");
        }
      }
      if (!changes.length) el(content, "p", "pnx-bundle-hint", "尚无可比较的论文内容改动。");
      for (const [key, label] of changes) {
        const block = el(content, "details", "pnx-attach-changes");
        const summary = el(block, "summary", "pnx-attach-ai-summary");
        el(summary, "span", null, label);
        icon(summary, "chevron-right", "pnx-attach-chevron");
        const pair = el(block, "div", "pnx-draft-pair");
        for (const [caption, value] of [["任务开始时", baseline.review[key]], ["当前内容", current[key]]]) {
          const column = el(pair, "div");
          el(column, "strong", null, caption);
          el(column, "pre", null, value || "（空）");
        }
      }
      return;
    }
    const vaultPath = plugin.app.vault.adapter.getBasePath?.();
    const row = el(content, "label", "pnx-transfer-field");
    el(row, "span", "pnx-field-label", "AI 任务");
    const select = el(el(row, "span", "pnx-select-wrap"), "select", "pnx-form-input");
    for (const task of TASKS) select.createEl("option", { text: task.label, attr: { value: task.id } });
    select.value = TASKS[0].id;
    const descriptions = { complete: "补齐综述、论文细节和方向索引。", explain: "解释核心方法，标出公式和图表出处。",
      related: "查找相关论文并说明依据。", verify: "核对笔记中的数字、公式和结论。" };
    const hint = el(content, "p", "pnx-bundle-hint", descriptions[select.value]);
    select.addEventListener("change", () => hint.setText(descriptions[select.value]));
    const copy = button(dialog.footerActions, "复制 AI 指令", async () => {
      const task = TASKS.find(item => item.id === select.value) || TASKS[0];
      const entries = plugin.settings.paperAiReview || [];
      plugin.settings.paperAiReview = [{ path, review: context.review }, ...entries.filter(item => item.path !== path)].slice(0, 12);
      await plugin.saveData(plugin.settings);
      await deps.copyText(paperTaskPrompt(context, vaultPath, task));
      setStatus("已复制 AI 指令。", "is-ok");
    }, { primary: true });
    copy.disabled = !vaultPath;
    if (!vaultPath) setStatus("无法获取本地知识库路径。");
  });
}

module.exports = { openAiGuide, openPaperAiTask };
