"use strict";
// Public capabilities are an upper bound. A package can request a subset only.
const templates = {
  research: {
    name: "科研",
    permissions: ["read"],
    scope: "current",
    description: "阅读论文、整理批注，围绕研究问题开展调研和实验。",
    examples: "论文库 · 专题研究 · 研究想法",
  },
  work: {
    description: "随手记录，整理待办，按自己的方式组织工作。",
    examples: "页面 · 表格 · 流程图",
    name: "工作",
    permissions: ["read", "draft", "revise"],
    scope: "group",
  },
};
function profile(template = "research") {
  if (typeof template !== "string" || !Object.hasOwn(templates, template))
    throw Error("未知知识库模板。");
  return templates[template];
}
function capabilities(template, permissions) {
  const { scope, permissions: allowed } = profile(template);
  if (
    !Array.isArray(permissions) ||
    permissions.some((p) => !allowed.includes(p))
  )
    throw Error("当前模板不支持此扩展权限。");
  return { template, scope, permissions };
}
module.exports = { profile, capabilities, templateIds: Object.keys(templates) };
