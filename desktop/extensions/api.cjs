"use strict";
const names = {
  note: "页面",
  task: "待办",
  project: "项目",
  flow: "工作流",
  review: "复盘",
  idea: "想法",
};
const keys = [
  "apiVersion",
  "id",
  "name",
  "type",
  "area",
  "views",
  "fields",
  "createLabel",
  "body",
  "steps",
  "app",
];
const limit = 524288;
function validate(source, target = "work") {
  const { capabilities } = require("./templates.cjs");
  if (
    typeof source !== "string" ||
    new TextEncoder().encode(source).length > limit
  )
    throw Error("扩展文件不能超过 512 KiB。");
  let data;
  try {
    data = JSON.parse(source);
  } catch {
    throw Error("请提供有效的 JSON 文件。");
  }
  if (!data || data.apiVersion !== 1)
    throw Error("仅支持 apiVersion 为 1 的扩展。");
  const research = data.template === "research";
  const template = research ? "research" : "work";
  if (target !== "any" && target !== template)
    throw Error("扩展与当前知识库模板不匹配。");
  const allowedKeys = research
    ? ["apiVersion", "id", "name", "template", "app"]
    : keys;
  const extra = Object.keys(data).find((key) => !allowedKeys.includes(key));
  if (extra !== undefined) throw Error("不支持的字段：" + extra.slice(0, 40));
  const text = (value, max, label) => {
    if (
      typeof value !== "string" ||
      !value.trim() ||
      value.length > max ||
      /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value)
    )
      throw Error(label + " 需要 1 至 " + max + " 个单行字符。");
    return value.trim();
  };
  const arr = (value, max, size, label) => {
    if (!Array.isArray(value) || value.length > max)
      throw Error(label + " 应为最多 " + max + " 项的数组。");
    const values = value.map((v) => text(v, size, label));
    if (new Set(values).size !== values.length)
      throw Error(label + " 不能重复。");
    return values;
  };
  const { id, type, body = "" } = data;
  if (
    typeof id !== "string" ||
    !/^[a-z][a-z0-9-]{0,30}(?:\.[a-z][a-z0-9-]{0,30})+$/.test(id) ||
    id.length > 80
  )
    throw Error("id 请用小写字母开头的分段名称，例如 studio.orders。");
  const spec = { apiVersion: 1, id, name: text(data.name, 32, "name") };
  if (data.app !== undefined) {
    const app = data.app;
    if (
      !app ||
      typeof app.html !== "string" ||
      !app.html.trim() ||
      Object.keys(app).some((k) => !["html", "permissions"].includes(k))
    )
      throw Error("需要 app.html 单文件应用。");
    const permissions = arr(app.permissions, 3, 8, "permissions");
    capabilities(template, permissions);
    if (permissions.includes("revise") && !permissions.includes("read"))
      throw Error("提出修改需要同时声明 read 权限。");
    spec.app = { html: app.html, permissions };
  }
  if (research) {
    if (!spec.app?.permissions.includes("read"))
      throw Error("科研扩展需要单文件应用和 read 权限。");
    spec.template = template;
  } else {
    if (typeof type !== "string" || !Object.hasOwn(names, type))
      throw Error("未知的记录类型。");
    const views = arr(data.views, 3, 10, "views");
    if (
      !views.length ||
      views.some((v) => !["list", "board", "table"].includes(v))
    )
      throw Error("views 支持 board、table 和 list。");
    const fields = arr(data.fields ?? [], 8, 24, "fields");
    if (fields.some((v) => /[:：]/.test(v)))
      throw Error("字段名称不能包含冒号。");
    if (typeof body !== "string" || body.length > 12000 || body.includes("\0"))
      throw Error("body 最多 12000 个字符。");
    Object.assign(spec, {
      type,
      area: text(data.area, 80, "area"),
      views,
      fields,
      createLabel: text(
        data.createLabel ?? "新建" + names[type],
        24,
        "createLabel",
      ),
      body,
      steps: arr(data.steps ?? [], 30, 200, "steps"),
    });
  }
  if (new TextEncoder().encode(JSON.stringify(spec, null, 2)).length > limit)
    throw Error("请精简扩展，格式化后超过 512 KiB。");
  return spec;
}
module.exports = { validate, limit, names };
