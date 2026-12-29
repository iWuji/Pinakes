"use strict";

const { createHash, randomUUID } = require("crypto");
const { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync } = require("fs");
const { hostname } = require("os");
const { dirname, isAbsolute } = require("path");

const EVERY_DAY = Object.freeze([0, 1, 2, 3, 4, 5, 6]);
const DEFAULT_TIME = "09:00";

function taskFields(input) {
  const title = String(input.title || "").trim();
  const prompt = String(input.prompt || "").trim();
  const time = String(input.time || "");
  const days = [...new Set(Array.isArray(input.days) ? input.days : [])].sort();
  const ingest = input.ingest === true;
  const repo = ingest ? String(input.repo || "").trim() : "";
  if (!title || title.length > 100) throw new Error("请输入任务名称，最多 100 字。");
  if (!prompt || prompt.length > 12000) throw new Error("请输入任务指令，最多 12000 字。");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("请选择运行时间。");
  if (!days.length || days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) {
    throw new Error("至少选择一个运行日。");
  }
  if (ingest && !isAbsolute(repo)) throw new Error("请输入 Pinakes 源码仓库的绝对路径。");
  return { title, prompt, time, days, ingest, repo };
}

function occurrence(task, time, direction) {
  const base = new Date(time);
  const [hour, minute] = task.time.split(":").map(Number);
  for (let offset = 0; offset <= 7; offset++) {
    const date = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset * direction, hour, minute);
    if (!task.days.includes(date.getDay())) continue;
    const candidate = date.getTime();
    if (direction > 0 ? candidate > time : candidate <= time) return candidate;
  }
  return null;
}

function createTaskStorage(vault) {
  const device = createHash("sha256").update(hostname()).digest("hex").slice(0, 16);
  const relative = `${vault.configDir || ".obsidian"}/plugins/pinakes-explorer/ai-schedules-${device}.json`;
  const target = vault.adapter?.getFullPath?.(relative);
  if (!target || !isAbsolute(target)) return null;
  return {
    read() {
      let text;
      try { text = readFileSync(target, "utf8"); }
      catch (error) { if (error.code === "ENOENT") return []; throw error; }
      const record = JSON.parse(text);
      if (record?.version !== 1 || !Array.isArray(record.tasks)) throw new Error("定时任务文件格式无效。");
      return record.tasks;
    },
    write(tasks) {
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      const temporary = target + "." + randomUUID() + ".tmp";
      try {
        writeFileSync(temporary, JSON.stringify({ version: 1, tasks }), { encoding: "utf8", mode: 0o600 });
        renameSync(temporary, target);
      } finally {
        rmSync(temporary, { force: true });
      }
    },
  };
}

