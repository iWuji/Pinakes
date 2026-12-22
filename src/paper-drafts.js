"use strict";

function sameDelta(stored, expected) {
  return stored && stored.before === expected.before && stored.value === expected.value &&
    stored.exists === expected.exists && stored.ambiguous === expected.ambiguous;
}

function createPaperDrafts(vault) {
  const directory = `${vault.configDir || ".obsidian"}/plugins/pinakes-explorer`;
  const path = directory + "/paper-drafts.json";
  const adapter = vault.adapter;
  let queue = Promise.resolve();
  const serial = task => {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  };
  async function read(target) {
    if (!await adapter.exists(target)) return null;
    const text = await adapter.read(target);
    const parsed = JSON.parse(text);
    if (parsed.version !== 1 || !Array.isArray(parsed.entries)) throw new Error("论文草稿记录格式不正确。");
    return { text, entries: new Map(parsed.entries) };
  }
  async function load() {
    try { return await read(path) || await read(path + ".bak"); }
    catch (error) {
      try { const backup = await read(path + ".bak"); if (backup) return backup; }
      catch (_) { /* Preserve both files for recovery. */ }
      throw error;
    }
  }
  async function update(change) {
    const current = await load();
    const entries = current?.entries || new Map();
    if (!change(entries)) return;
    let folder = "";
    for (const segment of directory.split("/")) {
      folder = folder ? folder + "/" + segment : segment;
      if (!await adapter.exists(folder)) await adapter.mkdir(folder);
    }
    if (current) await adapter.write(path + ".bak", current.text);
    await adapter.write(path, JSON.stringify({ version: 1, entries: [...entries] }));
  }
  function patch(file, draft, previous) {
    return serial(() => update(entries => {
      const current = entries.get(file);
      const updated = { editing: draft?.editing || current?.editing, sections: { ...current?.sections }, metadata: { ...current?.metadata } };
      let changed = false;
      for (const group of ["sections", "metadata"]) {
        for (const [key, delta] of Object.entries(previous?.[group] || {})) {
          if (!draft?.[group]?.[key] && sameDelta(updated[group][key], delta)) {
            delete updated[group][key];
            changed = true;
          }
        }
        for (const [key, delta] of Object.entries(draft?.[group] || {})) {
          if (sameDelta(updated[group][key], delta)) continue;
          updated[group][key] = { ...delta, updatedAt: new Date().toISOString() };
          changed = true;
        }
      }
      if (!changed) return false;
      if (Object.keys(updated.sections).length || Object.keys(updated.metadata).length) entries.set(file, updated);
      else entries.delete(file);
      return true;
    }));
  }
  return {
    get: file => serial(async () => (await load())?.entries.get(file) || null),
    put: patch,
    clear: (file, draft) => patch(file, null, draft),
    rename: (from, to) => serial(() => update(entries => {
      let changed = false;
      for (const [old, draft] of [...entries]) {
        if (old !== from && !old.startsWith(from + "/")) continue;
        const next = to + old.slice(from.length);
        if (entries.has(next)) continue;
        entries.set(next, draft);
        entries.delete(old);
        changed = true;
      }
      return changed;
    })),
  };
}

function editConflict(message) {
  const error = new Error(message);
  error.code = "PINAKES_EDIT_CONFLICT";
  return error;
}

module.exports = { createPaperDrafts, editConflict };
