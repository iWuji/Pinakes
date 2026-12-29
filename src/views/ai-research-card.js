"use strict";

const { RESEARCH_MODES, progressSteps } = require("../ai/research-workflow.js");

function renderResearchCard(parent, state, actions) {
  const card = parent.createEl("section", { cls: "pnx-chat-research-card", attr: { "aria-label": RESEARCH_MODES[state.mode] } });
  function button(host, text, action, cls) {
    const el = host.createEl("button", { text, cls, attr: { type: "button" } });
    el.addEventListener("click", () => Promise.resolve().then(action).catch(actions.onError));
    return el;
  }
  if (state.phase === "planning" || state.phase === "running") {
    const list = card.createEl("ol", { cls: "pnx-chat-research-progress", attr: { "aria-label": "研究进度" } });
    for (const [index, step] of progressSteps.entries()) {
      const current = state.stepsDone || 0;
      list.createEl("li", { text: step, attr: {
        "data-step": index < current ? "done" : index === current ? "active" : "pending",
        ...(index === current ? { "aria-current": "step" } : {}),
      } });
    }
  } else if (state.phase === "choice") {
    const { choice } = state;
    card.createEl("strong", { text: choice.question });
    const options = choice.options;
    const group = card.createDiv({ cls: "pnx-chat-research-choices" });
    if (choice.multiple && options.length) {
      const marked = new Set(state.marked || []);
      let apply;
      for (const option of options) {
        const label = group.createEl("label");
        const check = label.createEl("input", { type: "checkbox" });
        check.checked = marked.has(option.label);
        label.createSpan({ text: option.label + (option.detail ? " · " + option.detail : "") + (option.recommended ? " · 推荐" : "") });
        check.addEventListener("change", () => {
          if (check.checked) marked.add(option.label);
          else marked.delete(option.label);
          state.marked = [...marked];
          apply.disabled = !marked.size;
          actions.change();
        });
      }
      apply = button(card, "确认选择", () => actions.choose([...marked].join("、")), "mod-cta");
      apply.disabled = !marked.size;
    } else for (const option of options) {
      const el = button(group, option.label, () => actions.choose(option.label));
      if (option.detail || option.recommended) el.createSpan({
        cls: "pnx-chat-research-detail", text: [option.recommended && "推荐", option.detail].filter(Boolean).join(" · "),
      });
    }
    button(card, "补充要求", actions.focus);
  } else if (state.phase === "confirm") {
    card.createEl("strong", { text: "研究计划" });
    card.createEl("p", { text: state.plan.focus });
    const steps = card.createEl("ol");
    for (const step of state.plan.steps) steps.createEl("li", { text: step });
    const count = state.selected?.length || 0;
    card.createEl("p", { cls: "pnx-chat-research-detail",
      text: `已匹配 ${count} 篇论文，确认后将核读公开摘录。` });
    button(card, "开始调研", () => actions.run(), "mod-cta").disabled = !count;
    button(card, "调整计划", actions.focus);
  } else if (state.phase === "result") {
    card.createEl("strong", { text: state.result.state === "applied" ? "初稿已应用" : "研究初稿" });
    button(card, "查看初稿", actions.open, "mod-cta");
    if (state.result.state === "pending") button(card, "在对话中调整", actions.focus);
  } else if (state.phase === "paused") {
    if (state.message) card.createEl("p", { text: state.message });
    if (state.resume === "run") card.createEl("p", { cls: "pnx-chat-research-detail", text: "恢复后从已确认的计划重新研读。" });
    button(card, "继续研究", actions.resume, "mod-cta");
  } else if (state.phase === "blocked") {
    if (state.canLimit && state.plan) button(card, state.mode === "research" ? "限定范围对读" : "拟定待验证假设", () => actions.run(true));
    else button(card, "补充要求", actions.focus);
  } else if (state.phase === "revise" || state.phase === "direction") {
    button(card, "补充要求", actions.focus);
  }
  return card;
}

module.exports = { renderResearchCard };
