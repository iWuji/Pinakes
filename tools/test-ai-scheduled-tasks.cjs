"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createScheduledTasks, createTaskStorage, EVERY_DAY } = require("../src/ai/scheduled-tasks.js");
const { runScheduledTask, findIngestRepo } = require("../src/ai/scheduled-runner.js");

const at = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const schedule = { title: "每日论文", prompt: "检索主题的新论文", time: "09:00", enabled: true, days: EVERY_DAY };

function setup({ initial = at(7, 8), run, storage } = {}) {
  let time = initial;
  let snapshot = [];
  const runs = [];
  const errors = [];
  const dependencies = {
    now: () => time,
    storage: storage || {
      read: () => structuredClone(snapshot),
      write: next => { snapshot = structuredClone(next); },
    },
    run: (task, execution) => {
      runs.push({ task, ...execution });
      return run ? run(task, execution) : "运行结果";
    },
    onError: message => errors.push(message),
  };
  return {
    tasks: createScheduledTasks(dependencies), restart: () => createScheduledTasks(dependencies),
    time: value => { time = value; }, runs, errors,
  };
}

test("local schedule, persistence and catch-up run only the most recent occurrence", async () => {
  const fixture = setup();
  fixture.tasks.save(schedule);
  assert.equal(fixture.tasks.list()[0].nextRunAt, at(7, 9));
  await fixture.tasks.tick();
  assert.equal(fixture.runs.length, 0);
  fixture.tasks.close();
  fixture.time(at(9, 10));
  const tasks = fixture.restart();
  assert.equal(tasks.list()[0].pendingAt, at(9, 9));
  await tasks.tick();
  await tasks.tick();
  assert.equal(fixture.runs.length, 1);
  assert.equal(fixture.runs[0].scheduledFor, at(9, 9));
  assert.equal(tasks.list()[0].lastRun.text, "运行结果");
  assert.equal(tasks.list()[0].nextRunAt, at(10, 9));
});

test("updates, weekday recurrence, pause, resume and deletion survive reload", async () => {
  const fixture = setup();
  const task = fixture.tasks.save({ ...schedule, days: [1, 5] });
  fixture.tasks.save({ ...task, title: "周一和周五", time: "10:30" }, task.id);
  fixture.time(at(7, 10, 30));
  await fixture.tasks.tick();
  assert.equal(fixture.runs[0].task.title, "周一和周五");
  assert.equal(fixture.tasks.list()[0].nextRunAt, at(11, 10, 30));
  fixture.tasks.toggle(task.id);
  fixture.time(at(14, 12));
  const reloaded = fixture.restart();
  await reloaded.tick();
  assert.equal(fixture.runs.length, 1);
  reloaded.toggle(task.id);
  await reloaded.tick();
  assert.equal(fixture.runs.length, 1);
  assert.equal(reloaded.list()[0].nextRunAt, at(18, 10, 30));
  reloaded.remove(task.id);
  assert.deepEqual(fixture.restart().list(), []);
});

test("ticks serialize, manual run of a pending task consumes that occurrence, and stop ends the run", async () => {
  const fixture = setup({
    run: (_task, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
    }),
  });
  const first = fixture.tasks.save(schedule);
  const second = fixture.tasks.save({ ...schedule, title: "第二项" });
  fixture.time(at(7, 10));
  const running = fixture.tasks.runNow(first.id);
  await fixture.tasks.tick();
  await assert.rejects(fixture.tasks.runNow(second.id), /已有定时任务/);
  assert.throws(() => fixture.tasks.remove(first.id), /正在|当前运行/);
  assert.equal(fixture.runs.length, 1);
  fixture.tasks.stop(first.id);
  await running;
  assert.equal(fixture.tasks.list()[0].lastRun.status, "interrupted");
  assert.equal(fixture.tasks.list()[0].pendingAt, null);
  const next = fixture.tasks.tick();
  assert.equal(fixture.runs[1].task.id, second.id);
  fixture.tasks.stop(second.id);
  await next;
});

test("a shutdown marks the previous run interrupted and does not auto-repeat it", async () => {
  const fixture = setup({
    run: (_task, { signal }) => new Promise(resolve => signal.addEventListener("abort", resolve, { once: true })),
  });
  fixture.tasks.save(schedule);
  fixture.time(at(7, 9));
  const running = fixture.tasks.tick();
  fixture.tasks.close();
  await running;
  const restored = fixture.restart();
  assert.equal(restored.list()[0].lastRun.status, "interrupted");
  await restored.tick();
  assert.equal(fixture.runs.length, 1);
});

test("failed persistence keeps a due task from launching, and failures replace the last result", async () => {
  let rejectWrites = false;
  const fixture = setup({
    storage: { read: () => [], write: () => { if (rejectWrites) throw new Error("磁盘不可写"); } },
    run: () => { throw new Error("Codex unavailable"); },
  });
  fixture.tasks.save(schedule);
  fixture.time(at(7, 9));
  rejectWrites = true;
  await fixture.tasks.tick();
  await fixture.tasks.tick();
  assert.equal(fixture.runs.length, 0);
  assert.equal(fixture.errors.length, 1);
  rejectWrites = false;
  await fixture.tasks.tick();
  assert.equal(fixture.runs.length, 1);
  const result = fixture.tasks.list()[0].lastRun;
  assert.equal(result.status, "failed");
  assert.equal(result.text, "Codex unavailable");
});

test("task storage persists independently of chat data and ingest requires a real source repository", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pinakes-ai-scheduled-tasks-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const storage = createTaskStorage({ adapter: { getFullPath: file => path.join(root, file) } });
  const fixture = setup({ storage });
  const task = fixture.tasks.save(schedule);
  assert.equal(fixture.restart().list()[0].id, task.id);
  assert.throws(() => fixture.tasks.save({ ...schedule, ingest: true }), /源码仓库/);
  const controller = new AbortController();
  const execution = { settings: {}, vaultPath: root, signal: controller.signal, startedAt: at(7, 9) };
  await assert.rejects(() => runScheduledTask({ ...task, ingest: true, repo: root }, execution), /找不到/);

  const repo = path.resolve(__dirname, "..");
  assert.equal(findIngestRepo(path.join(repo, "wiki")), repo);
  let closed = false;
  const text = await runScheduledTask({ ...task, ingest: true, repo }, { ...execution, createClient: options => {
    assert.equal(options.fullAccessCwd, undefined);
    assert.equal(options.scheduledTask.cwd, root);
    assert.equal(options.scheduledTask.ingest, true);
    return {
      ask: async prompt => {
        assert.ok(prompt.includes("docs/ingest-prompt.md"));
        assert.ok(prompt.includes(root));
        return { text: "完成" };
      },
      close: () => { closed = true; },
    };
  } });
  assert.equal(text, "完成");
  assert.equal(closed, true);
});
