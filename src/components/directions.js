"use strict";

const { dirname } = require("path").posix;
const { entityLabel } = require("./entity-labels.js");

function directionCatalog(service, state) {
  const { nodes } = state.index;
  const domains = service.paperDomains(state).map(domain => {
    const node = nodes.get(domain.path);
    const label = entityLabel(node);
    return { ...domain, label, searchLabel: `${label} ${node.basename} ${node.title}`, directions: [], count: 0, unread: 0 };
  });
  const byDomain = new Map(domains.map(domain => [domain.path, domain]));
  const owner = new Map();
  for (const domain of domains) {
    for (const basename of nodes.get(domain.path).hierarchyLinks) {
      if (!owner.has(basename)) owner.set(basename, domain);
    }
  }
  const directions = service.directions(state).map(dir => {
    const node = nodes.get(dir.path);
    const domain = byDomain.get(node?.parent) || owner.get(node?.basename);
    const label = dir.name === "_unfiled" ? "待归档" : entityLabel(node);
    const fullLabel = domain ? `${domain.label} / ${label}` : label;
    const direction = { ...dir, label, group: domain?.label || "", groupPath: domain?.path || "",
      fullLabel, searchLabel: `${fullLabel} ${dir.label} ${node.basename} ${domain?.searchLabel || ""}`, count: 0, unread: 0 };
    domain?.directions.push(direction);
    return direction;
  });
  for (const domain of domains) {
    const order = new Map(nodes.get(domain.path).hierarchyLinks.map((key, i) => [key, i]));
    domain.directions.sort((a, b) => (order.get(nodes.get(a.path).basename) ?? Infinity) - (order.get(nodes.get(b.path).basename) ?? Infinity));
  }
  const byPath = new Map(directions.map(dir => [dir.path, dir]));
  const byFolder = new Map(directions.map(dir => [dirname(dir.path), dir]));
  const byPaper = new Map();
  for (const node of nodes.values()) {
    if (node.kind !== "paper") continue;
    const dir = byPath.get(node.parent) || byFolder.get(dirname(dirname(node.path)));
    if (!dir) continue;
    byPaper.set(node.path, dir);
    const unread = !node.reading || node.reading === "未读" ? 1 : 0;
    dir.count++;
    dir.unread += unread;
    const domain = byDomain.get(dir.groupPath);
    if (domain) { domain.count++; domain.unread += unread; }
  }
  return { domains, directions, byPath, byDomain, byPaper,
    unfiled: directions.find(dir => dir.name === "_unfiled"),
    other: directions.filter(dir => !dir.group && dir.name !== "_unfiled") };
}

function directionPicker(parent, catalog, {
  label = "研究方向", value = "", recents = [], onChange = () => {}, allowNew = false,
  allowUnfiled = true, emptyLabel = "选择研究方向",
} = {}) {
  const picker = parent.createEl("details", { cls: "pnx-direction-picker" });
  const trigger = picker.createEl("summary", { attr: { "aria-label": label } });
  const panel = picker.createDiv({ cls: "pnx-direction-options" });
  const search = panel.createEl("input", { type: "search", placeholder: "搜索研究方向", attr: { "aria-label": "搜索研究方向" } });
  const list = panel.createDiv({ cls: "pnx-direction-matches" });
  const refreshLabel = () => trigger.setText(value === ":new" ? "新建研究方向" : catalog.byPath.get(value)?.fullLabel || emptyLabel);
  const choose = (path) => {
    value = path;
    picker.open = false;
    refreshLabel();
    onChange(path);
    trigger.focus();
  };
  const render = () => {
    list.empty();
    const query = search.value.trim().toLowerCase();
    const terms = query.split(/\s+/u);
    const matches = dir => terms.every(term => dir.searchLabel.toLowerCase().includes(term));
    const add = (text, path, { action = false } = {}) => {
      const row = list.createEl("button", { text, attr: { type: "button", ...(action ? {} : { "aria-pressed": String(path === value) }) } });
      row.addEventListener("click", () => choose(path));
    };
    const group = (name, entries) => {
      if (!entries.length) return;
      if (name) list.createDiv({ cls: "pnx-direction-group", text: name });
      for (const dir of entries) add(dir.label, dir.path);
    };
    if (!query) group("最近使用", recents.map(path => catalog.byPath.get(path)).filter(dir => dir && dir !== catalog.unfiled));
    for (const domain of catalog.domains) group(domain.label, domain.directions.filter(matches));
    group(catalog.domains.length ? "其他方向" : "", catalog.other.filter(matches));
    if (allowNew) add("新建研究方向", ":new", { action: true });
    if (allowUnfiled && catalog.unfiled && matches(catalog.unfiled)) add("待归档", catalog.unfiled.path);
    if (!list.children.length) list.createDiv({ cls: "pnx-direction-group", text: "没有匹配的研究方向" });
  };
  search.addEventListener("input", render);
  picker.addEventListener("toggle", () => {
    if (picker.open) { search.value = ""; render(); search.focus(); }
  });
  panel.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229) return;
    const rows = Array.from(list.querySelectorAll("button"));
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); picker.open = false; trigger.focus();
    } else if (["ArrowDown", "ArrowUp"].includes(event.key) && rows.length) {
      event.preventDefault();
      const index = rows.indexOf(event.target);
      (event.key === "ArrowDown" ? rows[index + 1] || rows[0] : rows[index - 1] || (index === 0 ? search : rows.at(-1))).focus();
    } else if (event.key === "Enter" && event.target === search) {
      event.preventDefault(); rows[0]?.click();
    }
  });
  refreshLabel();
  render();
  return { get value() { return value; }, element: picker };
}

module.exports = { directionCatalog, directionPicker };
