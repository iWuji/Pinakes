"use strict";

const { createHash, randomUUID } = require("crypto");
const { execFile } = require("child_process");
const fs = require("fs/promises");
const os = require("os");
const { isAbsolute, dirname: parentDirectory, join: joinPath } = require("path");
const {
  sha256,
  createZipWriter,
  openZipReader,
  isPortableVaultPath,
  SELF_CONTAINED_AI_GUIDE,
} = require("./library-bundle.js");
const hash = (value) => createHash("sha256").update(typeof value === "string" ? value : Buffer.from(value)).digest("hex");
const dirname = (path) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
// One research library is one repository. Per-machine state and PDF originals
// (large, immutable, and synced by a file-sync tool) stay out of it.
const LIBRARY_GITIGNORE = [
  "# Obsidian 工作区和本机插件状态，不属于论文库内容",
  ".obsidian/workspace.json",
  ".obsidian/workspace-mobile.json",
  ".trash/",
  ".DS_Store",
  ".obsidian/plugins/*/data.json",
  ".obsidian/plugins/*/data.json.bak",
  ".obsidian/plugins/*/operations.json*",
  ".obsidian/plugins/*/backups/",
  ".obsidian/plugins/pinakes-explorer/activity.json*",
  "# PDF 原文体积大且不会改动，用文件同步工具同步；要纳入 git 时删除下一行",
  "papers/**/*.pdf",
  "",
].join("\n");
// Only portable note files and the library schema are managed by this action.
const libraryPathspecs = [
  ":(top,glob,icase)**/*.md",
  ":(top,literal).gitignore",
  ":(top,literal)_schema/kinds.yml",
  ":(top,literal)_schema/fields.yml",
  ":(top,literal)_schema/.compiled.json",
  ":(top,glob,exclude)**/.*/**",
  ":(top,glob,exclude,icase)**/node_modules/**",
  ":(top,glob,exclude,icase)**/raw/**",
  ":(top,glob,exclude,icase)**/backups/**",
];
const gitStatusArgs = ["--no-optional-locks", "status", "--porcelain=v1", "-z", "-b", "--no-renames", "--untracked-files=all"];
const literalPaths = (files) => files.map(({ path }) => ":(top,literal)" + path);
const redactUrl = (value) => String(value || "").replace(/([a-z][a-z0-9+.-]*:\/\/)([^@\s/]+)@/gi, "$1***@");
function gitEnv() {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" };
  if (process.platform !== "win32") {
    const existing = (env.PATH || "").split(":").filter(Boolean);
    for (const dir of ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]) {
      if (!existing.includes(dir)) existing.push(dir);
    }
    env.PATH = existing.join(":");
  }
  return env;
}
function gitErrorHint(message) {
  const text = String(message || "");
  if (/Authentication failed|could not read Username|Terminal prompts disabled|Permission denied \(publickey\)|Repository not found/i.test(text))
    return "请检查 SSH 密钥、Git 凭据或远程仓库权限。";
  if (/Could not resolve host|Failed to connect|Connection timed out|Couldn't connect|Operation timed out|unable to access|timed out/i.test(text))
    return "请检查网络连接或代理设置。";
  if (/non-fast-forward|fetch first|Updates were rejected/i.test(text))
    return "远程已有更新，请先点击「同步」拉取远程改动后再推送。";
  if (/cannot pull with rebase|You have unstaged changes|Please commit or stash them/i.test(text))
    return "仓库中有同步范围之外的未提交改动，请先在终端处理后再拉取。";
  return "";
}
const runGit = (args, cwd) => new Promise((resolve, reject) => {
  const network = /^(fetch|pull|push|ls-remote)$/.test(args[0] || "");
  execFile("git", args, { cwd, env: gitEnv(), maxBuffer: 16 << 20, timeout: network ? 60000 : 20000 }, (error, stdout, stderr) => {
    if (!error) return resolve(stdout);
    const timedOut = error.killed && error.signal === "SIGTERM" || error.code === "ETIMEDOUT";
    const failure = new Error(timedOut ? "Git 操作超时，请检查网络连接或代理设置。" : redactUrl((stderr || error.message || "").trim()));
    failure.code = timedOut ? "ETIMEDOUT" : error.code;
    reject(failure);
  });
});

/** File operations and their recovery records. No view, DOM, or graph simulation. */
function createLibraryService({ app, plugin, model, run = runGit }) {
  const vault = app.vault;
  const journalPath = `${vault.configDir || ".obsidian"}/plugins/pinakes-explorer/operations.json`;
  let queue = Promise.resolve();
  const serial = (task) => {
    const result = queue.then(task);
    queue = result.catch(() => {});
    return result;
  };
  const fileAt = (path) => vault.getAbstractFileByPath(path);
  const requireNote = (path) => {
    const file = fileAt(path);
    if (!file || !path.endsWith(".md") || file.children) throw new Error(`找不到笔记：${path}`);
    return file;
  };
  async function mkdir(path, adapter = false) {
    if (!path) return;
    if (adapter) {
      if (await vault.adapter.exists(path)) return;
      await mkdir(dirname(path), true);
      await vault.adapter.mkdir(path);
    } else {
      const existing = fileAt(path);
      if (existing) {
        if (!existing.children && existing.extension) throw new Error(`这个位置已有文件：${path}`);
        return;
      }
      await mkdir(dirname(path));
      try { await vault.createFolder(path); }
      catch (error) { if (!fileAt(path)) throw error; }
    }
  }
  async function readJournal() {
    if (!(await vault.adapter.exists(journalPath))) return [];
    const parse = (text) => {
      const data = JSON.parse(text);
      if (data.version !== 1 || !Array.isArray(data.operations)) throw new Error("invalid journal");
      return data.operations;
    };
    try { return parse(await vault.adapter.read(journalPath)); }
    catch (error) {
      if (await vault.adapter.exists(journalPath + ".bak")) {
        try { return parse(await vault.adapter.read(journalPath + ".bak")); } catch (_) { /* Preserve both files. */ }
      }
      throw new Error("操作记录无法读取，请保留 operations.json 和 .bak 备份，再检查它们。" );
    }
  }
  async function storeJournal(operations) {
    await mkdir(dirname(journalPath), true);
    // Keep a last-good backup before replacing the record file.
    if (await vault.adapter.exists(journalPath)) {
      const current = await vault.adapter.read(journalPath);
      try {
        const data = JSON.parse(current);
        if (data.version === 1 && Array.isArray(data.operations)) await vault.adapter.write(journalPath + ".bak", current);
      }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    }
    await vault.adapter.write(journalPath, JSON.stringify({ version: 1, operations }, null, 2));
  }
  async function saveOperation(operation) {
    const operations = await readJournal();
    const at = operations.findIndex((o) => o.id === operation.id);
    if (at >= 0) operations[at] = operation; else operations.push(operation);
    await storeJournal(operations);
  }
  async function finishOperation(id) {
    await storeJournal((await readJournal()).filter((o) => o.id !== id));
  }
  async function schema() {
    if (!(await vault.adapter.exists("_schema/.compiled.json"))) return model.DEFAULT_SCHEMA;
    try { return JSON.parse(await vault.adapter.read("_schema/.compiled.json")); }
    catch (error) { throw new Error("实体配置无法读取，请检查 _schema/.compiled.json。" ); }
  }
  async function snapshot({ hierarchy = true } = {}) {
    const sc = await schema();
    const scan = sc.scan || model.DEFAULT_SCHEMA.scan;
    const files = vault.getMarkdownFiles().filter((f) =>
      !f.path.split("/").some((s) => (scan.skip_dirs || []).includes(s)) &&
      !(scan.skip_files || []).includes(f.basename));
    const readNote = typeof vault.cachedRead === "function" ? (f) => vault.cachedRead(f) : (f) => vault.read(f);
    const records = [];
    const BATCH = 32;
    for (let i = 0; i < files.length; i += BATCH) {
      const chunk = await Promise.all(files.slice(i, i + BATCH).map(async (f) => ({
        path: f.path, basename: f.basename, content: await readNote(f),
      })));
      for (const rec of chunk) records.push(rec);
    }
    let rootNote = plugin.settings.rootNote || "【索引】研究总览.md";
    if (!records.some((r) => r.path === rootNote)) {
      const root = records.find((r) => !r.path.includes("/") && /^【索引】/.test(r.basename));
      if (root) rootNote = root.path;
    }
    const index = model.buildWikiIndex(records, { schema: sc, rootNote: hierarchy ? rootNote : "\0" });
    return { schema: sc, records, index };
  }
  const paperRoot = (sc) => Object.values(sc.kinds || {}).find((s) => s.member_kind === "paper" && s.root_dir)?.root_dir || "papers";
  const indexName = (name) => `【索引】${name}`;
  const overviewPath = "【索引】研究总览.md";
  const absolutePath = (value) => typeof value === "string" && !/[\x00-\x1f\x7f]/.test(value) && isAbsolute(value);
  function localVaultPath() {
    const path = vault.adapter.getBasePath?.();
    return absolutePath(path) ? path : null;
  }
  // Reads the file system only. "nested" means the library sits inside another repository.
  async function gitState() {
    const base = localVaultPath();
    if (!base) return { status: "unknown", root: "" };
    for (let dir = base; ; dir = parentDirectory(dir)) {
      if (await fs.access(joinPath(dir, ".git")).then(() => true, () => false))
        return { status: dir === base ? "independent" : "nested", root: dir };
      if (parentDirectory(dir) === dir) return { status: "none", root: "" };
    }
  }
  async function initGit() {
    return serial(async () => {
      const base = localVaultPath();
      if (!base) throw new Error("无法确认当前 vault 的本地绝对路径。");
      const state = await gitState();
      if (state.status === "independent") throw new Error("当前库已经是独立 git 仓库。");
      let stage = "";
      try {
        await run(["init"], base);
        stage = ".gitignore";
        await ensureGitignore();
        stage = "首次提交";
        const { files } = await readGitChanges(base);
        if (!files.length) throw new Error("没有可提交的论文库文件，请检查 .gitignore。");
        await run(["add", "-A", "--", ...literalPaths(files)], base);
        await run(["commit", "-m", "初始化论文库"], base);
      } catch (error) {
        if (!stage) {
          const reason = error.code === "ENOENT" ? "没有找到 git 命令，请先安装 git。" : error.message;
          throw new Error(`未初始化 git 仓库，没有修改任何文件：${reason}`);
        }
        const hint = /user\.name|user\.email|identity|\bident\b/i.test(error.message) ? "请先设置 git 的 user.name 和 user.email。" : "";
        const reason = error.message.trim().replace(/\s*\n+\s*/g, " ");
        throw new Error(`已初始化 git 仓库，但${stage}未完成：${reason} ${hint}请核对文件后，在论文库窗口重新提交。`);
      }
      return state;
    });
  }
  // Keep what the user wrote and add only the rules that are missing, so an
  // existing file cannot cause private state or PDFs to land in the first commit.
  async function ensureGitignore() {
    const existing = await vault.adapter.exists(".gitignore") ? await vault.adapter.read(".gitignore") : "";
    const present = new Set(existing.split(/\r?\n/).map((line) => line.trim()));
    const missing = LIBRARY_GITIGNORE.split("\n").filter((line) => line && !line.startsWith("#") && !present.has(line));
    if (!missing.length) return 0;
    const text = existing ? existing.replace(/\s*$/, "\n") : "";
    await vault.adapter.write(".gitignore", text + (existing ? "# Pinakes：本机状态与 PDF 原文\n" : "") + missing.join("\n") + "\n");
    return missing.length;
  }
  async function readGitChanges(base) {
    const records = (await run([...gitStatusArgs, "--", ...libraryPathspecs], base)).split("\0");
    const header = records.shift() || "";
    const files = records.filter(Boolean).map(line => ({ status: line.slice(0, 2), path: line.slice(3) }));
    return { header, files };
  }
  async function gitInProgress(base) {
    for (const [marker, label] of [["rebase-merge", "rebase"], ["rebase-apply", "rebase"], ["MERGE_HEAD", "merge"], ["CHERRY_PICK_HEAD", "cherry-pick"]]) {
      if (await fs.access(joinPath(base, ".git", marker)).then(() => true, () => false)) return label;
    }
    return "";
  }
  // Read-only: what a sync would commit, pull and push.
  async function syncPreview() {
    const base = localVaultPath();
    const state = await gitState();
    const result = { status: state.status, root: state.root, branch: "", files: [], changed: 0, ahead: 0, behind: 0, remote: "", upstream: false, unborn: false, inProgress: "" };
    if (state.status !== "independent") return result;
    const { header, files } = await readGitChanges(base);
    result.files = files;
    result.changed = result.files.length;
    result.unborn = /^## (?:No commits yet on |Initial commit on )/.test(header);
    result.branch = header.replace(/^## (?:No commits yet on |Initial commit on )?/, "").replace(/\.\.\..*$/, "").trim();
    result.detached = result.branch === "HEAD (no branch)";
    result.inProgress = await gitInProgress(base);
    result.conflicted = !!result.inProgress || result.files.some(({ status }) => /^(DD|AU|UD|UA|DU|AA|UU)$/.test(status));
    result.upstream = /\.\.\./.test(header);
    result.ahead = Number((/\[.*?\bahead (\d+)/.exec(header) || [])[1] || 0);
    result.behind = Number((/\[.*?\bbehind (\d+)/.exec(header) || [])[1] || 0);
    const remotes = (await run(["remote"], base)).split("\n").map((name) => name.trim()).filter(Boolean);
    const tracking = /\.\.\.([^ ]+)/.exec(header)?.[1] || "";
    result.remote = result.upstream
      ? remotes.find(name => tracking === name + "/" + result.branch) || ""
      : remotes.length === 1 ? remotes[0] : "";
    result.remoteBlocked = remotes.length > 0 && !result.remote;
    result.upstreamGone = /\[gone\]$/.test(header);
    return result;
  }
  // Read-only supplementary details for UI display (remote URL + recent commits).
  async function syncDetails(preview = null) {
    const base = localVaultPath();
    const info = preview || await syncPreview();
    if (info.status !== "independent" || !base) return { remoteUrl: "", commits: [] };
    let remoteUrl = "";
    if (info.remote) {
      try { remoteUrl = redactUrl((await run(["remote", "get-url", info.remote], base)).trim()); }
      catch (_) { remoteUrl = ""; }
    }
    let commits = [];
    if (!info.unborn) {
      try {
        const raw = await run(["log", "-n", "5", "--format=%h%x1f%cs%x1f%s"], base);
        commits = raw.split("\n").filter(Boolean).map((line) => {
          const [hash, date, ...rest] = line.split("\x1f");
          return { hash: hash || "", date: date || "", message: rest.join("\x1f") || "" };
        }).filter((entry) => entry.hash);
      } catch (_) { commits = []; }
    }
    return { remoteUrl, commits };
  }
  async function fetchRemote() {
    return serial(async () => {
      const base = localVaultPath();
      if (!base) throw new Error("无法确认当前 vault 的本地绝对路径。");
      const before = await syncPreview();
      if (before.status !== "independent")
        throw new Error(before.status === "nested" ? "当前库没有自己的 git 仓库，请先初始化。" : "当前库还没有 git 仓库，请先初始化。");
      if (!before.remote) throw new Error("还没有配置远程仓库，请先设置远程地址。");
      try { await run(["fetch", "--prune", before.remote], base); }
      catch (error) {
        const detail = redactUrl(String(error.message || "").trim());
        const hint = gitErrorHint(detail);
        throw new Error(`检查远程失败：${detail}${hint ? "。" + hint : ""}`);
      }
      return syncPreview();
    });
  }
  async function setRemote(rawUrl) {
    return serial(async () => {
      const base = localVaultPath();
      if (!base) throw new Error("无法确认当前 vault 的本地绝对路径。");
      const state = await gitState();
      if (state.status !== "independent")
        throw new Error(state.status === "nested" ? "当前库没有自己的 git 仓库，请先初始化。" : "当前库还没有 git 仓库，请先初始化。");
      const url = String(rawUrl || "").trim();
      if (!url) throw new Error("请输入远程仓库地址。");
      if (/[\s\x00-\x1f\x7f]/.test(url) || url.startsWith("-"))
        throw new Error("远程仓库地址格式不正确，请检查是否有多余空格或非法字符。");
      const valid = /^(?:https?:\/\/|ssh:\/\/|git:\/\/|file:\/\/|[^:@/\s]+@[^:/\s]+:.+)/i.test(url) || isAbsolute(url);
      if (!valid) throw new Error("请输入完整的 Git 远程地址（如 https://... 或 git@...）。");
      const remotes = (await run(["remote"], base)).split("\n").map((name) => name.trim()).filter(Boolean);
      const name = remotes.includes("origin") ? "origin" : (remotes.length === 1 ? remotes[0] : "origin");
      try {
        await run(remotes.includes(name) ? ["remote", "set-url", name, url] : ["remote", "add", name, url], base);
      } catch (error) {
        throw new Error(`保存远程仓库失败：${redactUrl(String(error.message || "").trim())}`);
      }
      return { remote: name, url: redactUrl(url) };
    });
  }
  // Commit, pull, push. Conflicts are never merged here: the rebase is aborted so
  // the library keeps the commits and files it had before the pull.
  async function syncLibrary({ message = "", expected = null, uploadOnly = false } = {}) {
    return serial(async () => {
      const base = localVaultPath();
      if (!base) throw new Error("无法确认当前 vault 的本地绝对路径。");
      const state = await gitState();
      if (state.status !== "independent")
        throw new Error(state.status === "nested" ? "当前库没有自己的 git 仓库，请先初始化。" : "当前库还没有 git 仓库，请先初始化。");
      const before = await syncPreview();
      if (expected && JSON.stringify([expected.branch, expected.remote, expected.files]) !==
          JSON.stringify([before.branch, before.remote, before.files]))
        throw new Error("待提交清单已变化。请重新检查后再提交。");
      if (before.detached || before.conflicted) throw new Error("请先切换到分支并解决 Git 冲突，再同步论文库。");
      if (uploadOnly && (!before.remote || before.upstreamGone))
        throw new Error("请先配置可用的远程分支，再上传论文库。");
      const outcome = { changed: before.changed, committed: false, pulled: false, pushed: false, remote: before.remote };
      if (before.changed) {
        const paths = literalPaths(before.files);
        await run(["add", "-A", "--", ...paths], base);
        const commitMsg = String(message || "").trim() || `同步论文库：${before.changed} 个文件`;
        try { await run(["commit", "--only", "-m", commitMsg, "--", ...paths], base); }
        catch (error) {
          const hint = /user\.name|user\.email|identity|\bident\b/i.test(error.message) ? "请先设置 git 的 user.name 和 user.email。" : "";
          throw new Error(`提交未完成，笔记文件的内容没有被改动：${String(error.message).trim().replace(/\s*\n+\s*/g, " ")} ${hint}`);
        }
        outcome.committed = true;
      }
      if (!before.remote || before.upstreamGone || (before.unborn && !outcome.committed)) {
        outcome.remaining = (await syncPreview()).changed;
        return outcome;
      }
      const fail = (action, error) => {
        const detail = redactUrl(String(error.message || "").trim());
        const hint = gitErrorHint(detail);
        throw new Error(`${outcome.committed ? "已提交本地改动，" : "未创建新提交，"}但${action}失败：${detail}。${hint ? hint : ""}本地提交已保留。`);
      };
      if (before.upstream && !uploadOnly) {
        try { await run(["pull", "--rebase", before.remote, before.branch], base); outcome.pulled = true; }
        catch (error) {
          if (!/\bCONFLICT\b|could not apply/i.test(error.message)) fail("拉取", error);
          let kept = "本地提交和文件保持原样";
          try { await run(["rebase", "--abort"], base); }
          catch (abortError) { kept = `未能自动退回同步前状态（${String(abortError.message).trim()}）`; }
          throw new Error(`远程和本地改动了同一处，同步已停止，${kept}。可安装 obsidian-git 在它的冲突界面处理，或在此目录运行 git pull --rebase 后手动解决。`);
        }
      }
      try {
        await run(before.upstream ? ["push", before.remote, before.branch] : ["push", "-u", before.remote, before.branch], base);
        outcome.pushed = true;
      } catch (error) { fail("推送", error); }
      outcome.remaining = (await syncPreview()).changed;
      return outcome;
    });
  }
  function indexNote(kind, title, body) {
    return `---\nkind: ${kind}\ntitle: ${JSON.stringify(title)}\n---\n\n${body}`;
  }
  async function preflightAttachment() {
    // Use the same scan and relation resolution as the library, without applying a graph root.
    const state = await snapshot({ hierarchy: false });
    const { index } = state;
    const nodes = [...index.nodes.values()];
    const papers = nodes.filter((n) => n.kind === "paper");
    const root = paperRoot(state.schema);
    const hasSchema = await vault.adapter.exists("_schema/.compiled.json");
    const libraryPath = `${root}/${indexName(root)}.md`;
    const library = nodes.find((n) => n.path === libraryPath && n.kind === "library") ||
      nodes.find((n) => n.kind === "library" && dirname(n.path) === root);
    const configured = plugin.settings.rootNote;
    const roots = nodes.filter((n) => n.kind === "root" ||
      (n.path === configured && n.kind !== "paper" && !dirname(n.path)));
    const selectedRoot = roots.find((n) => n.path === configured) || (roots.length === 1 ? roots[0] : null);
    const fmByPath = new Map(state.records.map((r) => [r.path, model.parseFrontmatter(r.content)]));
    const pdfPaths = new Set(), missingPdf = [], groups = new Map(), unsupported = [];
    for (const paper of papers) {
      const parent = dirname(paper.path);
      const target = fmByPath.get(paper.path)?.pdf;
      const pdfPath = typeof target === "string" && /^[^/\\]+[.]pdf$/i.test(target.trim()) ? `${parent ? parent + "/" : ""}${target.trim()}` : null;
      const pdf = pdfPath && fileAt(pdfPath);
      if (pdf && !pdf.children && pdf.extension?.toLowerCase() === "pdf") pdfPaths.add(pdfPath);
      else missingPdf.push({ path: paper.path, reference: target || "" });
      const parts = paper.path.split("/");
      if (parts.length !== 4 || parts[0] !== root || parts[2] !== paper.basename || parts[3] !== `${paper.basename}.md` || !/^【\d{4}】[^/]+$/.test(paper.basename)) {
        unsupported.push(paper.path); continue;
      }
      const dir = `${root}/${parts[1]}`;
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push(paper.path);
    }
    const compatible = papers.length > 0 || !!library;
    const blockers = [];
    const plan = [];
    async function propose(path, content) {
      const base = path.split("/").pop().replace(/\.md$/, "");
      if (index.byBasename.has(base) || fileAt(path) || await vault.adapter.exists(path)) blockers.push(path);
      else plan.push({ path, content });
    }
    // Never propose a structure for an ordinary Markdown vault, an unsupported layout,
    // or an ambiguous vault: auto-generated wiki links could point at the wrong source.
    if (compatible && !index.basenameCollisions && root === "papers" && !unsupported.length) {
      if (!library) {
        const domains = nodes.filter((n) => n.kind === "domain" && dirname(n.path) === root);
        const links = domains.map((n) => `- [[${n.basename}]]`).join("\n");
        const unfiled = `${root}/_unfiled`;
        const pending = groups.has(unfiled) || nodes.some((n) => n.kind === "partition" && dirname(n.path) === unfiled);
        await propose(libraryPath, indexNote("library", indexName(root),
          `## 大类别\n\n${links ? links + "\n\n" : ""}## 待归档\n${pending ? "\n- [[【索引】_unfiled]]\n" : ""}`));
      }
      for (const [dir, children] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
        if (nodes.some((n) => dirname(n.path) === dir && model.isPaperContainer(n, state.schema))) continue;
        const name = dir.split("/").pop();
        const kind = name === "_unfiled" ? "partition" : "direction";
        const title = indexName(name);
        await propose(`${dir}/${title}.md`, indexNote(kind, title,
          model.buildIndexSection({ children }, index.nodes, state.schema.kinds[kind]?.index_columns)));
      }
      if (!roots.length && !blockers.includes(libraryPath)) {
        const base = (library?.path || libraryPath).split("/").pop().replace(/\.md$/, "");
        await propose(overviewPath, indexNote("root", indexName("研究总览"), `## 大类别\n\n- [[${base}]]\n`));
      }
    }
    return { vaultName: vault.getName?.() || "当前 vault", vaultPath: localVaultPath(),
      compatible, agentSupported: compatible && hasSchema && root === "papers" && !unsupported.length && !index.basenameCollisions,
      hasSchema, root, paperCount: papers.length, pdfCount: pdfPaths.size, roots, selectedRoot: selectedRoot?.path || "",
      libraryPath: library?.path || null, missingPdf, dangling: index.dangling, basenameCollisions: index.basenameCollisions,
      unsupported, plan, blockers, git: await gitState() };
  }
  async function confirmAttachment({ rootNote = "", indexes = null } = {}) {
    return serial(async () => {
      const latest = await preflightAttachment();
      if (!latest.compatible) throw new Error("当前 vault 尚未识别为 Pinakes 论文库。");
      if (indexes && (!latest.plan.length || JSON.stringify(indexes) !== JSON.stringify(latest.plan)))
        throw new Error("接入预检结果已经变化，请重新预检。没有覆盖任何文件。");
      const picked = rootNote || (indexes?.some((entry) => entry.path === overviewPath) ? overviewPath : "");
      if (picked && !latest.roots.some((n) => n.path === picked) && !indexes?.some((entry) => entry.path === picked))
        throw new Error("选中的根索引已移动或不在当前库，请重新预检。");
      const created = [];
      try {
        for (const item of indexes || []) {
          // Obsidian's create also rejects an existing file, including a concurrent creation.
          if (fileAt(item.path) || await vault.adapter.exists(item.path)) throw new Error(`目标已存在：${item.path}`);
          await vault.create(item.path, item.content);
          created.push(item.path);
        }
        if (picked && picked !== plugin.settings.rootNote) {
          const settings = { ...plugin.settings, rootNote: picked };
          await plugin.saveData(settings);
          plugin.settings.rootNote = picked;
        }
      } catch (error) {
        if (created.length) throw new Error(`${error.message}。已新建：${created.join("、")}。可重新预检以补建其余索引。`);
        throw error;
      }
      return { created, rootNote: picked };
    });
  }
  function attachmentIngestPrompt(repoPath, preflight) {
    const target = localVaultPath();
    if (!target || target !== preflight.vaultPath) throw new Error("无法确认当前 vault 的本地绝对路径，请重新预检。");
    if (!preflight.agentSupported) throw new Error("此库尚未满足 Pinakes CLI 的接入条件，请先检查预检结果。");
    const repo = typeof repoPath === "string" ? repoPath.trim() : "";
    if (!absolutePath(repo)) throw new Error("请输入 agent 可以访问的 Pinakes 源码仓库绝对路径。");
    return ["请按 Pinakes 规范完整 ingest，写入并验证以下唯一目标库。", "",
      `源码仓库（规范、CLI 和测试）：${JSON.stringify(repo)}`,
      `目标知识库（论文、PDF、索引和日志）：${JSON.stringify(target)}`,
      "论文：<替换为标题、链接或 PDF 路径>", "",
      "先确认以上目录可访问，并阅读源码仓库的 AGENTS.md、docs/maintenance.md、docs/wiki-conventions.md（特别是 §6.3–§6.6 和 §7），以及目标目录适用的 agent 约定。",
      "从源码仓库运行工具，并显式把目标知识库的绝对路径传给每个命令。查重、阅读原文、完成笔记，保留已有阅读随记、关系、评分与状态。",
      "用 python3 tools/research_wiki.py rebuild-index <目标库> 预览后加 --apply；对同一库执行 python3 tools/lint.py --wiki-dir <目标库>、node src/test.js <目标库> --external 和 python3 tools/research_wiki.py log <目标库> <记录>。",
      "目标库如果使用 git：开始前运行 git status 并记下当前提交；写入后把改动留在工作区，不要执行 commit、push、stash、reset、checkout 或 clean，由我用 git diff 审阅后提交。只有我明确要求时才提交。需要撤销时只还原本次写入的文件。",
      "若目标库不可访问、路径不明确或检查失败，请说明并停止相关写入；不要回退到源码仓库的 wiki/，也不要把默认库的测试当成目标库验证。"].join("\n");
  }
  async function ensurePaperStructure() {
    const sc = await schema();
    const root = paperRoot(sc);
    const unfiledPath = `${root}/_unfiled/【索引】_unfiled.md`;
    // Existing vaults are not reorganized. Only an empty vault gets a root/library.
    if (!vault.getMarkdownFiles().length) {
      await vault.create("【索引】研究总览.md", `---\nkind: root\ntitle: "【索引】研究总览"\n---\n\n## 大类别\n\n- [[【索引】papers]]\n`);
      await mkdir(root);
      await vault.create(`${root}/【索引】papers.md`, '---\nkind: library\ntitle: "【索引】papers"\n---\n\n## 大类别\n\n## 待归档\n\n- [[【索引】_unfiled]]\n');
    }
    await mkdir(`${root}/_unfiled`);
    if (!fileAt(unfiledPath)) await vault.create(unfiledPath, '---\nkind: partition\ntitle: "【索引】_unfiled"\n---\n\n## 论文\n');
    return snapshot();
  }
  function directions(state) {
    const root = paperRoot(state.schema);
    return [...state.index.nodes.values()].filter((n) => model.isPaperContainer(n, state.schema) && n.path.startsWith(root + "/"))
      .map((n) => ({ name: dirname(n.path).split("/").pop(), label: n.title || n.basename, path: n.path }))
      .sort((a, b) => (a.name === "_unfiled" ? -1 : b.name === "_unfiled" ? 1 : a.label.localeCompare(b.label)));
  }
  async function rebuildDirection(dir) {
    const state = await snapshot();
    const node = [...state.index.nodes.values()].find((n) => dirname(n.path) === dir && model.isPaperContainer(n, state.schema));
    if (!node) throw new Error(`找不到方向索引：${dir}`);
    const columns = state.schema.kinds[node.kind]?.index_columns;
    const section = model.buildIndexSection(node, state.index.nodes, columns);
    await vault.process(requireNote(node.path), (text) => {
      const at = text.search(/^## 论文[ \t]*$/m);
      return (at >= 0 ? text.slice(0, at) : text.replace(/\s*$/, "") + "\n\n") + section;
    });
  }
  async function setRelation(path, type, target, present) {
    await vault.process(requireNote(path), (text) => {
      const has = model.readRelation(text, type).includes(target);
      if (has === present) return text;
      return model.patchRelation(text, { [present ? "add" : "remove"]: { field: type, target } });
    });
    const text = await vault.read(requireNote(path));
    if (model.readRelation(text, type).includes(target) !== present) throw new Error(`关系回读不一致：${path}`);
  }
  async function restoreRelation(operation) {
    // Restore original first, so compensation itself cannot erase the last copy.
    await setRelation(operation.src, operation.type, operation.dstBase, true);
    await setRelation(operation.dst, operation.type, operation.srcBase, operation.reverseBefore);
    await finishOperation(operation.id);
  }
  async function reverseRelation(src, dst, type) {
    return serial(async () => {
      if (!model.REL_META[type] || model.REL_META[type].symmetric || src.path === dst.path) throw new Error("这类关系不需要翻转方向。");
      const sourceText = await vault.read(requireNote(src.path));
      const targetText = await vault.read(requireNote(dst.path));
      if (!model.readRelation(sourceText, type).includes(dst.basename)) throw new Error("原关系已经改变，请刷新图谱后再试。");
      const operation = { id: randomUUID(), kind: "reverse", createdAt: new Date().toISOString(),
        src: src.path, dst: dst.path, srcBase: src.basename, dstBase: dst.basename, type,
        reverseBefore: model.readRelation(targetText, type).includes(src.basename), stage: "pending" };
      await saveOperation(operation);
      try {
        await setRelation(dst.path, type, src.basename, true);
        await setRelation(src.path, type, dst.basename, false);
        operation.stage = "committed";
        await saveOperation(operation);
      } catch (error) {
        // If a journal write failed after both notes changed, roll back to the original.
        operation.stage = "pending";
        try { await restoreRelation(operation); }
        catch (recoveryError) {
          const state = async (path, base) => {
            try { return model.readRelation(await vault.read(requireNote(path)), type).includes(base) ? "已保存" : "未找到"; }
            catch (_) { return "无法读取"; }
          };
          const original = await state(src.path, dst.basename);
          const reverse = await state(dst.path, src.basename);
          const err = new Error(`翻转未完成。当前回读：原关系${original}，反向关系${reverse}。请点击“恢复未完成操作”。详情：${error.message}；恢复：${recoveryError.message}`);
          err.operationId = operation.id;
          throw err;
        }
        throw new Error(`翻转未完成，原关系已恢复。可以重试。详情：${error.message}`);
      }
      try { await finishOperation(operation.id); }
      catch (error) { return { warning: "关系已翻转，操作记录待清理，可在恢复未完成操作中完成。" }; }
      return { warning: null };
    });
  }
  async function importPaper(payload) {
    return serial(async () => {
      const state = await ensurePaperStructure();
      const { file, dirName, year, slug } = payload;
      if (!/^\d{4}$/.test(String(year)) || !/^[a-z0-9][a-z0-9-]*$/.test(slug || "")) throw new Error("请填写四位年份和英文文件名，例如 2026、my-paper。");
      const direction = directions(state).find((d) => d.name === dirName);
      if (!direction) throw new Error("这个研究方向已不存在，请重新选择。");
      // Read the source before making a directory. A source-read failure leaves nothing behind.
      const bytes = file ? await file.arrayBuffer() : null;
      const pdfName = file ? `【${year}】${slug}.pdf` : "";
      const { folderName, text } = model.buildPaperNote({ ...payload, pdfName });
      const dir = dirname(direction.path);
      const folderPath = `${dir}/${folderName}`;
      const notePath = `${folderPath}/${folderName}.md`;
      const pdfPath = pdfName ? `${folderPath}/${pdfName}` : null;
      const operations = await readJournal();
      let operation = operations.find((o) => o.kind === "import" && o.notePath === notePath);
      if (operation) {
        if (operation.noteHash !== hash(text) || operation.pdfHash !== (bytes ? hash(bytes) : null))
          throw new Error("这个位置有未完成的导入，请用原来的内容继续，或在“恢复未完成操作”中撤销后重新导入。");
      } else {
        if (fileAt(folderPath) || fileAt(notePath)) throw new Error("这篇笔记的文件夹已存在，请打开已有笔记或换一个文件名。");
        operation = { id: randomUUID(), kind: "import", createdAt: new Date().toISOString(), stage: "pending",
          folderPath, notePath, pdfPath, noteHash: hash(text), pdfHash: bytes ? hash(bytes) : null, direction: dir };
        await saveOperation(operation);
      }
      const releaseActivity = plugin.guardActivity ? await plugin.guardActivity([notePath]) : async () => {};
      try {
        await mkdir(folderPath);
        if (pdfPath) {
          const existing = fileAt(pdfPath);
          if (!existing) await vault.createBinary(pdfPath, bytes);
          else if (hash(await vault.readBinary(existing)) !== operation.pdfHash)
            throw new Error("未完成导入中的 PDF 与本次文件不同，原文件已保留，请先检查。" );
        }
        const note = fileAt(notePath);
        if (!note) await vault.create(notePath, text);
        else if (hash(await vault.read(note)) !== operation.noteHash)
          throw new Error("这篇笔记已被修改，内容已保留，请打开已有笔记。" );
        await rebuildDirection(dir);
        if (plugin.recordActivity) await plugin.recordActivity("added", "import:" + operation.id);
        await finishOperation(operation.id);
        return { notePath, pdfPath, folderPath };
      } catch (error) {
        const err = new Error(`导入未完成，表单内容已保留。可点击“重试导入”继续，或在首页恢复未完成操作。详情：${error.message}`);
        err.operationId = operation.id;
        throw err;
      } finally { await releaseActivity(); }
    });
  }
  async function cancelImport(id) {
    return serial(async () => {
      const operation = (await readJournal()).find((o) => o.id === id && o.kind === "import");
      if (!operation) return;
      const folder = fileAt(operation.folderPath);
      const expected = [operation.notePath, operation.pdfPath].filter(Boolean);
      if (folder && (folder.children || []).some((f) => !expected.includes(f.path)))
        throw new Error("文件夹中有其他内容，已保留全部文件，请手动检查后再处理。");
      for (const [path, expectedHash, binary] of [[operation.notePath, operation.noteHash, false], [operation.pdfPath, operation.pdfHash, true]]) {
        const file = path && fileAt(path);
        if (file && hash(binary ? await vault.readBinary(file) : await vault.read(file)) !== expectedHash)
          throw new Error("导入文件已被修改，已保留全部内容，请手动检查。");
      }
      // Only the operation's newly created, unchanged folder may go to the trash.
      if (folder) {
        if (app.fileManager?.trashFile) await app.fileManager.trashFile(folder);
        else await vault.trash(folder, true);
      }
      await finishOperation(id);
    });
  }
  async function recoverRelations() {
    return serial(async () => {
      const results = [];
      for (const operation of await readJournal()) {
        if (operation.kind !== "reverse") continue;
        try {
          if (operation.stage === "committed") await finishOperation(operation.id);
          else await restoreRelation(operation);
          results.push({ id: operation.id, ok: true });
        } catch (error) { results.push({ id: operation.id, ok: false, error: error.message }); }
      }
      return results;
    });
  }
  async function finishImport(id) {
    return serial(async () => {
      const operation = (await readJournal()).find((o) => o.id === id && o.kind === "import");
      if (!operation) return;
      if (!fileAt(operation.notePath) || (operation.pdfPath && !fileAt(operation.pdfPath)))
        throw new Error("笔记或 PDF 尚未写完，请用原表单重试导入，或撤销本次导入。");
      if (hash(await vault.read(requireNote(operation.notePath))) !== operation.noteHash ||
        (operation.pdfPath && hash(await vault.readBinary(fileAt(operation.pdfPath))) !== operation.pdfHash))
        throw new Error("文件已改变，已保留内容，请打开笔记检查。" );
      await rebuildDirection(operation.direction);
      if (plugin.recordActivity) await plugin.recordActivity("added", "import:" + operation.id);
      await finishOperation(id);
    });
  }
  async function createResearchNote(kind, title) {
    return serial(async () => {
      if (!vault.getMarkdownFiles().length) await ensurePaperStructure();
      const sc = await schema();
      const clean = String(title || "").trim();
      if (!clean || /[\\/:*?"<>|#\[\]\n\r]/.test(clean)) throw new Error("请填写不含路径符号的名称。");
      const root = sc.kinds[kind]?.root_dir || (kind === "topic" ? "deep-research" : "ideas");
      const libraryPath = `${root}/【索引】${kind === "topic" ? "深度调研专题总览" : "Ideas"}.md`;
      const notePath = kind === "topic" ? `${root}/${clean}/【Deep Research】${clean}.md` : `${root}/【idea】${clean}.md`;
      if (fileAt(notePath)) throw new Error("同名笔记已存在，请打开它继续编辑。");
      await mkdir(dirname(libraryPath));
      if (!fileAt(libraryPath)) await vault.create(libraryPath, `---\nkind: ${kind === "topic" ? "topic_library" : "idea_library"}\ntitle: "${libraryPath.split('/').pop().slice(0, -3)}"\n---\n`);
      await mkdir(dirname(notePath));
      const text = `---\nkind: ${kind}\ntitle: '${clean.replace(/'/g, "''")}'\n${kind === "idea" ? "stage: 待做\n" : ""}---\n\n` +
        (kind === "topic" ? "## 研究问题\n\n## 论文与发现\n\n" : "## 想法\n\n## 下一步\n\n");
      await vault.create(notePath, text);
      return notePath;
    });
  }
  async function replacePdf(notePath, file) {
    return serial(async () => {
      const note = requireNote(notePath);
      const before = await vault.read(note);
      const fm = model.parseFrontmatter(before);
      const sc = await schema();
      if ((fm.kind || model.kindOfPath(sc, notePath)) !== "paper")
        throw new Error("只能为论文笔记添加原文 PDF。");
      if (!file || !/\.pdf$/i.test(file.name || "")) throw new Error("请选择 PDF 文件。");
      const bytes = await file.arrayBuffer();
      if (!bytes.byteLength || Buffer.from(bytes).subarray(0, 5).toString() !== "%PDF-") throw new Error("文件不是可读取的 PDF，请重新选择。");
      const oldPdf = fm.pdf || "";
      if (oldPdf && (/[\\/]/.test(oldPdf) || !/\.pdf$/i.test(oldPdf))) throw new Error("当前 PDF 属性不是同目录文件名，请先检查笔记。");
      const pdfName = oldPdf || notePath.split("/").pop().replace(/\.md$/, ".pdf");
      const pdfPath = `${dirname(notePath)}/${pdfName}`;
      if (!oldPdf && fileAt(pdfPath)) throw new Error("目录中已有同名 PDF，请先确认并填写 pdf 属性，避免覆盖未关联的文件。");
      const pending = await readJournal();
      if (pending.some((o) => o.notePath === notePath || o.newNotePath === notePath || o.src === notePath || o.dst === notePath))
        throw new Error("这篇论文有未完成操作，请先恢复，再替换 PDF。");
      const id = randomUUID();
      const backupDir = `${dirname(journalPath)}/backups/${id}`;
      await mkdir(backupDir, true);
      const oldFile = fileAt(pdfPath);
      const oldBytes = oldFile ? await vault.readBinary(oldFile) : null;
      if (oldBytes) await vault.adapter.writeBinary(`${backupDir}/original.pdf`, oldBytes);
      await vault.adapter.write(`${backupDir}/note.md`, before);
      const operation = { id, kind: "pdf", createdAt: new Date().toISOString(), notePath, pdfPath, oldPdf, pdfName,
        beforeHash: hash(before), oldHash: oldBytes ? hash(oldBytes) : null, newHash: hash(bytes), backupDir,
        calloutBefore: (before.match(/^> \[!note\][^\r\n]*原文 PDF[^\r\n]*(?:\r?\n)?/m) || [""])[0], stage: "pending" };
      await saveOperation(operation);
      try {
        if (oldFile) {
          if (hash(await vault.readBinary(oldFile)) !== operation.oldHash) throw new Error("PDF 在备份后被其他操作修改，未覆盖，请检查现有文件。");
          await vault.modifyBinary(oldFile, bytes);
        } else await vault.createBinary(pdfPath, bytes);
        if (hash(await vault.readBinary(fileAt(pdfPath))) !== operation.newHash) throw new Error("PDF 保存后校验不一致。");
        await vault.process(note, (text) => model.patchPdfReference(text, pdfName, oldPdf));
        operation.stage = "committed";
        await saveOperation(operation);
      } catch (error) {
        operation.stage = "pending";
        try { await restorePdf(operation); }
        catch (recoveryError) { throw new Error(`PDF 更新未完成，备份已保留，请从首页恢复操作。详情：${error.message}；恢复：${recoveryError.message}`); }
        throw new Error(`PDF 更新未完成，已恢复原来的文件和引用，可以重试。详情：${error.message}`);
      }
      try { await finishOperation(id); }
      catch (error) { return { pdfPath, backupDir, warning: "PDF 已保存，操作记录待清理，请从首页恢复操作。" }; }
      return { pdfPath, backupDir, warning: null };
    });
  }
  async function restorePdf(operation) {
    const file = fileAt(operation.pdfPath);
    if (file) {
      const currentHash = hash(await vault.readBinary(file));
      if (![operation.oldHash, operation.newHash].includes(currentHash)) throw new Error("PDF 已被其他操作修改，保留现有文件和备份，请手动检查。");
      if (operation.oldHash) {
        const bytes = await vault.adapter.readBinary(`${operation.backupDir}/original.pdf`);
        if (hash(bytes) !== operation.oldHash) throw new Error("原 PDF 备份校验失败。");
        await vault.modifyBinary(file, bytes);
      } else await vault.trash(file, true);
    } else if (operation.oldHash) {
      const bytes = await vault.adapter.readBinary(`${operation.backupDir}/original.pdf`);
      if (hash(bytes) !== operation.oldHash) throw new Error("原 PDF 备份校验失败。");
      await vault.createBinary(operation.pdfPath, bytes);
    }
    const note = requireNote(operation.notePath);
    const latest = await vault.read(note);
    const fm = model.parseFrontmatter(latest);
    if ((fm.pdf || "") === operation.pdfName && hash(latest) !== operation.beforeHash) {
      await vault.process(note, (text) => model.patchPdfReference(text, operation.oldPdf, operation.pdfName, operation.calloutBefore));
    } else if ((fm.pdf || "") !== operation.oldPdf) throw new Error("PDF 属性已被修改，现有笔记已保留。");
    await finishOperation(operation.id);
  }
  async function movePaperInternal(notePath, targetIndexPath) {
    const state = await snapshot();
    const node = state.index.nodes.get(notePath);
    const target = state.index.nodes.get(targetIndexPath);
    if (!node || node.kind !== "paper" || !model.isPaperContainer(target, state.schema)) throw new Error("论文或目标方向已不存在，请刷新后重试。");
    const oldFolder = dirname(notePath);
    const oldDir = dirname(oldFolder);
    const newDir = dirname(targetIndexPath);
    const root = paperRoot(state.schema);
    if (dirname(oldDir) !== root || dirname(newDir) !== root ||
      oldFolder.split("/").pop() + ".md" !== notePath.split("/").pop())
      throw new Error("这篇笔记不是独立论文文件夹，不能整目录归档。请先检查目录结构。");
    if (oldDir === newDir) return { notePath, skipped: true };
    const newFolder = `${newDir}/${oldFolder.split("/").pop()}`;
    const newNotePath = `${newFolder}/${notePath.split("/").pop()}`;
    if (fileAt(newFolder)) throw new Error("目标方向中有同名文件夹，未移动这篇论文。");
    if ((await readJournal()).some((o) => o.notePath === notePath || o.newNotePath === notePath || o.src === notePath || o.dst === notePath))
      throw new Error("这篇论文有未完成操作，请先恢复。");
    if (!app.fileManager?.renameFile) throw new Error("当前环境不支持更新文件引用，请在 Obsidian 中归档。");
    const before = await vault.read(requireNote(notePath));
    const id = randomUUID();
    const backupDir = `${dirname(journalPath)}/backups/${id}`;
    await mkdir(backupDir, true);
    await vault.adapter.write(`${backupDir}/note.md`, before);
    const operation = { id, kind: "move", createdAt: new Date().toISOString(), notePath, newNotePath, oldFolder, newFolder,
      oldDir, newDir, targetIndexPath, targetBase: target.basename, beforeTitle: model.parseFrontmatter(before).title || "",
      backupDir, stage: "pending" };
    await saveOperation(operation);
    try {
      await app.fileManager.renameFile(fileAt(oldFolder), newFolder);
      await finishMove(operation);
      return { notePath: newNotePath, oldFolder, newFolder, skipped: false };
    } catch (error) {
      const moved = !!fileAt(newNotePath) && !fileAt(notePath);
      throw Object.assign(new Error(`${moved ? "文件已移到目标方向，但归属或索引更新未完成" : "归档未完成"}，请从首页恢复操作。详情：${error.message}`),
        { moved, notePath: moved ? newNotePath : notePath, operationId: id });
    }
  }
  async function finishMove(operation) {
    let old = fileAt(operation.oldFolder), next = fileAt(operation.newFolder);
    if (old && next) throw new Error("源和目标文件夹同时存在，已保留两处内容，请手动检查。");
    if (old) {
      if (!fileAt(operation.targetIndexPath)) throw new Error("目标方向已删除，未移动源文件。");
      await app.fileManager.renameFile(old, operation.newFolder);
      next = fileAt(operation.newFolder);
    }
    if (!next) throw new Error("找不到移动后的论文文件夹，操作记录已保留。");
    const state = await snapshot();
    const target = state.index.nodes.get(operation.targetIndexPath);
    if (!model.isPaperContainer(target, state.schema)) throw new Error("目标方向不再是论文容器，请手动确认。");
    await vault.process(requireNote(operation.newNotePath), (text) => {
      let updated = model.patchScalarField(text, "direction", `"[[${operation.targetBase}]]"`);
      const dirs = model.readRelation(updated, "sub_directions");
      for (const base of dirs) {
        if (base === operation.targetBase || target.kind === "partition")
          updated = model.patchRelation(updated, { remove: { field: "sub_directions", target: base } });
      }
      return updated;
    });
    const colors = plugin.settings.nodeColors || {};
    for (const path of Object.keys(colors)) if (path === operation.oldFolder || path.startsWith(operation.oldFolder + "/")) {
      colors[operation.newFolder + path.slice(operation.oldFolder.length)] = colors[path]; delete colors[path];
    }
    plugin.settings.readingHistory = (plugin.settings.readingHistory || []).map((entry) => entry.path.startsWith(operation.oldFolder + "/")
      ? { ...entry, path: operation.newFolder + entry.path.slice(operation.oldFolder.length) } : entry);
    await plugin.saveData(plugin.settings);
    await rebuildDirection(operation.oldDir);
    await rebuildDirection(operation.newDir);
    await finishOperation(operation.id);
  }
  async function movePaper(notePath, targetIndexPath) { return serial(() => movePaperInternal(notePath, targetIndexPath)); }
  async function movePapers(notePaths, targetIndexPath) {
    return serial(async () => {
      const results = [];
      for (const path of [...new Set(notePaths)]) {
        try { results.push({ path, ok: true, ...await movePaperInternal(path, targetIndexPath) }); }
        catch (error) { results.push({ path, ok: false, moved: !!error.moved, notePath: error.notePath || path, error: error.message }); }
      }
      return results;
    });
  }
  async function finishDelete(operation) {
    if (fileAt(operation.folderPath)) throw new Error("论文文件夹仍存在，未自动删除。请回到论文列表确认后重试删除。");
    const colors = plugin.settings.nodeColors || {};
    for (const path of Object.keys(colors)) if (path === operation.folderPath || path.startsWith(operation.folderPath + "/")) delete colors[path];
    plugin.settings.readingHistory = (plugin.settings.readingHistory || []).filter((entry) => !entry.path.startsWith(operation.folderPath + "/"));
    await plugin.saveData(plugin.settings);
    await rebuildDirection(operation.direction);
    await finishOperation(operation.id);
  }
  async function deletePaper(notePath) {
    return serial(async () => {
      const state = await snapshot();
      const node = state.index.nodes.get(notePath);
      const folderPath = dirname(notePath);
      const direction = dirname(folderPath);
      if (!node || node.kind !== "paper" || dirname(direction) !== paperRoot(state.schema) ||
        folderPath.split("/").pop() + ".md" !== notePath.split("/").pop())
        throw new Error("这篇笔记不是独立论文文件夹，未删除。请先检查目录结构。");
      const operations = await readJournal();
      if (operations.some((o) => o.notePath === notePath || o.newNotePath === notePath || o.src === notePath || o.dst === notePath))
        throw new Error("这篇论文有未完成操作，请先从首页恢复，再删除。");
      const folder = fileAt(folderPath);
      if (!folder || !Array.isArray(folder.children)) throw new Error("找不到论文文件夹，未删除。");
      const id = randomUUID();
      const backupDir = `${dirname(journalPath)}/backups/${id}/paper`;
      await mkdir(backupDir, true);
      const copied = [];
      async function backup(current) {
        for (const file of current.children || []) {
          const relative = file.path.slice(folderPath.length + 1);
          if (file.children) { await mkdir(`${backupDir}/${relative}`, true); await backup(file); }
          else {
            const bytes = await vault.readBinary(file);
            await mkdir(dirname(`${backupDir}/${relative}`), true);
            await vault.adapter.writeBinary(`${backupDir}/${relative}`, bytes);
            if (hash(await vault.adapter.readBinary(`${backupDir}/${relative}`)) !== hash(bytes))
              throw new Error("删除前备份校验失败，原文件未删除。");
            copied.push({ path: file.path, digest: hash(bytes) });
          }
        }
      }
      await backup(folder);
      const currentPaths = [];
      function collect(current) { for (const file of current.children || []) { if (file.children) collect(file); else currentPaths.push(file.path); } }
      collect(folder);
      if (JSON.stringify(currentPaths.sort()) !== JSON.stringify(copied.map((entry) => entry.path).sort()))
        throw new Error("备份时文件夹内容发生变化，未删除，请重试。");
      for (const entry of copied) {
        const file = fileAt(entry.path);
        if (!file || hash(await vault.readBinary(file)) !== entry.digest) throw new Error("备份时文件发生变化，原文件未删除，请重试。");
      }
      const operation = { id, kind: "delete", notePath, folderPath, direction, backupDir, createdAt: new Date().toISOString() };
      await saveOperation(operation);
      try {
        if (app.fileManager?.trashFile) await app.fileManager.trashFile(folder);
        else await vault.trash(folder, true);
      } catch (error) {
        if (fileAt(folderPath)) {
          await finishOperation(id);
          throw new Error(`删除失败，论文文件夹仍保留，可以重试。详情：${error.message}`);
        }
      }
      try { await finishDelete(operation); }
      catch (error) {
        return { deleted: true, backupDir, warning: `论文已移到回收站，但索引或记录更新未完成。请从首页恢复操作。详情：${error.message}` };
      }
      return { deleted: true, backupDir, warning: null };
    });
  }
  async function resolveBundleSource(source) {
    if (typeof source === "string" || source instanceof Uint8Array || Buffer.isBuffer(source) || source instanceof ArrayBuffer) {
      return source;
    }
    if (source && typeof source.path === "string" && isAbsolute(source.path)) {
      if (await fs.access(source.path).then(() => true, () => false)) return source.path;
    }
    if (source && typeof source.arrayBuffer === "function") {
      return Buffer.from(await source.arrayBuffer());
    }
    throw new Error("请选择有效的 .pinakes.zip 或 .zip 文件。");
  }
  async function defaultBundlePath(mode = "notes") {
    const safeName = (vault.getName?.() || "Pinakes").replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "") || "Pinakes";
    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const fileName = `Pinakes-${safeName}-${stamp}-${mode === "full" ? "full" : "notes"}.pinakes.zip`;
    const home = os.homedir?.() || "";
    const downloads = home ? joinPath(home, "Downloads") : "";
    if (downloads && await fs.access(downloads).then(() => true, () => false)) return joinPath(downloads, fileName);
    if (home && await fs.access(home).then(() => true, () => false)) return joinPath(home, fileName);
    const base = localVaultPath();
    return base ? joinPath(parentDirectory(base), fileName) : null;
  }
  async function readVaultBytes(relPath) {
    const base = localVaultPath();
    const file = fileAt(relPath);
    if (file && !file.children) {
      if (relPath.endsWith(".md") || /\.(?:yml|yaml|json|txt)$/i.test(relPath)) {
        return Buffer.from(await vault.read(file), "utf8");
      }
      if (base) {
        try { return await fs.readFile(joinPath(base, relPath)); } catch (_) { /* fall through */ }
      }
      return Buffer.from(await vault.readBinary(file));
    }
    if (await vault.adapter.exists(relPath)) {
      if (relPath.endsWith(".md") || /\.(?:yml|yaml|json|txt)$/i.test(relPath) || relPath === ".gitignore") {
        return Buffer.from(await vault.adapter.read(relPath), "utf8");
      }
      if (base) {
        try { return await fs.readFile(joinPath(base, relPath)); } catch (_) { /* fall through */ }
      }
      return Buffer.from(await vault.adapter.readBinary(relPath));
    }
    return null;
  }
  async function collectPortablePaths(includeBinary) {
    const found = new Set();
    const listed = typeof vault.getFiles === "function" ? vault.getFiles() : vault.getMarkdownFiles();
    for (const f of listed) {
      if (isPortableVaultPath(f.path, { includeBinary })) found.add(f.path);
    }
    // Also check binaries directly on disk when localVaultPath is present (covers vaults or adapters where getFiles lags).
    const base = localVaultPath();
    if (includeBinary && base) {
      const walk = async (rel) => {
        let items = [];
        try { items = await fs.readdir(rel ? joinPath(base, rel) : base, { withFileTypes: true }); } catch (_) { return; }
        for (const item of items) {
          const next = rel ? `${rel}/${item.name}` : item.name;
          if (item.isDirectory()) {
            if ([".obsidian", ".trash", ".git", ".local", "node_modules", "raw", "backups", "__MACOSX"].includes(item.name)) continue;
            if (item.name.startsWith(".")) continue;
            await walk(next);
          } else if (item.isFile() && isPortableVaultPath(next, { includeBinary: true })) {
            found.add(next);
          }
        }
      };
      await walk("");
    }
    for (const extra of ["_schema/kinds.yml", "_schema/fields.yml", "_schema/.compiled.json", ".gitignore"]) {
      if (await vault.adapter.exists(extra)) found.add(extra);
    }
    return [...found].sort();
  }
  async function exportBundle({ mode = "notes", includeAiGuide = true, outputPath = undefined, onProgress = null } = {}) {
    return serial(async () => {
      const includeBinary = mode === "full";
      const targetPath = outputPath === undefined ? await defaultBundlePath(mode) : outputPath;
      const tmpPath = targetPath ? `${targetPath}.tmp-${process.pid}-${Date.now()}` : null;
      const paths = await collectPortablePaths(includeBinary);
      const writer = await createZipWriter(tmpPath);
      const manifestFiles = [];
      let paperCount = 0;
      let pdfCount = 0;
      try {
        const total = paths.length + (includeAiGuide ? 1 : 0);
        let done = 0;
        for (const relPath of paths) {
          const buf = await readVaultBytes(relPath);
          if (!buf) continue;
          await writer.addFile(relPath, buf);
          manifestFiles.push({ path: relPath, size: buf.length, sha256: sha256(buf) });
          if (/^papers\/[^/]+\/【\d{4}】[^/]+\/【\d{4}】[^/]+\.md$/.test(relPath)) paperCount++;
          if (/\.pdf$/i.test(relPath)) pdfCount++;
          done++;
          if (onProgress && (done === total || done % 8 === 0)) onProgress({ done, total, current: relPath });
        }
        if (includeAiGuide) {
          const guideBuf = Buffer.from(SELF_CONTAINED_AI_GUIDE, "utf8");
          if (!paths.includes("_pinakes/AI-GUIDE.md")) {
            await writer.addFile("_pinakes/AI-GUIDE.md", guideBuf);
            manifestFiles.push({ path: "_pinakes/AI-GUIDE.md", size: guideBuf.length, sha256: sha256(guideBuf) });
          }
          if (!paths.includes("AGENTS.md")) {
            await writer.addFile("AGENTS.md", guideBuf);
            manifestFiles.push({ path: "AGENTS.md", size: guideBuf.length, sha256: sha256(guideBuf) });
          }
          done++;
          if (onProgress) onProgress({ done, total, current: "_pinakes/AI-GUIDE.md" });
        }
        const manifest = {
          format: "pinakes-bundle",
          version: 1,
          mode: includeBinary ? "full" : "notes",
          includeAiGuide: !!includeAiGuide,
          createdAt: new Date().toISOString(),
          sourceVault: vault.getName?.() || "Pinakes",
          stats: { papers: paperCount, pdfs: pdfCount, files: manifestFiles.length },
          files: manifestFiles,
        };
        await writer.addFile("pinakes-manifest.json", Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8"));
        const result = await writer.finish();
        if (tmpPath && targetPath) await fs.rename(tmpPath, targetPath);
        return {
          outputPath: targetPath,
          buffer: result.buffer || null,
          size: result.size,
          fileCount: manifestFiles.length,
          paperCount,
          pdfCount,
          mode: manifest.mode,
          includeAiGuide: manifest.includeAiGuide,
        };
      } catch (error) {
        await writer.abort();
        throw new Error(`打包导出失败：${error.message}`);
      }
    });
  }
  async function previewBundleImport(source) {
    const resolved = await resolveBundleSource(source);
    const reader = await openZipReader(resolved);
    try {
      let manifest = null;
      const manifestEntry = reader.get("pinakes-manifest.json");
      if (manifestEntry) {
        try { manifest = JSON.parse(await reader.readText(manifestEntry)); }
        catch (_) { throw new Error("导入包的清单文件（pinakes-manifest.json）损坏，无法解析。"); }
        if (manifest.format !== "pinakes-bundle") throw new Error("这不是有效的 Pinakes 知识库包。");
      }
      const portable = reader.entries.filter((e) => e.path !== "pinakes-manifest.json" && isPortableVaultPath(e.path, { includeBinary: true }));
      const looksLikePinakes = !!manifest || portable.some((e) => e.path.startsWith("papers/") || e.path.startsWith("_schema/") || /^【索引】/.test(e.path));
      if (!portable.length || !looksLikePinakes) {
        throw new Error("压缩包里没有识别到 Pinakes 论文库内容（缺少清单、papers/ 或索引文件）。");
      }
      const manifestHash = new Map((manifest?.files || []).map((f) => [f.path, f.sha256]));
      const added = [];
      const conflicts = [];
      const identical = [];
      let totalBytes = 0;
      let paperCount = 0;
      let pdfCount = 0;
      for (const entry of portable) {
        totalBytes += entry.uncompressedSize;
        const isPdf = /\.pdf$/i.test(entry.path);
        if (/^papers\/[^/]+\/【\d{4}】[^/]+\/【\d{4}】[^/]+\.md$/.test(entry.path)) paperCount++;
        if (isPdf) pdfCount++;
        const localBytes = await readVaultBytes(entry.path);
        if (!localBytes) {
          added.push({ path: entry.path, size: entry.uncompressedSize, isPdf });
        } else {
          const remoteSha = manifestHash.get(entry.path) || sha256(await reader.readBuffer(entry));
          if (sha256(localBytes) === remoteSha) identical.push({ path: entry.path, size: entry.uncompressedSize, isPdf });
          else conflicts.push({ path: entry.path, size: entry.uncompressedSize, isPdf });
        }
      }
      return {
        format: manifest?.format || "zip",
        mode: manifest?.mode || (pdfCount > 0 ? "full" : "notes"),
        createdAt: manifest?.createdAt || "",
        sourceVault: manifest?.sourceVault || "",
        includeAiGuide: !!manifest?.includeAiGuide,
        added,
        conflicts,
        identical,
        totalFiles: portable.length,
        totalBytes,
        paperCount,
        pdfCount,
      };
    } finally {
      await reader.close();
    }
  }
  async function writeImportedFile(relPath, bytes, exists) {
    const isText = relPath.endsWith(".md") || /\.(?:yml|yaml|json|txt)$/i.test(relPath) || relPath === ".gitignore";
    const useAdapter = relPath.startsWith("_schema/") || relPath.startsWith(".") || relPath.startsWith("_pinakes/");
    if (useAdapter) {
      await mkdir(dirname(relPath), true);
      if (isText) await vault.adapter.write(relPath, bytes.toString("utf8"));
      else await vault.adapter.writeBinary(relPath, bytes);
      return;
    }
    await mkdir(dirname(relPath), false);
    const existing = fileAt(relPath);
    if (existing && !existing.children) {
      if (isText) {
        const text = bytes.toString("utf8");
        if (typeof vault.modify === "function") await vault.modify(existing, text);
        else await vault.process(existing, () => text);
      } else await vault.modifyBinary(existing, bytes);
    } else if (!exists) {
      if (isText) await vault.create(relPath, bytes.toString("utf8"));
      else await vault.createBinary(relPath, bytes);
    } else {
      await mkdir(dirname(relPath), true);
      if (isText) await vault.adapter.write(relPath, bytes.toString("utf8"));
      else await vault.adapter.writeBinary(relPath, bytes);
    }
  }
  async function importBundle(source, { conflictPolicy = "keep-local", onProgress = null } = {}) {
    return serial(async () => {
      if (!["keep-local", "backup-and-replace"].includes(conflictPolicy)) {
        throw new Error("不支持的冲突处理策略。");
      }
      const resolved = await resolveBundleSource(source);
      const preview = await previewBundleImport(resolved);
      const reader = await openZipReader(resolved);
      const addedSet = new Set(preview.added.map((e) => e.path));
      const conflictSet = new Set(preview.conflicts.map((e) => e.path));
      const toWrite = [...preview.added, ...(conflictPolicy === "backup-and-replace" ? preview.conflicts : [])];
      let backupDir = "";
      let addedCount = 0;
      let updatedCount = 0;
      let skippedCount = conflictPolicy === "keep-local" ? preview.conflicts.length : 0;
      const touchedDirections = new Set();
      try {
        if (conflictPolicy === "backup-and-replace" && preview.conflicts.length) {
          backupDir = `${dirname(journalPath)}/backups/bundle-${randomUUID()}`;
          await mkdir(backupDir, true);
        }
        const total = toWrite.length;
        let done = 0;
        for (const item of toWrite) {
          const entry = reader.get(item.path);
          if (!entry) continue;
          const isUpdate = conflictSet.has(item.path);
          if (isUpdate && backupDir) {
            const oldBytes = await readVaultBytes(item.path);
            if (oldBytes) {
              const targetBak = `${backupDir}/${item.path}`;
              await mkdir(dirname(targetBak), true);
              await vault.adapter.writeBinary(targetBak, oldBytes);
            }
          }
          const data = await reader.readBuffer(entry);
          await writeImportedFile(item.path, data, isUpdate);
          if (addedSet.has(item.path)) addedCount++;
          else updatedCount++;
          const m = /^papers\/([^/]+)\/【\d{4}】[^/]+\/【\d{4}】[^/]+\.md$/.exec(item.path);
          if (m) touchedDirections.add(`papers/${m[1]}`);
          done++;
          if (onProgress && (done === total || done % 8 === 0)) onProgress({ done, total, current: item.path });
        }
      } finally {
        await reader.close();
      }
      let directionsRebuilt = 0;
      for (const dir of touchedDirections) {
        try { await rebuildDirection(dir); directionsRebuilt++; } catch (_) { /* direction index may not exist yet */ }
      }
      return {
        added: addedCount,
        updated: updatedCount,
        skipped: skippedCount,
        identical: preview.identical.length,
        backupDir,
        directionsRebuilt,
      };
    });
  }
  async function recoverOperation(id) {
    return serial(async () => {
      const operation = (await readJournal()).find((o) => o.id === id);
      if (!operation) return;
      if (operation.kind === "delete") await finishDelete(operation);
      else if (operation.kind === "move") await finishMove(operation);
      else if (operation.kind === "pdf") {
        if (operation.stage === "committed") await finishOperation(id); else await restorePdf(operation);
      } else throw new Error("请使用对应类型的恢复操作。");
    });
  }
  return { schema, snapshot, directions, preflightAttachment, confirmAttachment, attachmentIngestPrompt, initGit, syncPreview, syncDetails, fetchRemote, setRemote, syncLibrary, defaultBundlePath, exportBundle, previewBundleImport, importBundle, ensurePaperStructure, rebuildDirection, reverseRelation, importPaper,
    pendingOperations: readJournal, recoverRelations, cancelImport, finishImport, createResearchNote,
    replacePdf, movePaper, movePapers, deletePaper, recoverOperation };
}

module.exports = { createLibraryService };
