"use strict";

const { EVERY_DAY, DEFAULT_TIME } = require("./scheduled-tasks.js");
const { findIngestRepo } = require("./scheduled-runner.js");
const { renderChatMarkdown } = require("./chat-markdown.js");

const DAYS = [[1, "一"], [2, "二"], [3, "三"], [4, "四"], [5, "五"], [6, "六"], [0, "日"]];
const WEEKDAYS = [1, 2, 3, 4, 5];
const STATUS = { finished: "已结束", failed: "运行失败", running: "运行中", interrupted: "已中断" };
const dateTime = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

function repeatChoice(days) {
  if (days.length === EVERY_DAY.length) return "daily";
  if (days.length === WEEKDAYS.length && WEEKDAYS.every(day => days.includes(day))) return "weekdays";
  return "custom";
}

function cadence(task) {
  const choice = repeatChoice(task.days);
  const days = choice === "daily" ? "每天" : choice === "weekdays" ? "工作日" :
    DAYS.filter(([day]) => task.days.includes(day)).map(([, name]) => "周" + name).join("、");
  return `${days} ${task.time}`;
}

function nextRun(task) {
  if (!task.enabled) return "已暂停";
  if (task.pendingAt) return "等待补跑";
  if (task.nextRunAt) return "下次 " + dateTime.format(task.nextRunAt);
  return "未安排运行";
}

