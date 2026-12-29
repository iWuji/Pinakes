"use strict";

const {stateOf, difference, localDay} = require("./paper-activity");
const { randomUUID } = require("crypto");
const { mergeDesktop, intakeHistory, reconcile } = require("./intake-history");
const TYPES = ["added", "status", "edited"];
function dayDate(day) { const [year, month, date] = day.split("-").map(Number); return new Date(year, month - 1, date, 12); }
function shiftDay(day, offset) { const date = dayDate(day); date.setDate(date.getDate() + offset); return localDay(date); }
const total = day => TYPES.reduce((sum, type) => sum + (day?.[type] || 0), 0);
function activityLevel(count) { return !count ? 0 : count <= 4 ? 1 : count <= 9 ? 2 : count <= 19 ? 3 : 4; }

function mergeActivityHistory(ledger, plan) {
  const validDay = day => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) && localDay(dayDate(day)) === day;
  if (plan.version !== 1 || !Array.isArray(plan.events) ||
    plan.events.some(event => !validDay(event.day) || !TYPES.includes(event.type) || typeof event.id !== "string" || !event.id) ||
    (plan.remove || []).some(item => !validDay(item.day) || !TYPES.includes(item.type) || !Array.isArray(item.ids) || item.ids.some(id => typeof id !== "string")))
    throw new Error("历史活跃度导入文件无效，原记录已保留。");
  const data = JSON.parse(JSON.stringify(ledger));
  for (const item of plan.remove || []) {
    const values = data.days[item.day];
    if (!values) continue;
    const selected = new Set(item.ids);
    const count = (values.ids || []).filter(id => selected.has(id)).length;
    if (count > (values[item.type] || 0)) throw new Error("历史活跃度修正与当前记录不一致，原记录已保留。");
    values[item.type] = (values[item.type] || 0) - count;
    values.ids = (values.ids || []).filter(id => !selected.has(id));
  }
  const ids = new Set(Object.values(data.days).flatMap(day => day.ids || []));
  for (const event of plan.events) {
    if (ids.has(event.id)) continue;
    const values = data.days[event.day] ||= { added: 0, status: 0, edited: 0, ids: [] };
    values[event.type] = (values[event.type] || 0) + 1;
    (values.ids ||= []).push(event.id);
    ids.add(event.id);
    if (event.day < data.startedOn) data.startedOn = event.day;
  }
  return data;
}

function activityCalendar(data, now = new Date()) {
  const today = localDay(now), first = shiftDay(today, -364);
  const start = dayDate(first);
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate() - ((start.getDay() + 6) % 7), 12); // Monday first.
  let day = localDay(cursor);
  const weeks = [], months = [];
  let activeDays = 0, count = 0;
  const todayData = data.days[today] || {};
  while (day <= today) {
    const week = [];
    for (let row = 0; row < 7; row++) {
      const inRange = day >= first && day <= today;
      const values = inRange ? data.days[day] : null;
      const contributions = total(values);
      if (contributions) { activeDays++; count += contributions; }
      if (inRange && (day === first || day.endsWith("-01"))) {
        const [year, month] = day.split("-").map(Number);
        months.push({ year, month, column: weeks.length });
      }
      week.push({ day, inRange, tracked: day >= data.startedOn || !!values, count: contributions,
        level: activityLevel(contributions), added: values?.added || 0, status: values?.status || 0, edited: values?.edited || 0 });
      cursor.setDate(cursor.getDate() + 1);
      day = localDay(cursor);
    }
    weeks.push(week);
  }
  let streak = 0;
  const streakDate = dayDate(today);
  if (!total(todayData)) streakDate.setDate(streakDate.getDate() - 1);
  let streakDay = localDay(streakDate);
  while (total(data.days[streakDay])) {
    streak++;
    streakDate.setDate(streakDate.getDate() - 1);
    streakDay = localDay(streakDate);
  }
  return { today, first, weeks, months, activeDays, total: count, todayCount: total(todayData), streak,
    startedOn: data.startedOn };
}

