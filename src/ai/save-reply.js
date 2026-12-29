"use strict";

const { markdownHeadings } = require("../markdown-headings.js");
const { parseFrontmatter } = require("../core/frontmatter.js");
const { appendProjectProgress, researchSections, replaceResearchSection, nextStepFormat, changeNextTasks } = require("../research-content.js");
const { citationIds } = require("./chat-markdown.js");

async function resolveAiCitation(vault, source) {
  if (!source?.path || /[#|\[\]\r\n]/.test(source.path)) return null;
  const file = vault.getAbstractFileByPath(source.path);
  if (!file) return null;
  if (source.page) return file.extension === "pdf" && Number.isInteger(source.page) && source.page > 0 ?
    { file, location: "#page=" + source.page } : null;
  if (!source.section) return { file, location: "" };
  if (/[#|\[\]\r\n]/.test(source.section)) return null;
  try {
    const sections = markdownHeadings(await vault.read(file)).filter(heading => heading.title === source.section);
    return sections.length === 1 ? { file, location: "#" + sections[0].title } : null;
  } catch (_) { return null; }
}

async function citedReply(vault, turn) {
  const ids = citationIds(turn.reply);
  const valid = new Map();
  const invalid = [];
  for (const id of ids) {
    const source = turn.sources?.find(item => item.id === id);
    const ref = await resolveAiCitation(vault, source);
    if (ref) valid.set(id, `- [${id}] [[${ref.file.path}${ref.location}]]`);
    else invalid.push(id);
  }
  let fence;
  const reply = String(turn.reply || "").split("\n").map(line => {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (marker && (!fence || (marker[1][0] === fence[0] && marker[1].length >= fence.length))) {
      fence = fence ? null : marker[1]; return line;
    }
    if (fence) return line;
    return line.split(/(`+[^`]*`+)/g).map((part, index) => index % 2 === 1 ? part : part
      .replace(/\[(\d+)\](?:\(#pnx-source-(\d+)\)|(?!\(|\[(?!\d{1,3}\])))/g, (whole, label, target) => {
        const id = Number(target || label);
        return !ids.has(id) ? whole : valid.has(id) ? `[${id}]` : "（来源不可用）";
      }).replace(/!\[\[([^\]]+)\]\]/g, "$1").replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")).join("");
  }).join("\n").trim();
  const references = [...valid.values()];
  const addition = ["> [!note] AI 对话摘录", ...reply.split("\n").map(line => "> " + line),
    ...(references.length ? [">", "> 引用来源", ...references.map(line => "> " + line)] : [])].join("\n");
  return { addition, invalid };
}

function appendAiReply(original, target, addition) {
  const front = original.match(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/)?.[0].length || 0;
  const headings = markdownHeadings(original.slice(front), front);
  const aliases = {
    "整体综述": /^(整体综述|整体概括|论文概览|overview)$/,
    "论文细节": /^(论文细节|论文详情|paper details)$/,
    "阅读随记": /^(阅读随记|个人理解|阅读笔记)$/,
    "方向综述": /^(方向综述|研究综述)$/,
  };
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const snippet = addition.trim().replace(/\r?\n/g, eol);
  const matches = headings.filter(heading => heading.level === 2 && aliases[target].test(heading.name));
  if (matches.length > 1) throw new Error("找到了多个同名小节。请在完整笔记中确认保存位置。");
  const section = matches[0];
  const end = section && headings.find(heading => heading.start > section.start && heading.level <= 2)?.start;
  if (section) {
    const offset = end ?? original.length;
    return original.slice(0, offset).trimEnd() + eol + eol + snippet + eol + (end == null ? "" : eol + original.slice(end));
  }
  const offset = headings.find(heading => heading.level === 2 && /^(?:路径|论文)$/.test(heading.name))?.start ?? original.length;
  return original.slice(0, offset).trimEnd() + eol + eol + "## " + target + eol + eol + snippet + eol +
    (offset === original.length ? "" : eol + original.slice(offset));
}

// Preserve the discussion as an attributed excerpt, never as a measured result.
function recordDiscussion(text, addition, task) {
  const fm = parseFrontmatter(text);
  if (fm.archived || (fm.kind && fm.kind !== "idea")) throw new Error("请打开未归档的研究想法。");
  const { next, progress } = researchSections(text, ["next", "progress"]);
  if (progress?.ambiguous) throw new Error("有多个进展记录小节，请在原笔记中确认。");
  if (task) {
    if (next?.text && nextStepFormat(next).type !== "tasks")
      throw new Error("原有下一步包含手写内容。请留空实验栏，仅保存讨论。");
    const updated = changeNextTasks(next, { type: "add", label: task });
    text = replaceResearchSection(text, "next", next?.text || "", updated);
  }
  return appendProjectProgress(text, addition.replace(/^> ?/gm, ""));
}

function openSaveAiReply(plugin, turn, { Modal, Notice, styleModal }, service) {
  const file = plugin.app.vault.getAbstractFileByPath(turn.context.path);
  if (!file) throw new Error("无法保存，原笔记已移动或删除。");
  const modal = new Modal(plugin.app);
  styleModal(modal);
  const { type, path } = turn.context;
  const progress = type === "idea";
  const topic = type === "topic";
  modal.setTitle(progress ? "记入研究进展" : topic ? "转为研究想法" : "保存回复");
  modal.onOpen = () => {
    const root = modal.contentEl;
    const direction = turn.context.type === "direction";
    root.createEl("p", { text: turn.context.title });
    const destination = root.createEl("select", { attr: { "aria-label": "插入位置" } });
    const locations = {
      idea: ["进展记录"],
      topic: ["新建研究想法"],
      direction: ["方向综述", "新建研究想法"],
    }[type] || ["论文细节", "整体综述", "阅读随记", "新建研究想法"];
    for (const label of locations) destination.createEl("option", { text: label, attr: { value: label } });
    destination.value = locations[0];
    const title = root.createEl("input", { attr: { "aria-label": "想法标题", placeholder: "想法标题", type: "text" } });
    if (locations.length === 1) destination.hide();
    title.toggle(topic);
    const task = root.createEl("input", { attr: { "aria-label": "下一步实验", placeholder: "下一步实验（可选）", type: "text" } });
    task.toggle(topic || progress);
    const preview = root.createEl("pre", { cls: "pnx-ai-save-preview" });
    preview.hide();
    const status = root.createEl("p", { attr: { role: "status" } });
    const actions = root.createDiv({ cls: "pnx-form-actions" });
    const prepare = actions.createEl("button", { text: "预览修改", attr: { type: "button" } });
    const save = actions.createEl("button", { text: "保存", cls: "mod-cta", attr: { type: "button" } });
    save.disabled = true;
    let plan = null;
    let revision = 0;
    const invalidate = () => { revision++; plan = null; save.disabled = true; preview.hide(); status.setText(""); };
    destination.addEventListener("change", () => {
      const creating = destination.value === "新建研究想法";
      title.toggle(creating);
      task.toggle(progress || creating);
      invalidate();
    });
    title.addEventListener("input", invalidate);
    task.addEventListener("input", invalidate);
    prepare.addEventListener("click", async () => {
      invalidate();
      const version = revision;
      try {
        const target = destination.value;
        const idea = target === "新建研究想法";
        if (idea && !title.value.trim()) throw new Error("请填写想法标题。");
        const current = idea ? null : await plugin.app.vault.read(file);
        const { addition, invalid } = await citedReply(plugin.app.vault, turn);
        if (revision !== version) return;
        const step = idea || progress ? task.value.trim() : "";
        const next = idea ? null : progress ? recordDiscussion(current, addition, step) : appendAiReply(current, target, addition);
        const link = idea && (direction || topic) && !/[#|\[\]\r\n]/.test(path) ? "来自 [[" + path + "]]\n\n" : "";
        plan = { original: current, name: title.value.trim(), idea, addition, step, next, link };
        preview.setText((idea ? "新建想法 " + plan.name : "追加到「" + target + "」") +
          (step ? "\n- [ ] " + step : "") + "\n\n" + link + addition);
        preview.show();
        save.disabled = false;
        const warning = turn.audit?.flatMap(item => item.numbers) || [];
        status.setText([invalid.length && "无法验证的引用：" + invalid.map(id => `[${id}]`).join("、"),
          warning.length && "引用摘录中未匹配的数字：" + [...new Set(warning)].join("、")].filter(Boolean).join("\n"));
      } catch (error) { if (revision === version) status.setText(error.message); }
    });
    save.addEventListener("click", async () => {
      if (!plan || save.disabled) return;
      const current = plan;
      save.disabled = prepare.disabled = title.disabled = task.disabled = destination.disabled = true;
      let created;
      try {
        const { addition } = await citedReply(plugin.app.vault, turn);
        if (addition !== current.addition) throw new Error("引用资料已变更，请重新预览。");
        if (file.path !== path || plugin.app.vault.getAbstractFileByPath(path) !== file)
          throw new Error("原笔记已移动或删除。");
        if (current.idea) {
          created = await service.createResearchNote("idea", current.name, {
            paperPaths: direction || topic ? [] : [file.path], readingNotes: current.link + addition, firstTask: current.step,
          });
        } else {
          await plugin.app.vault.process(file, text => {
            if (text !== current.original) throw new Error("笔记已修改，请重新预览。");
            return current.next;
          });
        }
        save.setText("✓ 已保存");
        const reduced = root.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
        if (!reduced) {
          try { await save.animate?.([{ opacity: 0.65 }, { opacity: 1 }], { duration: 150 }).finished; } catch (_) {}
        }
        modal.close();
        new Notice(created ? "已创建研究想法。" : progress ? "已记入研究进展。" : "已保存 AI 对话摘录。");
      } catch (error) {
        invalidate();
        prepare.disabled = title.disabled = task.disabled = destination.disabled = false;
        status.setText(error.message);
        return;
      }
      if (created) {
        try { await plugin.activateLibrary("idea", { scope: created }); }
        catch (error) { new Notice("想法已保存，打开失败：" + error.message); }
      }
    });
  };
  modal.open();
  return modal;
}

module.exports = { appendAiReply, openSaveAiReply, citedReply, resolveAiCitation };