function createScheduledTasks({ storage, run, now = Date.now, ready = () => true, onError = () => {} }) {
  let tasks = [];
  let active = null;
  let closed = false;
  let unavailable = storage ? "" : "定时任务需要可写的本机知识库。";
  let reportedError = "";
  const listeners = new Set();

  function notify() {
    for (const listener of listeners) {
      try { listener(); }
      catch (error) { console.warn("Pinakes: could not refresh scheduled tasks", error); }
    }
  }

  function write(next) {
    if (closed || unavailable) throw new Error(unavailable || "定时任务已关闭。");
    storage.write(next);
    tasks = next;
    notify();
  }

  function replace(task) {
    write(tasks.map(item => item.id === task.id ? task : item));
  }

  try {
    if (storage) {
      const saved = storage.read().map(task => {
        if (typeof task.id !== "string" || !Number.isFinite(task.cursor)) throw new Error("定时任务记录无效。");
        return { ...task, ...taskFields(task) };
      });
      const endedAt = now();
      tasks = saved;
      if (saved.some(task => task.lastRun?.status === "running")) {
        write(saved.map(task => task.lastRun?.status === "running" ? { ...task, lastRun: {
          ...task.lastRun, status: "interrupted", endedAt, text: "上次运行中断。请查看知识库中的已有改动，再决定是否手动重试。",
        } } : task));
      }
    }
  } catch (error) {
    unavailable = "无法读取或恢复定时任务：" + error.message;
    onError(unavailable);
  }

  function get(id) {
    const task = tasks.find(item => item.id === id);
    if (!task) throw new Error("该定时任务已删除。");
    return task;
  }

  function editable(id) {
    const task = get(id);
    if (active?.id === id) throw new Error("请等待当前运行结束，或先停止运行。");
    return task;
  }

  async function execute(task, scheduledFor) {
    if (closed || unavailable) throw new Error(unavailable || "定时任务已关闭。");
    if (active) throw new Error("已有定时任务在运行。");
    if (!ready()) throw new Error("当前知识库暂不可运行本机定时任务。");
    const startedAt = now();
    const controller = new AbortController();
    const lastRun = { status: "running", startedAt, scheduledFor, text: "" };
    active = { id: task.id, controller };
    let status, result;
    try {
      replace({ ...task, cursor: scheduledFor ?? task.cursor, lastRun });
    } catch (error) {
      active = null;
      throw error;
    }
    try {
      result = await run(task, { signal: controller.signal, startedAt, scheduledFor });
      status = controller.signal.aborted ? "interrupted" : "finished";
    } catch (error) {
      status = controller.signal.aborted ? "interrupted" : "failed";
      result = controller.signal.aborted ? "运行已停止，知识库中可能已有本次改动。" : error.message || String(error);
    } finally {
      active = null;
      if (!closed) {
        replace({ ...get(task.id), lastRun: { ...lastRun, status, endedAt: now(), text: String(result || "").slice(0, 12000) } });
      }
    }
  }

  return {
    get unavailable() { return unavailable; },
    list() {
      const time = now();
      return tasks.map(task => {
        const due = task.enabled && occurrence(task, time, -1);
        return { ...task,
          nextRunAt: task.enabled ? occurrence(task, Math.max(time, task.cursor), 1) : null,
          pendingAt: due > task.cursor ? due : null,
          running: active?.id === task.id,
        };
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    save(input, id) {
      const fields = taskFields(input);
      const previous = id ? editable(id) : null;
      const recurrenceChanged = !previous || previous.time !== fields.time || previous.days.join() !== fields.days.join();
      const enabled = input.enabled === true;
      const cursor = recurrenceChanged || enabled !== previous?.enabled ? now() : previous.cursor;
      const task = { ...previous, ...fields, id: previous?.id || randomUUID(), enabled, cursor };
      if (previous) replace(task);
      else write([...tasks, task]);
      return task;
    },
    toggle(id) {
      const task = editable(id);
      replace({ ...task, enabled: !task.enabled, cursor: now() });
    },
    remove(id) {
      editable(id);
      write(tasks.filter(task => task.id !== id));
    },
    async tick() {
      if (closed || unavailable || active || !ready()) return;
      const time = now();
      const next = tasks.filter(task => task.enabled)
        .map(task => ({ task, at: occurrence(task, time, -1) }))
        .filter(({ task, at }) => at > task.cursor)
        .sort((a, b) => a.at - b.at)[0];
      if (!next) return;
      try {
        await execute(next.task, next.at);
        reportedError = "";
      } catch (error) {
        if (reportedError !== error.message) onError("无法保存定时任务运行状态：" + error.message);
        reportedError = error.message;
      }
    },
    runNow(id) {
      const task = get(id);
      const time = now();
      const due = task.enabled ? occurrence(task, time, -1) : null;
      return execute(task, due > task.cursor ? due : null);
    },
    stop(id) {
      if (active?.id === id) active.controller.abort();
    },
    close() {
      closed = true;
      active?.controller.abort();
      listeners.clear();
    },
  };
}

module.exports = { EVERY_DAY, DEFAULT_TIME, createTaskStorage, createScheduledTasks };