/** Local successful actions only. Opening a paper does not change this ledger. */
function createActivityLog({ vault, schema, model, now = () => new Date(), onChange = () => {}, onError = () => {} }) {
  const path = `${vault.configDir || ".obsidian"}/plugins/pinakes-explorer/activity.json`;
  const changes = require("./footprint").changeQueue();
  let native, debounce, readyView, data = null, initialized = null, queue = Promise.resolve(), stopped = false;
  const known = new Map(), suppressed = new Map(), timers = new Map(), knownIds = new Set();
  let schemaCache = null, skipDirs = new Set();
  const collectionStartedAt = now().getTime();
  const serial = task => { const result = queue.then(task); queue = result.catch(() => {}); return result; };
  const isSkippedPath = filePath => filePath.split("/").some(seg => skipDirs.has(seg));
  const inspectPaper = (file, text) => {
    if (file?.extension !== "md" || isSkippedPath(file.path)) return null;
    const fm = model.parseFrontmatter(text);
    return (fm.kind || model.kindOfPath(schemaCache, file.path)) === "paper" ? fm : null;
  };
  function validate(raw) {
    const parsed = JSON.parse(raw);
    if (parsed.version !== 1 || typeof parsed.days !== "object" || !parsed.days || Array.isArray(parsed.days) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(parsed.startedOn || "") || localDay(dayDate(parsed.startedOn)) !== parsed.startedOn)
      throw new Error("invalid activity ledger");
    for (const [day, values] of Object.entries(parsed.days)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || localDay(dayDate(day)) !== day || !values ||
        TYPES.some(type => !Number.isInteger(values[type] ?? 0) || (values[type] ?? 0) < 0) ||
        (values.ids && (!Array.isArray(values.ids) || values.ids.some(id => typeof id !== "string")))) throw new Error("invalid activity day");
    }
    return parsed;
  }
  async function mkdir(dir) {
    if (!dir || await vault.adapter.exists(dir)) return;
    const at = dir.lastIndexOf("/"); if (at >= 0) await mkdir(dir.slice(0, at));
    await vault.adapter.mkdir(dir);
  }
  async function persist() {
    await mkdir(path.slice(0, path.lastIndexOf("/")));
    if (await vault.adapter.exists(path)) {
      const existing = await vault.adapter.read(path);
      try { validate(existing); await vault.adapter.write(path + ".bak", existing); }
      catch (error) { if (!(error instanceof SyntaxError) && error.message !== "invalid activity ledger" && error.message !== "invalid activity day") throw error; }
    }
    await vault.adapter.write(path, JSON.stringify(data, null, 2));
  }
  async function init() {
    if (initialized) return initialized;
    initialized = (async () => {
      schemaCache = await schema();
      skipDirs = new Set(schemaCache.scan?.skip_dirs || []);
      if (await vault.adapter.exists(path)) {
        try { data = validate(await vault.adapter.read(path)); }
        catch (error) {
          if (await vault.adapter.exists(path + ".bak")) {
            try { data = validate(await vault.adapter.read(path + ".bak")); } catch (_) { /* Keep originals. */ }
          }
          if (!data) throw new Error("活跃度记录无法读取，原文件和备份已保留，请检查 activity.json。");
        }
      } else data = { version: 1, startedOn: localDay(now()), days: {} };
      // Explicit, user-authorized import only. Its stable IDs make retries safe.
      if (await vault.adapter.exists(path + ".import")) {
        const next = mergeActivityHistory(data, JSON.parse(await vault.adapter.read(path + ".import")));
        if (JSON.stringify(next) !== JSON.stringify(data)) { data = next; await persist(); }
      }
      knownIds.clear();
      for (const day of Object.values(data.days)) for (const id of day.ids || []) knownIds.add(id);
      const root = vault.adapter.getBasePath?.();
      if (root && require("fs").existsSync(require("path").join(root, "papers"))) {
        if (!(await vault.adapter.exists(path))) await persist();
        const tracker = require("./footprint").tracker(require("fs").realpathSync(root), {configDir:vault.configDir, schema:schemaCache, now});
        try { await tracker.scan(data); native = tracker; return; }
        catch (error) { onError(error); }
      }
      // First scan seeds state only: never invent activity from existing notes or file timestamps.
      const files = vault.getMarkdownFiles().filter(file => !isSkippedPath(file.path));
      const BATCH = 32;
      for (let i = 0; i < files.length; i += BATCH) {
        await Promise.all(files.slice(i, i + BATCH).map(async file => {
          let text;
          try { text = await vault.cachedRead(file); }
          catch (error) { if (!vault.getAbstractFileByPath(file.path)) return; throw error; }
          const fm = inspectPaper(file, text);
          if (fm) known.set(file.path, stateOf(text, fm, file.path));
        }));
      }
      if (!(await vault.adapter.exists(path))) await persist();
    })();
    return initialized;
  }
  async function append(type, id, date = now()) {
    if (!TYPES.includes(type)) throw new Error("未知活跃度类型");
    if (!data) throw new Error("活跃度尚未初始化");
    if (id && knownIds.has(id)) {
      await persist(); return false;
    }
    const day = localDay(date), values = data.days[day] || { added: 0, status: 0, edited: 0, ids: [] };
    values[type] = (values[type] || 0) + 1;
    if (id) { if (!values.ids) values.ids = []; values.ids.push(id); knownIds.add(id); }
    data.days[day] = values;
    await persist(); onChange(); return true;
  }
  async function record(type, id = randomUUID(), date = now()) {
    await init();
    if (native && type === "added" && id.startsWith("import:")) {
      changed(); return true;
    }
    return serial(() => append(type, id, date));
  }
  function refresh() {
    clearTimeout(debounce);
    debounce = null;
    return serial(async () => {
      if (stopped) return;
      readyView = (await native.scan(data, changes.take())).view;
      try { onChange(); } finally { queueMicrotask(() => { readyView = null; }); }
    });
  }
  function changed(id) {
    changes.add(id);
    if (stopped) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => refresh().catch(onError), 800);
  }
  async function observe(file, created = false, date = now()) {
    await init();
    if (native) { changes.add(file?.path); return refresh(); }
    return serial(async () => {
      if (stopped || !file || suppressed.has(file.path)) return;
      const current = vault.getAbstractFileByPath(file.path);
      if (!current) { known.delete(file.path); return; }
      const text = await vault.read(current);
      const fm = inspectPaper(current, text);
      if (!fm) { known.delete(file.path); return; }
      const state = stateOf(text, fm, file.path), before = known.get(file.path);
      known.set(file.path, state);
      if (!before) {
        // Obsidian may emit create while discovering existing vault files at startup.
        const createdAt = current.stat?.ctime;
        if (created && (!Number.isFinite(createdAt) || createdAt >= collectionStartedAt)) await append("added", state.key, date);
        return;
      }
      // One saved operation counts once; reading/importance is the status category.
      const change = difference(before, state);
      if (change) await append(change, randomUUID(), date);
    });
  }
  async function sync(notePath) {
    await init();
    if (native) return changed(notePath);
    return serial(async () => {
      const file = vault.getAbstractFileByPath(notePath);
      if (!file) { known.delete(notePath); return; }
      const text = await vault.read(file);
      const fm = inspectPaper(file, text);
      if (fm) known.set(notePath, stateOf(text, fm, file.path));
    });
  }
  async function guard(notePaths) {
    await init();
    for (const path of notePaths) {
      suppressed.set(path, (suppressed.get(path) || 0) + 1);
      if (timers.has(path)) { clearTimeout(timers.get(path).timer); timers.delete(path); }
    }
    let released = false;
    return async () => {
      if (released) return; released = true;
      try { for (const path of notePaths) await sync(path); }
      finally { for (const path of notePaths) { const count = suppressed.get(path) - 1; if (count > 0) suppressed.set(path, count); else suppressed.delete(path); } }
    };
  }
  function schedule(file, created = false) {
    if (stopped) return;
    if (native && !file?.path) return changed();
    if (!file || file.extension !== "md" || suppressed.has(file.path)) return;
    if (native) { if (file.path === "log.md" || file.path.startsWith("papers/")) changed(file.path); return; }
    if (file.path === "log.md") { onChange(); return; }
    const previous = timers.get(file.path);
    if (previous) clearTimeout(previous.timer);
    const path = file.path;
    const entry = { file, created: created || !!previous?.created, date: now(), timer: null };
    entry.timer = setTimeout(() => {
      timers.delete(path);
      observe(entry.file, entry.created, entry.date).catch(onError);
    }, 800);
    timers.set(path, entry);
  }
  function rename(file, oldPath) {
    if (native) { changes.add(oldPath); return changed(file?.path); }
    if (timers.has(oldPath)) { clearTimeout(timers.get(oldPath).timer); timers.delete(oldPath); }
    for (const path of [...known.keys()]) {
      if (path === oldPath || path.startsWith(oldPath + "/")) { known.set(file.path + path.slice(oldPath.length), known.get(path)); known.delete(path); }
    }
  }
  function remove(file) {
    if (native) return changed(file?.path);
    for (const path of [...known.keys()]) if (path === file.path || path.startsWith(file.path + "/")) known.delete(path);
    for (const path of [...timers.keys()]) if (path === file.path || path.startsWith(file.path + "/")) { clearTimeout(timers.get(path).timer); timers.delete(path); }
  }
  async function snapshot() {
    if (readyView) return JSON.parse(JSON.stringify(readyView));
    await init(); await queue;
    if (native) return (await native.scan(data)).view;
    const view = JSON.parse(JSON.stringify(data));
    const log = vault.getAbstractFileByPath("log.md");
    const today = localDay(now());
    let history = new Map();
    if (log && !(log.stat?.size > 8 * 1024 ** 2)) {
      try { history = intakeHistory(await vault.cachedRead(log), Array.from(known.values(), s => s.key), today); }
      catch (error) { onError(error); }
    }
    const desktop = path + ".desktop";
    try {
      if (await vault.adapter.exists(desktop)) mergeDesktop(history, await vault.adapter.read(desktop), today);
    } catch (error) { onError(error); }
    reconcile(view.days, history);
    for (const date of history.values()) if (date < view.startedOn) view.startedOn = date;
    return view;
  }
  async function flush() {
    if (native) { clearTimeout(debounce); debounce = null; await queue; return; }
    const pending = [...timers.values()]; timers.clear();
    for (const entry of pending) { clearTimeout(entry.timer); await observe(entry.file, entry.created, entry.date); }
    await init(); return serial(persist);
  }
  function dispose() {
    clearTimeout(debounce);
    // Finish already queued saves; capture pending note edits before disabling event collection.
    const pending = [...timers.values()]; timers.clear();
    for (const entry of pending) clearTimeout(entry.timer);
    return (async () => {
      for (const entry of pending) await observe(entry.file, entry.created, entry.date);
      stopped = true; await queue;
      known.clear();
      knownIds.clear();
    })();
  }
  function recheck() { if (native && debounce) refresh().catch(onError); }
  return { init, record, observe, schedule, guard, sync, rename, remove, snapshot, flush, dispose, recheck };
}

module.exports = { createActivityLog, activityCalendar, activityLevel, localDay, shiftDay, total, mergeActivityHistory };
