"use strict";
const fs = require("fs");
const io = fs.promises;
const path = require("path");
const { randomUUID } = require("crypto");
const { DEFAULT_SCHEMA, kindOfPath, parseFrontmatter } = require("./core");
const { stateOf, difference, localDay, sha256 } = require("./paper-activity");
const { intakeHistory, mergeDesktop, reconcile } = require("./intake-history");
const limit = 8 * 1024 ** 2;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const emptyDay = () => ({ added: 0, status: 0, edited: 0, ids: [] });

async function read(file, max = limit) {
  try {
    if ((await io.realpath(file)) !== file) throw Error("不读取链接文件");
    const stat = await io.stat(file);
    if (!stat.isFile() || stat.size > max) throw Error("研究足迹文件异常");
    return await io.readFile(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return "";
    throw e;
  }
}

async function revision(root) {
  const git = path.join(root, ".git");
  const head = (await read(path.join(git, "HEAD"), 4096)).trim();
  const ref = head.match(/^ref: (refs\/heads\/[\w./-]+)$/)?.[1];
  if (!ref || ref.includes("..")) return head;
  return (await read(path.join(git, ref), 4096)).trim() || head;
}

// Scan only paper notes. The cache holds fingerprints, never text or titles.
async function inventory(
  root,
  prior,
  schema,
  paths,
  incoming,
  skip,
  pending,
  changes,
) {
  const files = changes ? { ...prior } : {},
    skipDirs = new Set(schema.scan?.skip_dirs || []);
  const queue = [];
  async function visit(dir) {
    const base = path.join(root, dir);
    if ((await io.realpath(base)) !== base) return;
    for (const entry of await io.readdir(base, { withFileTypes: true })) {
      if (
        entry.name.startsWith(".") ||
        entry.isSymbolicLink() ||
        skipDirs.has(entry.name)
      )
        continue;
      const id = dir + "/" + entry.name;
      if (entry.isDirectory()) await visit(id);
      else if (
        entry.isFile() &&
        /\.md$/i.test(id) &&
        !entry.name.startsWith("【索引】")
      )
        queue.push(id);
    }
  }
  try {
    if (changes) queue.push(...changes);
    else await visit("papers");
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  let parsed = 0;
  async function inspect(id) {
    const name = sha256(id.normalize("NFC")),
      old = prior[name],
      file = path.join(root, id);
    if (
      !id.startsWith("papers/") ||
      path.normalize(id) !== id ||
      id
        .split("/")
        .some((part) => part.startsWith(".") || skipDirs.has(part)) ||
      path.basename(id).startsWith("【索引】")
    )
      return;
    delete files[name];
    if (pending.has(id)) {
      if (old) files[name] = old;
      return;
    }
    try {
      const stat = await io.lstat(file);
      if (!stat.isFile() || stat.size > limit) return;
      const signature = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(
        "/",
      );
      let row = old;
      if (!old || old.signature !== signature) {
        const text = await read(file);
        if (!text.trim()) {
          if (old) files[name] = old;
          return;
        }
        const fm = parseFrontmatter(text);
        if ((fm.kind || kindOfPath(schema, id)) !== "paper") return;
        const synced =
          incoming[name] && incoming[name] === sha256(text)
            ? incoming[name]
            : undefined;
        if (synced) skip.add(name);
        parsed++;
        const state = stateOf(text, fm, id);
        const identity = fm.doi || fm.slug || fm.title || state.body;
        state.reading = sha256(
          JSON.stringify([state.reading, state.importance]),
        );
        delete state.importance;
        row = {
          signature,
          synced,
          mtime: stat.mtimeMs,
          ...state,
          alias: identity
            ? sha256(String(identity).trim().toLowerCase())
            : name,
        };
      }
      files[name] = row;
      paths.set(id, row.key);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  for (let i = 0; i < queue.length; i += 24)
    await Promise.all(queue.slice(i, i + 24).map(inspect));
  return {
    files: Object.fromEntries(
      Object.keys(files)
        .sort()
        .map((name) => [name, files[name]]),
    ),
    parsed,
  };
}

function compareIndex(previous, files, head, now, skip) {
  const added = previous?.added || {},
    days = previous?.days || {};
  const seen = new Set(previous?.seen || []);
  const prior = previous?.files || {};
  const known = new Map(),
    moved = new Map();
  for (const [name, row] of Object.entries(prior)) {
    known.set(row.key, row);
    if (!files[name]) moved.set(row.alias, row);
  }
  const changedHead = previous && head && head !== previous.head;
  const changes = [];
  for (const [name, row] of Object.entries(files)) {
    const existed = seen.has(row.key);
    seen.add(row.key);
    if (row === prior[name]) continue;
    const before = prior[name] || known.get(row.key) || moved.get(row.alias);
    if (before && before.key !== row.key && added[before.key]) {
      added[row.key] = added[before.key];
      delete added[before.key];
    }
    if (!previous || skip.has(name) || changedHead) continue;
    const type = difference(before, row);
    if (!type || (type === "added" && (existed || added[row.key]))) continue;
    const day = localDay(new Date(Math.min(now, row.mtime || now)));
    changes.push({ type, key: row.key, day });
  }
  for (const { type, key, day } of changes) {
    if (type === "added") added[key] = day;
    else {
      const counts = (days[day] ||= { edited: 0, status: 0 });
      counts[type]++;
    }
  }
  return { version: 1, head, files, added, days, seen: [...seen] };
}

// Two processes can observe one save. Serialize the read/diff/replace cycle.
// Only the lock owner removes its lock. A crashed writer leaves the last index intact.
async function transaction(file, task) {
  const lock = file + ".lock";
  const token = process.pid + "-" + randomUUID();
  for (let i = 0; i < 100; i++) {
    try {
      await io.writeFile(lock, token, { flag: "wx", mode: 0o600 });
      break;
    } catch (e) {
      if (e.code !== "EEXIST" || i === 99) throw e;
      const owner = await read(lock, 128);
      if (
        !owner &&
        Date.now() -
          (await io.stat(lock).catch(() => ({ mtimeMs: Date.now() }))).mtimeMs >
          60000
      )
        await io.unlink(lock).catch(() => {});
      if (/^\d+-/.test(owner)) {
        try {
          process.kill(Number(owner.split("-")[0]), 0);
        } catch (error) {
          if (error.code === "ESRCH" && (await read(lock, 128)) === owner)
            await io.unlink(lock).catch(() => {});
        }
      }
      await wait(50);
    }
  }
  try {
    const original = await read(file, 32 * 1024 ** 2);
    const prior = original ? JSON.parse(original) : null;
    if (
      original &&
      (prior?.version !== 1 || !prior.files || !prior.days || !prior.added)
    )
      throw Error("足迹索引异常，已保留原文件");
    const next = await task(prior);
    const value = JSON.stringify(next);
    if (value !== original) {
      const tmp = file + "." + token;
      try {
        await io.writeFile(tmp, value, { mode: 0o600, flag: "wx" });
        await io.rename(tmp, file);
      } finally {
        await io.unlink(tmp).catch(() => {});
      }
    }
    return next;
  } finally {
    if ((await read(lock, 128)) === token) await io.unlink(lock);
  }
}

async function summary(root, dir, paths, ledger, index, today) {
  const history = intakeHistory(
    await read(path.join(root, "log.md")),
    index?.seen || paths.values(),
    today,
  );
  const base = path.join(dir, "activity.json");
  if (!ledger) {
    const raw = await read(base);
    ledger = raw ? JSON.parse(raw) : { startedOn: today, days: {} };
  }
  const view = JSON.parse(JSON.stringify(ledger));
  const days = (view.days ||= {});
  mergeDesktop(history, await read(base + ".desktop"), today);
  if (index) {
    mergeDesktop(history, JSON.stringify(index.added), today);
    for (const [day, counts] of Object.entries(index.days)) {
      const row = (days[day] ||= emptyDay());
      for (const key of ["edited", "status"])
        row[key] = (row[key] || 0) + counts[key];
    }
  }
  reconcile(days, history);
  const activity = [];
  for (const [date, day] of Object.entries(days)) {
    if (!/^\d{4}-\d\d-\d\d$/.test(date)) continue;
    if (date < view.startedOn) view.startedOn = date;
    for (const [key, type] of Object.entries({
      added: "add",
      status: "reading",
      edited: "edit",
    })) {
      if (Number.isSafeInteger(day?.[key]) && day[key] > 0)
        activity.push({ date, type, count: day[key] });
    }
  }
  return {
    view,
    activity,
    loggedPapers: [...paths]
      .filter(([, key]) => history.has(key))
      .map(([id]) => id)
      .sort(),
  };
}

function tracker(
  root,
  {
    configDir = ".obsidian",
    fallback,
    schema = DEFAULT_SCHEMA,
    now = () => new Date(),
  } = {},
) {
  const dir = path.join(root, configDir, "plugins/pinakes-explorer");
  let currentPaths;
  async function scan(ledger, changes) {
    let store = dir;
    if (!fs.existsSync(dir) && fallback) {
      store = fallback;
      await io.mkdir(store, { recursive: true });
    }
    if ((await io.realpath(store)) !== store)
      throw Error("足迹目录不能是符号链接");
    let paths;
    const stamp = now();
    let parsed, incremental;
    let downloads;
    const index = await transaction(
      path.join(store, "activity.json.index"),
      async (prior) => {
        const skip = new Set(),
          pending = new Set();
        downloads = await read(path.join(store, "activity.json.sync"));
        const incoming = downloads ? JSON.parse(downloads) : {};
        for (const journal of [
          path.join(dir, "operations.json"),
          fallback &&
            path.join(fallback, "reading-backups/catalog/operations.json"),
        ]) {
          if (!journal) continue;
          const content = await read(journal);
          if (content)
            for (const op of JSON.parse(content).operations || []) {
              if (op.kind === "import") pending.add(op.notePath);
            }
        }
        const head = await revision(root);
        const partial =
          changes &&
          currentPaths &&
          prior &&
          prior.head === head &&
          !downloads &&
          !pending.size;
        incremental = Boolean(partial);
        paths = partial ? new Map(currentPaths) : new Map();
        if (partial) {
          const changed = new Set(changes.map((id) => id.normalize("NFC")));
          for (const id of paths.keys())
            if (changed.has(id.normalize("NFC"))) paths.delete(id);
        }
        const result = await inventory(
          root,
          prior?.files || {},
          schema,
          paths,
          incoming,
          skip,
          pending,
          partial ? changes : null,
        );
        parsed = result.parsed;
        return compareIndex(prior, result.files, head, stamp.getTime(), skip);
      },
    );
    currentPaths = paths;
    for (const [id, key] of paths)
      if (index.files[sha256(id.normalize("NFC"))]?.key !== key)
        paths.delete(id);
    if (downloads) {
      const pending = JSON.parse(downloads);
      const file = path.join(store, "activity.json.sync");
      if (
        Object.keys(pending).every(
          (key) => index.files[key]?.synced === pending[key],
        ) &&
        (await read(file)) === downloads
      )
        await io.unlink(file).catch(() => {});
    }
    return {
      parsed,
      incremental,
      fingerprint: sha256(
        JSON.stringify(
          Object.entries(index.files).map(([key, row]) => [key, row.signature]),
        ),
      ),
      ...(await summary(root, dir, paths, ledger, index, localDay(stamp))),
    };
  }
  return { scan };
}
// A missing or ambiguous path invalidates the whole batch. Both clients
// inspect the final state once, even for atomic replacement and rename pairs.
function changeQueue() {
  let full = false;
  const paths = new Set();
  return {
    add(id) {
      if (id === "log.md" || id?.startsWith(".obsidian/")) return;
      if (
        typeof id !== "string" ||
        !id.startsWith("papers/") ||
        !/\.md$/i.test(id) ||
        id
          .split("/")
          .some((part) => !part || part.startsWith(".") || part.includes("\\"))
      ) {
        full = true;
      } else paths.add(id);
    },
    take() {
      const result = full ? undefined : [...paths];
      full = false;
      paths.clear();
      return result;
    },
  };
}
module.exports = { tracker, summary, changeQueue };
