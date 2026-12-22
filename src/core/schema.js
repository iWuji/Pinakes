"use strict";

const { DEFAULT_SCHEMA } = require("./constants.js");

function posixDirname(p) {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}

function baseName(p) {
  const i = p.lastIndexOf("/");
  return i < 0 ? p : p.slice(i + 1);
}

function dirOf(path, rootDirs) {
  const dirs = rootDirs && rootDirs.length ? rootDirs : ["papers"];
  const m = path.match(/^([^/]+)\/([^/]+)\//);
  if (m && dirs.includes(m[1]) && !m[2].startsWith("【索引】")) return m[2];
  const top = path.split("/")[0];
  if (path.includes("/") && dirs.includes(top)) return top;
  return null;
}

function truncate(s, n) {
  return s.length <= n ? s : s.slice(0, n - 1) + "…";
}

function kindOfPath(schema, path) {
  for (const rule of (schema && schema.detect) || []) {
    if (!rule.path_regex) continue;
    try {
      if (new RegExp(rule.path_regex).test(path)) return rule.kind;
    } catch (e) { /* 忽略坏正则 */ }
  }
  return null;
}

function isContainerNode(node, schema = DEFAULT_SCHEMA) {
  if (!node) return false;
  if ((node.children || []).length > 0) return true;
  const spec = schema.kinds && schema.kinds[node.kind];
  return spec ? spec.leaf !== true : false;
}

function isPaperContainer(node, schema = DEFAULT_SCHEMA) {
  if (!node) return false;
  const spec = schema.kinds && schema.kinds[node.kind];
  return isContainerNode(node, schema) && (["direction", "partition"].includes(node.kind) || spec?.member_kind === "paper");
}

function sectionsForKind(schema, kind) {
  const spec = schema && schema.kinds && schema.kinds[kind];
  if (!spec) return [];
  if (Array.isArray(spec.children_sections)) return spec.children_sections.filter(Boolean);
  return spec.children_section ? [spec.children_section] : [];
}

function statusFieldOf(schema, kind) {
  const spec = schema && schema.kinds && schema.kinds[kind];
  return (spec && spec.status_field) || null;
}

function rootDirOf(schema, kind) {
  const spec = schema && schema.kinds && schema.kinds[kind];
  return (spec && spec.root_dir) || null;
}

function rootDirsOf(schema) {
  const out = [];
  for (const spec of Object.values((schema && schema.kinds) || {})) {
    if (spec && spec.root_dir && !out.includes(spec.root_dir)) out.push(spec.root_dir);
  }
  return out;
}

module.exports = {
  posixDirname, baseName, dirOf, truncate,
  kindOfPath, isContainerNode, isPaperContainer,
  sectionsForKind, statusFieldOf, rootDirOf, rootDirsOf,
};