function openScheduledTasks(plugin, { Modal, Notice, setIcon, styleModal }, draft = "") {
  const scheduler = plugin.aiScheduledTasks;
  const modal = new Modal(plugin.app);
  styleModal(modal);
  modal.modalEl.addClass("pnx-schedules-modal");
  const content = modal.contentEl;
  let unsubscribe;
  let screen = "list";
  let selectedId;
  const reportError = error => new Notice(error.message || String(error));

  function button(el, label, action, { icon, iconOnly, cls, key } = {}) {
    const attrs = { type: "button" };
    if (iconOnly) Object.assign(attrs, { "aria-label": label, title: label });
    if (key) attrs["data-control"] = key;
    const control = el.createEl("button", { cls, attr: attrs });
    if (icon) setIcon(control.createSpan({ cls: "pnx-schedule-icon", attr: { "aria-hidden": "true" } }), icon);
    if (!iconOnly) control.createSpan({ text: label });
    control.addEventListener("click", action);
    return control;
  }

  function start(view, title) {
    screen = view;
    modal.setTitle(title);
    content.empty();
  }

  function focus(key) {
    [...content.querySelectorAll("[data-control]")].find(control => control.dataset.control === key)?.focus({ preventScroll: true });
  }

  function backToList() {
    renderList();
    focus(selectedId ? "task-" + selectedId : "new");
  }

  function taskState(el, task) {
    const run = task.lastRun;
    const status = task.running ? "running" : run?.status === "running" ? "interrupted" : run?.status;
    if (!status || !STATUS[status]) return;
    const label = el.createSpan({ cls: "pnx-schedule-status", attr: { "data-status": status } });
    label.createSpan({ cls: "pnx-schedule-dot", attr: { "aria-hidden": "true" } });
    label.createSpan({ text: STATUS[status] });
  }

  function runButton(el, task, busy, compact = false) {
    const label = task.running ? "停止运行" : "立即运行";
    const control = button(el, compact ? `${label}：${task.title}` : label, () => {
      if (task.running) {
        control.disabled = true;
        scheduler.stop(task.id);
      } else {
        scheduler.runNow(task.id).catch(reportError);
      }
    }, { icon: task.running ? "square" : "play", iconOnly: compact, cls: "pnx-schedule-run", key: "run-" + task.id });
    control.disabled = busy && !task.running;
    if (control.disabled) control.title = "另一项任务正在运行";
  }

  function renderList() {
    start("list", "定时任务");
    if (scheduler.unavailable) {
      content.createEl("p", { text: scheduler.unavailable, attr: { role: "alert" } });
      return;
    }
    const header = content.createDiv({ cls: "pnx-schedules-toolbar" });
    header.createSpan({ cls: "pnx-schedules-meta", text: "Obsidian 打开时，由本机 Codex 运行" });
    button(header, "新建任务", () => renderEditor(), { icon: "plus", cls: "mod-cta", key: "new" });

    const tasks = scheduler.list();
    if (!tasks.length) {
      const empty = content.createDiv({ cls: "pnx-schedules-empty" });
      setIcon(empty.createSpan({ attr: { "aria-hidden": "true" } }), "calendar-clock");
      empty.createEl("p", { text: "还没有定时任务" });
      empty.createEl("p", { cls: "pnx-schedules-meta", text: "定期检索新论文，或将符合条件的论文收录到当前库。" });
      return;
    }
    const busy = tasks.some(task => task.running);
    const list = content.createEl("ul", { cls: "pnx-schedules-list" });
    for (const task of tasks) {
      const row = list.createEl("li", { cls: "pnx-schedules-row" });
      const open = row.createEl("button", { cls: "pnx-schedule-open", attr: {
        type: "button", "data-control": "task-" + task.id,
      } });
      open.addEventListener("click", () => {
        selectedId = task.id;
        renderDetail();
        focus("back");
      });
      const text = open.createSpan({ cls: "pnx-schedule-text" });
      text.createSpan({ cls: "pnx-schedule-name", text: task.title });
      text.createSpan({ cls: "pnx-schedules-meta", text: `${cadence(task)} · ${task.ingest ? "自动收录" : "只读检索"}` });
      const timing = open.createSpan({ cls: "pnx-schedule-timing" });
      taskState(timing, task);
      timing.createSpan({ cls: "pnx-schedules-meta", text: nextRun(task) });
      runButton(row, task, busy, true);
    }
  }

  function renderDetail() {
    const tasks = scheduler.list();
    const task = tasks.find(item => item.id === selectedId);
    if (!task) return backToList();
    start("detail", "定时任务");
    const navigation = content.createDiv({ cls: "pnx-schedules-toolbar" });
    button(navigation, "全部任务", backToList, { icon: "arrow-left", cls: "pnx-schedule-quiet", key: "back" });
    const edit = button(navigation, "编辑任务", () => renderEditor(task), { icon: "pencil", key: "edit" });
    edit.disabled = task.running;

    const heading = content.createDiv({ cls: "pnx-schedule-detail-heading" });
    heading.createEl("h3", { text: task.title });
    heading.createEl("p", { cls: "pnx-schedules-meta", text: [cadence(task), task.ingest ? "自动收录" : "只读检索", nextRun(task)].join(" · ") });

    const report = content.createEl("section", { cls: "pnx-schedule-section" });
    const reportHeading = report.createDiv({ cls: "pnx-schedules-toolbar" });
    reportHeading.createEl("h4", { text: "最近一次运行" });
    taskState(reportHeading, task);
    const run = task.lastRun;
    if (run) report.createEl("p", { cls: "pnx-schedules-meta", text: dateTime.format(run.startedAt) });
    if (task.running) {
      report.createEl("p", { text: "Codex 正在处理任务。", attr: { role: "status" } });
    } else if (run?.text) {
      const body = report.createDiv({ cls: "pnx-schedule-report" });
      renderChatMarkdown(body, run.text, {});
      for (const link of body.querySelectorAll("a[href]")) {
        if (!/^https?:\/\//i.test(link.getAttribute("href"))) link.removeAttribute("href");
      }
    } else {
      report.createEl("p", { cls: "pnx-schedules-meta", text: run ? "暂时没有运行报告。" : "这项任务还没有运行过。" });
    }

    const instruction = content.createEl("details", { cls: "pnx-schedule-instruction" });
    instruction.createEl("summary", { text: "任务指令" });
    instruction.createEl("p", { text: task.prompt });
    const actions = content.createDiv({ cls: "pnx-schedule-footer" });
    if (!task.running) {
      button(actions, task.enabled ? "暂停" : "启用", () => {
        try { scheduler.toggle(task.id); } catch (error) { reportError(error); }
      }, { cls: "pnx-schedule-quiet", key: "toggle" });
      button(actions, "删除任务", () => renderDelete(task), { cls: "pnx-schedule-quiet", key: "delete" });
    }
    runButton(actions, task, tasks.some(item => item.running));
  }

  function returnToDetail(key = "edit") {
    renderDetail();
    focus(key);
  }

  function renderDelete(task) {
    start("delete", "删除定时任务");
    content.createEl("p", { text: `删除「${task.title}」和最近一次的结果？已收录的论文会保留。` });
    const actions = content.createDiv({ cls: "pnx-form-actions" });
    button(actions, "取消", () => returnToDetail("delete"), { key: "cancel" });
    button(actions, "删除任务", () => {
      try {
        scheduler.remove(task.id);
        selectedId = undefined;
        backToList();
      } catch (error) { reportError(error); }
    }, { cls: "mod-warning" });
    focus("cancel");
  }

  function renderEditor(task) {
    start("edit", task ? "编辑任务" : "新建任务");
    const form = content.createEl("form", { cls: "pnx-schedules-form" });
    function field(parent, label, tag, options) {
      const wrapper = parent.createEl("label", { cls: "pnx-schedule-field" });
      wrapper.createSpan({ text: label });
      return wrapper.createEl(tag, { ...options, attr: { ...options?.attr, "aria-label": label } });
    }
    function options(select, items) {
      for (const [value, text] of items) select.createEl("option", { attr: { value }, text });
    }
    const title = field(form, "任务名称", "input", { type: "text", attr: { required: "", maxlength: "100", placeholder: "例如：气候变化论文速递" } });
    title.value = task?.title || "";
    const prompt = field(form, "任务指令", "textarea", { attr: {
      required: "", maxlength: "12000", rows: "4", placeholder: "查找最近 24 小时发布的相关论文，并列出最值得读的几篇。",
    } });
    prompt.value = task?.prompt || draft;
    const when = form.createDiv({ cls: "pnx-schedule-when" });
    const repeat = field(when, "重复", "select");
    options(repeat, [["daily", "每天"], ["weekdays", "工作日"], ["custom", "自定义"]]);
    repeat.value = repeatChoice(task?.days || EVERY_DAY);
    const time = field(when, "运行时间（本地）", "input", { type: "time", attr: { required: "" } });
    time.value = task?.time || DEFAULT_TIME;
    const week = form.createEl("fieldset", { cls: "pnx-schedule-days" });
    week.createEl("legend", { text: "运行日" });
    const weekdays = DAYS.map(([day, name]) => {
      const label = week.createEl("label");
      const checkbox = label.createEl("input", { type: "checkbox", attr: { "aria-label": "星期" + name } });
      checkbox.checked = (task?.days || EVERY_DAY).includes(day);
      label.createSpan({ text: name });
      return { day, checkbox };
    });
    const updateRepeat = () => { week.hidden = repeat.value !== "custom"; };
    repeat.addEventListener("change", updateRepeat);
    updateRepeat();

    const mode = field(form, "执行方式", "select");
    options(mode, [["search", "只读检索"], ["ingest", "检索并收录到当前库"]]);
    mode.value = task?.ingest ? "ingest" : "search";
    const repo = field(form, "Pinakes 源码仓库路径", "input", { type: "text", attr: { placeholder: "/path/to/Pinakes" } });
    repo.value = task?.repo || findIngestRepo(plugin.app.vault.adapter.getBasePath?.());
    const permissions = form.createEl("p", { cls: "pnx-schedules-meta", text: "本机 Codex 可联网、运行命令并写入当前知识库。" });
    function updateMode() {
      const ingest = mode.value === "ingest";
      repo.parentElement.hidden = permissions.hidden = !ingest;
      repo.required = ingest;
    }
    mode.addEventListener("change", updateMode);
    updateMode();

    const errorMessage = form.createDiv({ cls: "pnx-schedule-error", attr: { role: "alert" } });
    const actions = form.createDiv({ cls: "pnx-schedule-footer" });
    const enable = actions.createEl("label", { cls: "pnx-schedule-enable" });
    const enabled = enable.createEl("input", { type: "checkbox" });
    enabled.checked = task?.enabled ?? true;
    enable.createSpan({ text: "启用定时运行" });
    button(actions, "取消", () => task ? returnToDetail() : backToList());
    actions.createEl("button", { text: task ? "保存修改" : "创建任务", cls: "mod-cta", attr: { type: "submit" } });
    form.addEventListener("submit", event => {
      event.preventDefault();
      try {
        const days = repeat.value === "daily" ? EVERY_DAY : repeat.value === "weekdays" ? WEEKDAYS :
          weekdays.filter(item => item.checkbox.checked).map(item => item.day);
        const saved = scheduler.save({
          title: title.value, prompt: prompt.value, time: time.value, ingest: mode.value === "ingest",
          repo: repo.value, enabled: enabled.checked, days,
        }, task?.id);
        selectedId = saved.id;
        if (task) returnToDetail();
        else {
          draft = "";
          backToList();
        }
      } catch (error) { errorMessage.setText(error.message); }
    });
    title.focus();
  }

  modal.onOpen = () => {
    unsubscribe = scheduler.subscribe(() => {
      if (screen !== "list" && screen !== "detail") return;
      const key = content.ownerDocument.activeElement?.dataset.control;
      const instructionOpen = content.querySelector(".pnx-schedule-instruction")?.open;
      if (screen === "list") renderList();
      else {
        renderDetail();
        const instruction = content.querySelector(".pnx-schedule-instruction");
        if (instruction && instructionOpen) instruction.open = true;
      }
      if (key) focus(key);
    });
    renderList();
  };
  modal.onClose = () => { unsubscribe?.(); content.empty(); };
  modal.open();
  return modal;
}

module.exports = { openScheduledTasks };
