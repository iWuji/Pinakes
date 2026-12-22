"use strict";

const { createCustomSkill, searchSkills, skillsForContext } = require("./skills.js");

function openChatSkills({ Modal, styleModal, setIcon }, handlers) {
  const modal = new Modal(handlers.app);
  styleModal(modal);
  modal.modalEl.addClass("pnx-skills-modal");
  modal.setTitle("管理技能");
  modal.onOpen = () => {
    const root = modal.contentEl;
    const browse = () => {
      modal.setTitle("管理技能");
      root.empty();
      const toolbar = root.createDiv({ cls: "pnx-skills-toolbar" });
      const search = toolbar.createEl("input", { type: "search", placeholder: "搜索技能或 / 命令", attr: { "aria-label": "搜索技能" } });
      toolbar.createEl("button", { text: "新建" }).addEventListener("click", () => edit());
      const list = root.createDiv({ cls: "pnx-skills-list" });
      const render = () => {
        list.empty();
        const skills = searchSkills(handlers.skills(), handlers.context, search.value);
        if (!skills.length) list.createEl("p", { text: "没有匹配的技能。", cls: "pnx-skills-meta" });
        const recommended = new Set(skillsForContext(skills, handlers.context));
        const groups = search.value.trim() || !recommended.size ? [["", skills]] :
          [["适合当前资料", skills.filter(skill => recommended.has(skill))], ["其他技能", skills.filter(skill => !recommended.has(skill))]];
        for (const [label, group] of groups) {
          if (label && group.length) list.createEl("h3", { text: label, cls: "pnx-skills-meta" });
          for (const skill of group) {
            const row = list.createDiv({ cls: "pnx-skills-item" });
            const disclosure = row.createEl("details");
            const heading = disclosure.createEl("summary", { attr: { title: "查看技能说明" } });
            setIcon(heading.createSpan({ attr: { "aria-hidden": "true" } }), skill.icon || "sparkles");
            heading.createEl("strong", { text: skill.name });
            heading.createEl("code", { text: "/" + skill.id });
            const description = disclosure.createDiv({ cls: "pnx-skills-details" });
            description.createEl("p", { text: skill.shortDesc });
            if (skill.requiresFullPdf) description.createEl("p", { text: "关联 PDF 全文需在发送前授权。", cls: "pnx-skills-meta" });
            description.createEl("p", { text: skill.defaultPrompt, cls: "pnx-skills-prompt" });
            description.createEl("pre", { text: skill.protocol });
            const actions = description.createDiv({ cls: "pnx-form-actions" });
            if (skill.sourcePath) actions.createEl("button", { text: "编辑 Markdown" }).addEventListener("click", () => {
              modal.close();
              handlers.editFile(skill.sourcePath);
            });
            else actions.createEl("button", { text: "复制为自定义" }).addEventListener("click", () => edit(skill));
            row.createEl("button", { cls: "pnx-skills-use", text: "使用", attr: { "aria-label": `使用 ${skill.name}` } }).addEventListener("click", () => {
              modal.close();
              handlers.select(skill);
            });
          }
        }
      };
      search.addEventListener("input", render);
      render();
      search.focus();
    };
    const edit = seed => {
      modal.setTitle("新建聊天技能");
      root.empty();
      const form = root.createEl("form", { cls: "pnx-skills-editor" });
      const field = (label, tag, value = "", placeholder = "") => {
        const row = form.createEl("label");
        row.createSpan({ text: label });
        const input = row.createEl(tag, { attr: { placeholder } });
        input.value = value;
        return input;
      };
      const name = field("名称", "input", seed ? seed.name + "（自定义）" : "", "例如 论文复现检查");
      const id = field("斜杠命令", "input", seed ? seed.id + "-custom" : "", "例如 reproduce");
      const aliases = field("别名", "input", "", "多个别名用逗号分开");
      const protocol = field("技能指令", "textarea", seed?.protocol, "描述分析步骤和输出结构");
      protocol.setAttribute("rows", "6");
      const status = form.createDiv({ cls: "pnx-form-error", attr: { role: "status" } });
      const actions = form.createDiv({ cls: "pnx-form-actions" });
      const back = actions.createEl("button", { text: "返回", attr: { type: "button" } });
      back.addEventListener("click", browse);
      const save = actions.createEl("button", { text: "保存技能", cls: "mod-cta", attr: { type: "submit" } });
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (save.disabled) return;
        save.disabled = back.disabled = true;
        status.setText("");
        try {
          await createCustomSkill(handlers.app.vault, {
            id: id.value, name: name.value, protocol: protocol.value,
            description: seed?.shortDesc, prompt: seed?.defaultPrompt,
            contexts: seed?.contexts, aliases: aliases.value.split(/[,，]/u).map(item => item.trim()).filter(Boolean),
            requiresFullPdf: seed?.requiresFullPdf,
          }, handlers.skills());
          await handlers.reload();
          if (!modal.closedByUser) browse();
        } catch (error) { status.setText(error.message); }
        finally { save.disabled = back.disabled = false; }
      });
      name.focus();
    };
    browse();
  };
  modal.onClose = () => { modal.closedByUser = true; modal.contentEl.empty(); };
  modal.open();
  return modal;
}

module.exports = { openChatSkills };
