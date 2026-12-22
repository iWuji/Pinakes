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
  allowUnfiled = true, includeDomains = false, emptyLabel = "选择研究方向", resetLabel = "", side = "right",
} = {}) {
  const picker = parent.createEl("details", { cls: "pnx-direction-picker" });
  const trigger = picker.createEl("summary", { attr: { "aria-label": label } });
  const triggerLabel = trigger.createSpan();
  const panel = picker.createDiv({ cls: "pnx-direction-options" });
  const search = panel.createEl("input", { type: "search", placeholder: "搜索研究方向", attr: { "aria-label": "搜索研究方向" } });
  const columns = panel.createDiv({ cls: "pnx-direction-columns" });
  const primary = columns.createDiv({ cls: "pnx-direction-matches pnx-direction-primary", attr: { role: "group", "aria-label": "一级目录" } });
  const secondary = columns.createDiv({ cls: "pnx-direction-matches pnx-direction-secondary", attr: { role: "group", "aria-label": "二级目录" } });
  const other = Symbol("other");
  let active, opener;
  const refreshLabel = () => {
    const text = value === ":new" ? "新建研究方向" :
      catalog.byPath.get(value)?.fullLabel || catalog.byDomain.get(value)?.label || emptyLabel;
    triggerLabel.setText(text);
    trigger.setAttribute("title", text);
  };
  const choose = path => {
    value = path;
    trigger.focus();
    picker.open = false;
    refreshLabel();
    return onChange(path);
  };
  const row = (list, text, { color, path, branch, belongs }) => {
    const attr = { type: "button", title: text };
    if (branch) attr["aria-expanded"] = "false";
    else if (path !== ":new") attr["aria-pressed"] = String(path === value);
    const button = list.createEl("button", { cls: "pnx-direction-choice", attr });
    if (color || path || branch) {
      const swatch = button.createSpan({ cls: "pnx-direction-swatch", attr: { "aria-hidden": "true" } });
      if (color) swatch.style.setProperty("--pnx-swatch", color);
    }
    button.createSpan({ cls: "pnx-direction-choice-label", text });
    if (branch) {
      button.toggleClass("contains-current", Boolean(belongs));
      const arrow = button.createSpan({ cls: "pnx-direction-branch-arrow", attr: { "aria-hidden": "true" } });
      const show = () => openBranch(branch, button);
      button.addEventListener("pointerenter", event => { if (event.pointerType !== "touch") show(); });
      button.addEventListener("focus", show);
      button.addEventListener("click", event => {
        if (path && !arrow.contains(event.target)) return choose(path);
        show();
      });
    } else {
      button.addEventListener("click", () => choose(path));
    }
    return button;
  };
  const directionRow = (list, entry, text = entry.label) => {
    const color = entry.color || catalog.byDomain.get(entry.groupPath)?.color;
    return row(list, text, { path: entry.path, color });
  };
  function clearBranch() {
    opener?.setAttribute("aria-expanded", "false");
    active = opener = null;
    secondary.empty();
    secondary.hide();
    columns.removeClass("has-branch");
  }
  function openBranch(key, button) {
    if (active === key) return;
    clearBranch();
    active = key;
    opener = button;
    button.setAttribute("aria-expanded", "true");
    const domain = catalog.byDomain.get(key);
    secondary.setAttribute("aria-label", domain?.label || "其他方向");
    for (const entry of domain?.directions || catalog.other) directionRow(secondary, entry);
    columns.addClass("has-branch");
    secondary.show();
  }
  const render = () => {
    primary.empty();
    clearBranch();
    const domains = catalog.domains.filter(domain => includeDomains || domain.directions.length);
    const unfiled = allowUnfiled && catalog.unfiled;
    const terms = search.value.trim().toLowerCase().split(/\s+/u).filter(Boolean);
    if (terms.length) {
      const available = [...(includeDomains ? domains : []), ...domains.flatMap(domain => domain.directions), ...catalog.other];
      if (unfiled) available.push(unfiled);
      const matches = available.filter(entry =>
        terms.every(term => (entry.searchLabel || entry.label).toLowerCase().includes(term)));
      const recent = new Set(recents);
      matches.sort((a, b) => Number(recent.has(b.path)) - Number(recent.has(a.path)));
      for (const entry of matches) directionRow(primary, entry, entry.fullLabel || entry.label);
    } else {
      if (resetLabel) row(primary, resetLabel, { path: "" });
      for (const domain of domains) {
        const belongs = domain.path === value || domain.directions.some(entry => entry.path === value);
        if (includeDomains && !domain.directions.length) directionRow(primary, domain);
        else row(primary, domain.label, { branch: domain.path, path: includeDomains ? domain.path : undefined, color: domain.color, belongs });
      }
      if (domains.length && catalog.other.length) {
        row(primary, "其他方向", { branch: other, belongs: catalog.other.some(entry => entry.path === value) });
      } else {
        for (const entry of catalog.other) directionRow(primary, entry);
      }
      if (unfiled) directionRow(primary, unfiled);
      if (allowNew) row(primary, "新建研究方向", { path: ":new" });
    }
    if (!primary.children.length) primary.createDiv({ cls: "pnx-direction-group", text: "没有匹配的研究方向" });
  };
  const buttons = list => Array.from(list.querySelectorAll("button"));
  search.addEventListener("input", render);
  picker.addEventListener("toggle", () => {
    if (!picker.open) return;
    search.value = "";
    render();
    search.focus({ preventScroll: true });
  });
  picker.addEventListener("focusout", event => {
    if (picker.open && event.relatedTarget && !picker.contains(event.relatedTarget)) picker.open = false;
  });
  picker.addEventListener("keydown", event => {
    if (!picker.open || event.isComposing || event.keyCode === 229) return;
    const target = event.target;
    const inSecondary = secondary.contains(target);
    const rows = buttons(inSecondary ? secondary : primary);
    let next;
    if (event.key === "Escape") {
      trigger.focus();
      picker.open = false;
    } else if (event.key === (side === "left" ? "ArrowLeft" : "ArrowRight") && opener === target) {
      next = buttons(secondary)[0];
    } else if (event.key === (side === "left" ? "ArrowRight" : "ArrowLeft") && inSecondary) {
      next = opener;
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const index = rows.indexOf(target);
      next = event.key === "ArrowDown" ? rows[index + 1] || rows[0] :
        rows[index - 1] || (index === 0 ? (inSecondary ? opener : search) : rows.at(-1));
    } else if (event.key === "Enter" && target === search) {
      if (search.value.trim() && rows.length === 1) rows[0].click();
      else next = rows[0];
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    next?.focus();
  });
  refreshLabel();
  render();
  return {
    get value() { return value; },
    set value(path) {
      if (value === path) return;
      value = path;
      refreshLabel();
      if (picker.open) render();
    },
    set disabled(disabled) {
      picker.toggleClass("is-disabled", disabled);
      trigger.setAttribute("aria-disabled", String(disabled));
      trigger.setAttribute("tabindex", disabled ? "-1" : "0");
      if (disabled) picker.open = false;
    },
    setCatalog(next) {
      if (catalog === next) return;
      catalog = next;
      refreshLabel();
      render();
    },
    element: picker,
  };
}

module.exports = { directionCatalog, directionPicker };
