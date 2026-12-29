"use strict";

const { constants: bufferLimits } = require("buffer");
const { createHash, randomUUID } = require("crypto");
const fs = require("fs/promises");
const os = require("os");
const { isAbsolute, dirname: parentDirectory, join: joinPath, relative, sep } = require("path");
const {
  sha256,
  createZipWriter,
  checkBundleLimits,
  canStreamBundleFile,
  openZipReader,
  isPortableVaultPath,
  RESEARCH_SCOPE,
  SELF_CONTAINED_AI_GUIDE,
} = require("./library-bundle.js");
const hash = (value) => createHash("sha256").update(typeof value === "string" ? value : Buffer.from(value)).digest("hex");
const { identityOf, paperIdentityMatches, linkedPdfPath } = require("./paper-identity.js");
const { sharePaperNote, safeBody } = require("./share-bundle.js");
const { DEFAULT_IDEA_STAGE } = require("./core/constants.js");
const { markdownHeadings } = require("./markdown-headings.js");
const { isSkillPath } = require("./ai/skills.js");
const AI_GUIDE_PATHS = ["AGENTS.md", "_pinakes/AI-GUIDE.md"];
const dirname = (path) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
function createLibraryService({ app, plugin, model }) {
  const vault = app.vault;
  const journalPath = `${vault.configDir || ".obsidian"}/plugins/pinakes-explorer/operations.json`;
  let queue = Promise.resolve();
  const recordCache = new Map();
  const inFlightSnapshots = new Map();
  let cachedSchema = null;
  let recordRevision = 0;
  function invalidateRecord(file, oldPath) {
    recordRevision++;
    if (file?.path === "_schema/.compiled.json" || oldPath === "_schema/.compiled.json") cachedSchema = null;
    for (const path of [file?.path, oldPath].filter(Boolean)) {
      recordCache.delete(path);
      if (file?.children) {
        for (const cachedPath of recordCache.keys()) if (cachedPath.startsWith(path + "/")) recordCache.delete(cachedPath);
      }
    }
  }
  function clear() {
    recordCache.clear();
    cachedSchema = null;
    inFlightSnapshots.clear();
    recordRevision++;
  }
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
    const schemaPath = "_schema/.compiled.json";
    if (!(await vault.adapter.exists(schemaPath))) { cachedSchema = null; return model.DEFAULT_SCHEMA; }
    let stamp = null;
    if (typeof vault.adapter.stat === "function") {
      try {
        const st = await vault.adapter.stat(schemaPath);
        if (st && Number.isFinite(st.mtime) && Number.isFinite(st.size)) stamp = `${st.mtime}:${st.size}`;
      } catch (_) { stamp = null; }
      if (stamp && cachedSchema && cachedSchema.stamp === stamp) return cachedSchema.value;
    }
    try {
      const value = JSON.parse(await vault.adapter.read(schemaPath));
      cachedSchema = stamp ? { stamp, value } : null;
      return value;
    }
    catch (error) { cachedSchema = null; throw new Error("实体配置无法读取，请检查 _schema/.compiled.json。" ); }
  }
  async function snapshot({ hierarchy = true, reuseRecords = false, rootPath } = {}) {
    const inFlightKey = reuseRecords ? `${recordRevision}:${hierarchy ? 1 : 0}:${rootPath || plugin.settings.rootNote || ""}` : null;
    if (inFlightKey && inFlightSnapshots.has(inFlightKey)) return inFlightSnapshots.get(inFlightKey);
    const build = (async () => {
      const sc = await schema();
      const scan = sc.scan || model.DEFAULT_SCHEMA.scan;
      const skipDirs = new Set(scan.skip_dirs || []);
      const skipFiles = new Set(scan.skip_files || []);
      const files = vault.getMarkdownFiles().filter((f) =>
        !isSkillPath(f.path) && !f.path.split("/").some((s) => skipDirs.has(s)) &&
        !skipFiles.has(f.basename));
      const readNote = typeof vault.cachedRead === "function" ? (f) => vault.cachedRead(f) : (f) => vault.read(f);
      const records = [];
      const BATCH = 32;
      const revision = recordRevision;
      const paths = new Set(files.map(file => file.path));
      for (const path of recordCache.keys()) if (!paths.has(path)) recordCache.delete(path);
      for (let i = 0; i < files.length; i += BATCH) {
        const chunk = await Promise.all(files.slice(i, i + BATCH).map(async file => {
          const { path, basename } = file;
          const stat = file.stat;
          const stamp = stat && Number.isFinite(stat.mtime) && Number.isFinite(stat.size)
            ? `${stat.mtime}:${stat.ctime}:${stat.size}` : null;
          const cached = recordCache.get(path);
          if (reuseRecords && stamp && cached?.file === file && cached.stamp === stamp) return cached.record;
          let content;
          try { content = await readNote(file); }
          catch (error) { if (fileAt(path) !== file) return null; throw error; }
          if (file.path !== path || fileAt(path) !== file) return null;
          const record = { path, basename, content, mtime: stat?.mtime ?? 0 };
          if (stamp && reuseRecords && revision === recordRevision) recordCache.set(path, { file, stamp, record });
          return record;
        }));
        records.push(...chunk.filter(Boolean));
      }
      let rootNote = rootPath || plugin.settings.rootNote || "【索引】研究总览.md";
      if (!records.some((r) => r.path === rootNote)) {
        const root = records.find((r) => !r.path.includes("/") && /^【索引】/.test(r.basename));
        if (root) rootNote = root.path;
      }
      const index = model.buildWikiIndex(records, { schema: sc, rootNote: hierarchy ? rootNote : "\0" });
      return { schema: sc, records, index };
    })();
    if (!inFlightKey) return build;
    inFlightSnapshots.set(inFlightKey, build);
    try { return await build; }
    finally { if (inFlightSnapshots.get(inFlightKey) === build) inFlightSnapshots.delete(inFlightKey); }
  }
  const paperRoot = (sc) => Object.values(sc.kinds || {}).find((s) => s.member_kind === "paper" && s.root_dir)?.root_dir || "papers";
  const indexName = (name) => `【索引】${name}`;
  const overviewPath = "【索引】研究总览.md";
  const absolutePath = (value) => typeof value === "string" && !/[\x00-\x1f\x7f]/.test(value) && isAbsolute(value);
  function localVaultPath() {
    const path = vault.adapter.getBasePath?.();
    return absolutePath(path) ? path : null;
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
      unsupported, plan, blockers };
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
      RESEARCH_SCOPE,
      "从源码仓库运行工具，并显式把目标知识库的绝对路径传给每个命令。查重、阅读原文、完成笔记，保留已有阅读随记、关系、评分与状态。",
      "用 python3 tools/research_wiki.py rebuild-index <目标库> 预览后加 --apply；对同一库执行 python3 tools/lint.py --wiki-dir <目标库>、node src/test.js <目标库> --external 和 python3 tools/research_wiki.py log <目标库> <记录>。",
      "目标库如果使用 git：开始前运行 git status 并记下当前提交；写入后把改动留在工作区，不要执行 commit、push、stash、reset、checkout 或 clean，由我用 git diff 审阅后提交。只有我明确要求时才提交。需要撤销时只还原本次写入的文件。",
      "若目标库不可访问、路径不明确或检查失败，请说明并停止相关写入；不要回退到源码仓库的 wiki/，也不要把默认库的测试当成目标库验证。"].join("\n");
  }
  async function ensurePaperStructure({ withIndexes = false } = {}) {
    const sc = await schema();
    const root = paperRoot(sc);
    const unfiledPath = `${root}/_unfiled/【索引】_unfiled.md`;
    if (withIndexes || !vault.getMarkdownFiles().length) {
      const libraryName = indexName(root);
      if (!fileAt(overviewPath) && !(plugin.settings.rootNote && fileAt(plugin.settings.rootNote)))
        await vault.create(overviewPath, indexNote("root", indexName("研究总览"), `## 大类别\n\n- [[${libraryName}]]\n`));
      await mkdir(root);
      const libraryPath = `${root}/${libraryName}.md`;
      if (!fileAt(libraryPath)) {
        const intro = "按大类别、研究方向和论文逐级浏览。在 Pinakes 论文库点「新建分类」，或在添加第一篇论文时建立分类。";
        await vault.create(libraryPath, indexNote("library", libraryName, `${intro}\n\n## 大类别\n\n## 待归档\n\n- [[【索引】_unfiled]]\n`));
      }
    }
    await mkdir(`${root}/_unfiled`);
    if (!fileAt(unfiledPath)) await vault.create(unfiledPath, indexNote("partition", indexName("_unfiled"),
      model.buildIndexSection({ children: [] }, new Map(), sc.kinds.partition?.index_columns || sc.kinds.direction?.index_columns)));
    return snapshot();
  }
  function directions(state) {
    const root = paperRoot(state.schema);
    return [...state.index.nodes.values()].filter((n) => model.isPaperContainer(n, state.schema) && n.path.startsWith(root + "/"))
      .map((n) => ({ name: dirname(n.path).split("/").pop(), label: n.title || n.basename, path: n.path }))
      .sort((a, b) => (a.name === "_unfiled" ? -1 : b.name === "_unfiled" ? 1 : a.label.localeCompare(b.label)));
  }
  function paperDomains(state) {
    const root = paperRoot(state.schema);
    return [...state.index.nodes.values()]
      .filter((n) => n.kind === "domain" && dirname(n.path) === root && n.basename.startsWith("【索引】"))
      .map((n) => ({ path: n.path, label: n.title.replace(/^【索引】/, "") }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }
  function classificationName(value) {
    const label = String(value || "").trim().normalize("NFC");
    if (!label || label.length > 50 || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]*$/u.test(label))
      throw new Error("分类名称请使用文字、数字、空格、连字符或下划线，最多 50 个字符。");
    return { label, name: label.replace(/ +/g, "-") };
  }
  function withIndexLink(text, heading, basename) {
    if (model.sectionNoteLinks(text, [heading]).includes(basename)) return text;
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const lines = text.split(/\r?\n/);
    const at = lines.findIndex(line => line.trimEnd() === heading);
    const link = `- [[${basename}]]`;
    if (at < 0) return [text.trimEnd(), "", heading, "", link, ""].join(eol);
    let end = lines.findIndex((line, index) => index > at && /^#{1,2}\s/.test(line));
    if (end < 0) end = lines.length;
    while (end > at + 1 && !lines[end - 1].trim()) end--;
    lines.splice(end, 0, ...(end === at + 1 ? [""] : []), link);
    return lines.join(eol);
  }
  async function addIndexLink(path, heading, basename) {
    let added = false;
    await vault.process(requireNote(path), text => {
      const next = withIndexLink(text, heading, basename);
      added = next !== text;
      return next;
    });
    return added;
  }
  function planClassification({ domainPath, domain, direction }, state) {
    const namedDirection = classificationName(direction);
    const namedDomain = domainPath ? null : classificationName(domain);
    const root = paperRoot(state.schema);
    const libraryPath = `${root}/${indexName(root)}.md`;
    const domains = paperDomains(state);
    if (domainPath && !domains.some((d) => d.path === domainPath))
      throw new Error("所选大类别已不存在，请重新选择。");
    const domainBase = domainPath ? state.index.nodes.get(domainPath).basename : indexName(namedDomain.name);
    if (domainBase === indexName(root)) throw new Error("请为大类别选择另一个名称。");
    const targetDomain = domainPath || `${root}/${domainBase}.md`;
    const dirName = `${domainBase.slice("【索引】".length)}-${namedDirection.name}`;
    const dir = `${root}/${dirName}`;
    const directionBase = indexName(dirName);
    const directionPath = `${dir}/${directionBase}.md`;
    for (const [path, base, kind] of [[targetDomain, domainBase, "domain"], [directionPath, directionBase, "direction"]]) {
      const existing = state.index.byBasename.get(base);
      if (existing && existing.path !== path) throw new Error(`已存在同名索引：${base}`);
      if (fileAt(path) && state.index.nodes.get(path)?.kind !== kind) throw new Error(`索引路径已被占用：${path}`);
    }
    const owner = domains.find((d) => d.path !== targetDomain && state.index.nodes.get(d.path).hierarchyLinks.includes(directionBase));
    if (owner) throw new Error(`该方向已归入「${owner.label}」。`);
    return { namedDirection, namedDomain, libraryPath, domainBase, targetDomain, dirName, dir, directionBase, directionPath };
  }
  async function createClassification(plan, state) {
    const { namedDirection, namedDomain, libraryPath, domainBase, targetDomain, dirName, dir, directionBase, directionPath } = plan;
    await ensurePaperStructure({ withIndexes: true });
    if (!fileAt(targetDomain)) await vault.create(targetDomain, indexNote("domain", namedDomain.label, "## 方向\n"));
    await mkdir(dir);
    if (!fileAt(directionPath)) await vault.create(directionPath, indexNote("direction", namedDirection.label,
      model.buildIndexSection({ children: [] }, state.index.nodes, state.schema.kinds.direction?.index_columns)));
    await addIndexLink(libraryPath, "## 大类别", domainBase);
    await addIndexLink(targetDomain, "## 方向", directionBase);
    return { dirName, path: directionPath, libraryPath };
  }
  function createPaperClassification(category) {
    return serial(async () => {
      const state = await snapshot();
      return createClassification(planClassification(category, state), state);
    });
  }
  function unlinkDirection(text, basename) {
    if (!model.sectionNoteLinks(text, ["## 方向"]).includes(basename)) return text;
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const lines = text.split(/\r?\n/);
    const start = lines.findIndex(line => line.trimEnd() === "## 方向");
    let end = lines.findIndex((line, i) => i > start && /^#{1,2}\s/.test(line));
    if (end < 0) end = lines.length;
    const section = lines.slice(start + 1, end).filter(line =>
      !/^\s*[-*+]\s+\[\[[^\]]+\]\]\s*$/.test(line) || !model.sectionNoteLinks("## 方向\n" + line, ["## 方向"]).includes(basename));
    lines.splice(start + 1, end - start - 1, ...section);
    const updated = lines.join(eol);
    if (model.sectionNoteLinks(updated, ["## 方向"]).includes(basename))
      throw new Error("请先将旧大类别中的方向链接整理成单独的列表项。");
    return updated;
  }

  async function finishDirectionMove(operation) {
    const { notePath, directionBase, sourceDomain, targetDomain } = operation;
    requireNote(notePath);
    const state = await snapshot();
    const other = paperDomains(state).some(domain => domain.path !== sourceDomain && domain.path !== targetDomain &&
      state.index.nodes.get(domain.path).hierarchyLinks.includes(directionBase));
    if (other) throw new Error("该方向已在其他大类别中归档，请先检查方向索引。");
    if (sourceDomain) unlinkDirection(await vault.read(requireNote(sourceDomain)), directionBase);
    await addIndexLink(targetDomain, "## 方向", directionBase);
    if (sourceDomain) await vault.process(requireNote(sourceDomain), text => unlinkDirection(text, directionBase));
    await finishOperation(operation.id);
  }

  function reorderDirections(domainPath, fromPath, toPath) {
    return serial(async () => {
      if (fromPath === toPath) return null;
      const state = await snapshot();
      const domain = state.index.nodes.get(domainPath);
      const from = state.index.nodes.get(fromPath)?.basename;
      const to = state.index.nodes.get(toPath)?.basename;
      if (domain?.kind !== "domain" || !from || !to) throw new Error("研究方向已变更，请刷新后重试。");
      const file = requireNote(domainPath);
      let before;
      const saved = await vault.process(file, text => {
        before = text;
        const eol = text.includes("\r\n") ? "\r\n" : "\n";
        const lines = text.split(/\r?\n/);
        const start = lines.findIndex(line => line.trimEnd() === "## 方向");
        if (start < 0) throw new Error("大类别缺少方向索引。");
        let end = lines.findIndex((line, index) => index > start && /^#{1,2}\s/.test(line));
        if (end < 0) end = lines.length;
        const slots = [];
        for (let index = start + 1; index < end; index++) {
          if (!/^\s*[-*+]\s+\[\[[^\]]+\]\]\s*$/.test(lines[index])) continue;
          const [basename] = model.sectionNoteLinks("## 方向\n" + lines[index], ["## 方向"]);
          if (domain.hierarchyLinks.includes(basename)) slots.push({ index, basename, line: lines[index] });
        }
        const original = slots.findIndex(item => item.basename === from);
        const target = slots.findIndex(item => item.basename === to);
        if (original < 0 || target < 0) throw new Error("请先将方向链接整理成单独的列表项。");
        const ordered = slots.map(item => item.line);
        ordered.splice(target, 0, ...ordered.splice(original, 1));
        slots.forEach((item, index) => { lines[item.index] = ordered[index]; });
        return lines.join(eol);
      });
      return () => serial(async () => {
        if (fileAt(domainPath) !== file) throw new Error("大类别已移动或替换，无法撤销。");
        await vault.process(file, text => {
          if (text !== saved) throw new Error("大类别索引已更新，无法安全撤销排序。");
          return before;
        });
      });
    });
  }

  async function moveDirection(notePath, targetDomain, expectedSource) {
    return serial(async () => {
      const pending = (await readJournal()).find(op => op.kind === "direction-move" && op.notePath === notePath);
      if (pending) {
        if (pending.targetDomain !== targetDomain) throw new Error("请先从首页恢复这条未完成的方向移动。");
        return finishDirectionMove(pending);
      }
      const state = await snapshot();
      const direction = state.index.nodes.get(notePath);
      const domains = paperDomains(state);
      if (direction?.kind !== "direction" || !domains.some(domain => domain.path === targetDomain))
        throw new Error("研究方向或目标大类别已不存在。");
      const owners = domains.filter(domain => state.index.nodes.get(domain.path).hierarchyLinks.includes(direction.basename));
      if (owners.length > 1) throw new Error("多个大类别引用了此方向，请先检查方向索引。");
      const sourceDomain = owners[0]?.path;
      if (expectedSource && sourceDomain !== expectedSource) throw new Error("方向的所属领域已改变，无法撤销。");
      if (sourceDomain === targetDomain) return;
      if (sourceDomain) unlinkDirection(await vault.read(requireNote(sourceDomain)), direction.basename);
      const operation = { id: randomUUID(), kind: "direction-move", stage: "pending", createdAt: new Date().toISOString(),
        notePath, directionBase: direction.basename, sourceDomain, targetDomain };
      await saveOperation(operation);
      await finishDirectionMove(operation);
    });
  }
  async function rebuildDirection(dir, { allowMissing = false, expectedPaper } = {}) {
    const state = await snapshot();
    const node = [...state.index.nodes.values()].find((n) => dirname(n.path) === dir && model.isPaperContainer(n, state.schema));
    if (!node && allowMissing) return false;
    if (!node) throw new Error(`找不到方向索引：${dir}`);
    if (expectedPaper && (!node.children.includes(expectedPaper) || state.index.nodes.get(expectedPaper)?.kind !== "paper"))
      throw new Error("未能确认论文归属，已保留原方向索引。");
    const columns = state.schema.kinds[node.kind]?.index_columns || state.schema.kinds.direction?.index_columns;
    const section = model.buildIndexSection(node, state.index.nodes, columns);
    await vault.process(requireNote(node.path), (text) => {
      if (expectedPaper && text !== state.records.find(r => r.path === node.path)?.content)
        throw new Error("方向索引已在其他地方修改，请重新载入。");
      const headings = markdownHeadings(text);
      const at = headings.findIndex(heading => heading.level === 2 && heading.name === "论文");
      if (model.patchDirectionTable) return model.patchDirectionTable(text, section, headings, at);
      if (at < 0) return text.trimEnd() + "\n\n" + section;
      const next = headings.slice(at + 1).find(heading => heading.level <= 2);
      const suffix = next ? "\n" + text.slice(next.start) : "";
      const rebuilt = text.slice(0, headings[at].start) + section + suffix;
      return text.includes("\r\n") ? rebuilt.replace(/\r?\n/g, "\r\n") : rebuilt;
    });
    return true;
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
  function duplicateError(duplicates) {
    const error = new Error("发现可能重复的论文，请先核对已有笔记。");
    error.duplicates = duplicates;
    return error;
  }

  async function findPaperIdentityMatches(state, { title, doi, arxiv, authors, bytes, pdfHash, ignore }) {
    const incoming = identityOf({ title, doi, arxiv, authors });
    const matches = [];
    for (const record of state.records) {
      const node = state.index.nodes.get(record.path);
      if (node?.kind !== "paper" || ignore.has(record.path)) continue;
      const fm = model.parseFrontmatter(record.content);
      const reasons = paperIdentityMatches(incoming, identityOf({ ...fm, title: node.title }));
      if (bytes) {
        const linked = linkedPdfPath(record.path, fm.pdf == null ? record.basename + ".pdf" : fm.pdf);
        const pdf = linked && fileAt(linked);
        // Identical bytes imply equal size. Use metadata to avoid reading the whole PDF library.
        if (pdf && !pdf.children && (pdf.stat?.size == null || pdf.stat.size === bytes.byteLength)) {
          try {
            if (hash(await vault.readBinary(pdf)) === pdfHash) reasons.push("PDF 内容相同");
          } catch (error) {
            if (fileAt(linked) === pdf) throw error;
          }
        }
      }
      if (reasons.length) matches.push({ path: record.path, title: node.title, year: node.year, reasons, hasPdf: !!fileAt(linkedPdfPath(record.path, fm.pdf) || "") });
    }
    return matches;
  }

  async function checkPaperIdentity({ title, doi, arxiv, authors, bytes } = {}) {
    return findPaperIdentityMatches(await snapshot({ hierarchy: false }), {
      title, doi, arxiv, authors, bytes, pdfHash: bytes ? hash(bytes) : null, ignore: new Set(),
    });
  }

  const withLegacyDefaultImportance = text => text.replace(/^---\nreading:/, "---\nimportance: 1\nreading:");
  const matchesImportHash = (text, expected) => hash(text) === expected || hash(withLegacyDefaultImportance(text)) === expected;
  async function importPaper(payload) {
    return serial(async () => {
      const { file, year, slug: baseSlug, autoSlug, newDirection } = payload;
      if (!/^\d{4}$/.test(String(year)) || !/^[a-z0-9][a-z0-9-]*$/.test(baseSlug || "")) throw new Error("请填写四位年份和英文文件名，例如 2026、my-paper。");
      const state = await snapshot();
      const classification = newDirection ? planClassification(newDirection, state) : null;
      let direction = directions(state).find(d => payload.directionPath && !classification
        ? d.path === payload.directionPath
        : d.name === (classification?.dirName || payload.dirName));
      if (!direction && payload.directionPath && !classification) throw new Error("请选择有效的研究方向。");
      if (!direction && !newDirection && payload.dirName !== "_unfiled") throw new Error("这个研究方向已不存在，请重新选择。");
      const bytes = file ? await file.arrayBuffer() : null;
      const pdfHash = bytes ? hash(bytes) : null;
      const operations = await readJournal();
      const pending = new Map(operations.filter(o => o.kind === "import").map(o => [o.notePath, o]));
      const identity = identityOf(payload);
      const ignore = new Set(payload.confirmedDuplicates || []);
      if (direction) {
        for (const record of state.records) {
          const retry = pending.get(record.path);
          if (!retry || retry.direction !== dirname(direction.path) || retry.pdfHash !== pdfHash) continue;
          const { slug } = model.parseFrontmatter(record.content);
          if (!slug || (slug !== baseSlug && !autoSlug)) continue;
          const note = model.buildPaperNote({ ...payload, doi: identity.doi, arxiv: identity.arxiv,
            dirName: direction.name, slug, pdfName: retry.pdfPath?.split("/").pop() });
          if (matchesImportHash(note.text, retry.noteHash)) ignore.add(record.path);
        }
      }
      const duplicates = await findPaperIdentityMatches(state, {
        title: payload.title || baseSlug, doi: identity.doi, arxiv: identity.arxiv, authors: payload.authors, bytes, pdfHash, ignore,
      });
      if (duplicates.length) throw duplicateError(duplicates);

      if (classification)
        direction = { name: classification.dirName, path: classification.directionPath, label: classification.namedDirection.label };
      else if (!direction) {
        direction = { name: "_unfiled", path: `${paperRoot(state.schema)}/_unfiled/【索引】_unfiled.md`, label: "待归档" };
      }
      const dir = dirname(direction.path);
      const reservedNames = new Set([...pending.keys()].map(path => path.split("/").pop().slice(0, -3)));
      let folderPath, notePath, pdfPath, text, noteHash, operation;
      for (let attempt = 1; ; attempt++) {
        const suffix = attempt === 1 ? "" : "-" + attempt;
        const slug = suffix ? baseSlug.slice(0, 80 - suffix.length).replace(/-+$/, "") + suffix : baseSlug;
        const pdfName = file ? `【${year}】${slug}.pdf` : "";
        const note = model.buildPaperNote({ ...payload, doi: identity.doi, arxiv: identity.arxiv, dirName: direction.name, slug, pdfName });
        text = note.text;
        noteHash = hash(text);
        folderPath = `${dir}/${note.folderName}`;
        notePath = `${folderPath}/${note.folderName}.md`;
        pdfPath = pdfName ? `${folderPath}/${pdfName}` : null;
        operation = pending.get(notePath);
        if (operation || !autoSlug) break;
        if (!reservedNames.has(note.folderName) && !state.index.byBasename.has(note.folderName) && !fileAt(folderPath) && !await vault.adapter.exists(folderPath)) break;
      }
      if (operation) {
        if (operation.classification && classification && (operation.classification.targetDomain !== classification.targetDomain ||
          operation.classification.directionPath !== classification.directionPath))
          throw new Error("导入的分类与上次不同，请先完成或撤销上次导入。");
        if (operation.noteHash !== noteHash && matchesImportHash(text, operation.noteHash)) {
          text = withLegacyDefaultImportance(text);
          noteHash = hash(text);
        }
        if (operation.noteHash !== noteHash || operation.pdfHash !== pdfHash)
          throw new Error("这个位置有未完成的导入，请用原来的内容继续，或在“恢复未完成操作”中撤销后重新导入。");
      } else {
        if (fileAt(folderPath) || fileAt(notePath)) throw new Error("这篇笔记的文件夹已存在，请打开已有笔记或换一个文件名。");
        operation = { id: randomUUID(), kind: "import", createdAt: new Date().toISOString(), stage: "pending",
          folderPath, notePath, pdfPath, noteHash, pdfHash, direction: dir,
          classification, initializeUnfiled: !classification && direction.name === "_unfiled" && !fileAt(direction.path) };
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
        await finishImportedIndexes(operation);
        if (plugin.recordActivity) await plugin.recordActivity("added", "import:" + operation.id);
        await finishOperation(operation.id);
        return { notePath, pdfPath, folderPath, direction };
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
      await rebuildDirection(operation.direction, { allowMissing: true });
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
  async function finishImportedIndexes(operation) {
    if (operation.classification) {
      const plan = operation.classification;
      const latest = await snapshot();
      const validated = planClassification({
        domainPath: plan.namedDomain ? "" : plan.targetDomain,
        domain: plan.namedDomain?.label,
        direction: plan.namedDirection.label,
      }, latest);
      if (validated.directionPath !== plan.directionPath || validated.targetDomain !== plan.targetDomain)
        throw new Error("分类路径已变化，请核对已写入的笔记。");
      await createClassification(validated, latest);
    } else if (operation.initializeUnfiled) await ensurePaperStructure({ withIndexes: true });
    // The desktop table writer requires an indexed child before replacing rows.
    // Obsidian may still be indexing the newly created note at this point.
    await rebuildDirection(operation.direction,
      model.patchDirectionTable ? { expectedPaper: operation.notePath } : undefined);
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
      await finishImportedIndexes(operation);
      if (plugin.recordActivity) await plugin.recordActivity("added", "import:" + operation.id);
      await finishOperation(id);
    });
  }
  async function createResearchNote(kind, title, options = {}) {
    return serial(async () => {
      const sc = await schema();
      const clean = String(title || "").trim();
      if (!clean || /[\\/:*?"<>|#\[\]\n\r]/.test(clean)) throw new Error("请填写不含路径符号的名称。");
      const links = await researchPaperLinks(options.paperPaths, sc);
      if (!vault.getMarkdownFiles().length) await ensurePaperStructure();
      const root = sc.kinds[kind]?.root_dir || (kind === "topic" ? "deep-research" : "ideas");
      const libraryPath = `${root}/【索引】${kind === "topic" ? "深度调研专题总览" : "Ideas"}.md`;
      const parentPath = String(options?.parentPath || "").trim();
      const asPackage = !!options?.asPackage;
      let targetDir = root;
      let parentBasename = "";
      let needsParentField = false;
      if (parentPath) {
        const parentFile = requireNote(parentPath);
        const parentFm = model.parseFrontmatter(await vault.read(parentFile));
        const parentKind = parentFm.kind || model.kindOfPath(sc, parentPath);
        const libKind = kind === "topic" ? "topic_library" : "idea_library";
        const pkgKind = kind === "topic" ? "topic_package" : "idea_package";
        if (parentKind !== libKind) {
          parentBasename = parentPath.split("/").pop().replace(/\.md$/i, "");
          needsParentField = true;
          const parentDir = dirname(parentPath);
          if (parentDir === root || parentDir.startsWith(root + "/")) {
            if (parentKind === pkgKind || parentKind === "topic" || (parentKind === "idea" && parentDir !== root)) {
              targetDir = parentDir;
            }
          }
        }
      }
      const noteKind = asPackage ? (kind === "topic" ? "topic_package" : "idea_package") : kind;
      const notePath = asPackage
        ? `${targetDir}/${clean}/【索引】${clean}.md`
        : kind === "topic"
          ? `${targetDir}/${clean}/【Deep Research】${clean}.md`
          : `${targetDir}/【idea】${clean}.md`;
      if (fileAt(notePath)) throw new Error("同名笔记已存在，请打开它继续编辑。");
      await mkdir(dirname(libraryPath));
      if (!fileAt(libraryPath)) await vault.create(libraryPath, `---\nkind: ${kind === "topic" ? "topic_library" : "idea_library"}\ntitle: "${libraryPath.split('/').pop().slice(0, -3)}"\n---\n`);
      await mkdir(dirname(notePath));
      const escapedTitle = clean.replace(/'/g, "''");
      const fmTitle = asPackage ? `【索引】${escapedTitle}` : kind === "topic" ? `【Deep Research】${escapedTitle}` : `【idea】${escapedTitle}`;
      const lines = [
        "---",
        `kind: ${noteKind}`,
        `title: '${fmTitle}'`,
      ];
      if (needsParentField && parentBasename) lines.push(`parent: "[[${parentBasename}]]"`);
      if (kind === "idea") lines.push(`stage: ${DEFAULT_IDEA_STAGE}`);
      lines.push("---", "");
      const linksSection = links.length ? "## 参考论文\n\n" + links.map(name => `- [[${name}]]`).join("\n") + "\n\n" : "";
      const originalNotes = kind === "idea" ? String(options.readingNotes || "").trim() : "";
      const notesSection = originalNotes ? "## 来自阅读随记\n\n" + originalNotes + "\n\n" : "";
      const firstTask = kind === "idea" ? String(options.firstTask || "").trim() : "";
      if (/[\r\n]/.test(firstTask)) throw new Error("请用一行文字描述下一步实验。");
      const body = (asPackage ? `# ${clean}\n\n` : kind === "topic"
        ? "## 研究问题\n\n## 论文与发现\n\n"
        : "## 研究目标\n\n## 待办\n\n" + (firstTask ? "- [ ] " + firstTask + "\n\n" : "")) + linksSection + notesSection;
      await vault.create(notePath, lines.join("\n") + "\n" + body);
      return notePath;
    });
  }
  async function researchPaperLinks(paths, sc) {
    const links = [];
    for (const path of new Set(paths || [])) {
      const file = requireNote(path);
      const fm = model.parseFrontmatter(await vault.read(file));
      if ((fm.kind || model.kindOfPath(sc, path)) !== "paper" || /[|#\[\]\r\n]/.test(path))
        throw new Error("所选引用包含无法使用的论文路径。");
      links.push(path.slice(0, -3));
    }
    return links;
  }

  function addTopicPapers(path, paperPaths) {
    return serial(async () => {
      const sc = await schema();
      const file = requireNote(path);
      const links = await researchPaperLinks(paperPaths, sc);
      let before;
      let added = 0;
      const saved = await vault.process(file, text => {
        const fm = model.parseFrontmatter(text);
        if ((fm.kind || model.kindOfPath(sc, path)) !== "topic" || fm.archived) throw new Error("该专题不可添加论文。");
        before = text;
        let next = text;
        for (const target of links) {
          const updated = withIndexLink(next, "## 参考论文", target);
          if (updated !== next) added++;
          next = updated;
        }
        return next;
      });
      return { added, undo: added ? () => serial(async () => {
        if (fileAt(file.path) !== file) throw new Error("专题已删除或替换，无法撤销。");
        await vault.process(file, text => {
          if (text !== saved) throw new Error("专题已更新，无法安全撤销本次关联。");
          return before;
        });
      }) : null };
    });
  }

  function trashResearchNote(path, expected) {
    return serial(async () => {
      const file = requireNote(path);
      const sc = await schema();
      const kind = model.parseFrontmatter(expected).kind || model.kindOfPath(sc, path);
      if (!["topic", "idea"].includes(kind)) throw new Error("请选择专题或想法。");
      const backup = `${dirname(journalPath)}/backups/${randomUUID()}/${path}`;
      await mkdir(dirname(backup), true);
      await vault.adapter.write(backup, expected);
      if (await vault.adapter.read(backup) !== expected) throw new Error("备份校验失败，已停止删除。");
      if (await vault.read(file) !== expected || fileAt(path) !== file)
        throw new Error("笔记已更改，请关闭并重新选择。");
      await vault.trash(file, false);
    });
  }

  async function replacePdf(notePath, file, { confirmedDuplicates = [] } = {}) {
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
      const newHash = hash(bytes);
      const duplicates = await findPaperIdentityMatches(await snapshot({ hierarchy: false }), {
        bytes, pdfHash: newHash, ignore: new Set([notePath, ...confirmedDuplicates]),
      });
      if (duplicates.length) throw duplicateError(duplicates);
      const id = randomUUID();
      const backupDir = `${dirname(journalPath)}/backups/${id}`;
      await mkdir(backupDir, true);
      const oldFile = fileAt(pdfPath);
      const oldBytes = oldFile ? await vault.readBinary(oldFile) : null;
      if (oldBytes) await vault.adapter.writeBinary(`${backupDir}/original.pdf`, oldBytes);
      await vault.adapter.write(`${backupDir}/note.md`, before);
      const operation = { id, kind: "pdf", createdAt: new Date().toISOString(), notePath, pdfPath, oldPdf, pdfName,
        beforeHash: hash(before), oldHash: oldBytes ? hash(oldBytes) : null, newHash, backupDir,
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
  const moveFields = text => {
    const fm = model.parseFrontmatter(text);
    return [fm.direction || "", fm.sub_directions || ""];
  };
  const matchesMoveFields = (text, expected) => moveFields(text).every((value, index) => value === expected[index]);

  async function movePaperInternal(notePath, targetIndexPath, { requireUndo = false, undo } = {}) {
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
    const file = requireNote(notePath);
    const before = await vault.read(file);
    const sourceIndexPath = directions(state).find(dir => dirname(dir.path) === oldDir)?.path;
    if (requireUndo && !sourceIndexPath) throw new Error("原方向缺少索引，暂时无法撤销。可从论文菜单手动移动。");
    if (undo && (file !== undo.file || !matchesMoveFields(before, undo.expected)))
      throw new Error("论文的方向或文件已变更，无法安全撤销。");
    const id = randomUUID();
    const backupDir = `${dirname(journalPath)}/backups/${id}`;
    await mkdir(backupDir, true);
    await vault.adapter.write(`${backupDir}/note.md`, before);
    const operation = { id, kind: "move", createdAt: new Date().toISOString(), notePath, newNotePath, oldFolder, newFolder,
      oldDir, newDir, targetIndexPath, targetBase: target.basename, beforeTitle: model.parseFrontmatter(before).title || "",
      backupDir, stage: "pending", restoreMoveFields: undo?.before };
    await saveOperation(operation);
    try {
      await app.fileManager.renameFile(fileAt(oldFolder), newFolder);
      const expected = await finishMove(operation);
      return { notePath: newNotePath, oldFolder, newFolder, skipped: false,
        undo: sourceIndexPath && { notePath: newNotePath, sourceIndexPath, file, before: moveFields(before), expected } };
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
    const saved = await vault.process(requireNote(operation.newNotePath), (text) => {
      if (operation.restoreMoveFields) {
        const [direction, related] = operation.restoreMoveFields;
        const restored = model.patchScalarField(text, "direction", direction ? JSON.stringify(direction) : null);
        return model.patchScalarField(restored, "sub_directions", related);
      }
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
    plugin.chatSessions?.rename(operation.oldFolder, operation.newFolder);
    await plugin.paperDrafts?.rename(operation.oldFolder, operation.newFolder);
    await plugin.discovery?.rekey(operation.oldFolder, operation.newFolder);
    await plugin.saveData(plugin.settings);
    await rebuildDirection(operation.oldDir);
    await rebuildDirection(operation.newDir);
    await finishOperation(operation.id);
    return moveFields(saved);
  }
  async function movePaper(notePath, targetIndexPath, options) { return serial(() => movePaperInternal(notePath, targetIndexPath, options)); }
  async function undoPaperMove(undo) {
    return serial(() => movePaperInternal(undo.notePath, undo.sourceIndexPath, { undo }));
  }
  async function movePapers(notePaths, targetIndexPath, options) {
    return serial(async () => {
      const results = [];
      for (const path of [...new Set(notePaths)]) {
        try { results.push({ path, ok: true, ...await movePaperInternal(path, targetIndexPath, options) }); }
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
    let localPath = source?.path;
    if (!localPath && typeof source?.arrayBuffer === "function") {
      try { localPath = require("electron").webUtils?.getPathForFile(source); }
      catch (_) { /* An in-memory File has no local path. */ }
    }
    if (typeof localPath === "string" && isAbsolute(localPath) && await fs.access(localPath).then(() => true, () => false))
      return localPath;
    if (typeof source?.arrayBuffer === "function") {
      return Buffer.from(await source.arrayBuffer());
    }
    throw new Error("请选择有效的 .pinakes.zip 或 .zip 文件。");
  }
  async function defaultBundlePath(mode = "notes", purpose = "backup") {
    const safeName = (vault.getName?.() || "Pinakes").replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "") || "Pinakes";
    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(value => String(value).padStart(2, "0")).join("");
    const fileName = `Pinakes-${purpose === "share" ? "share" : safeName}-${stamp}-${time}-${mode === "full" ? "full" : "notes"}-${randomUUID().slice(0, 8)}.pinakes.zip`;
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
  async function collectPortablePaths(includeBinary, includeAiGuide) {
    const found = new Set();
    const include = path => {
      if (!includeAiGuide && /(?:^|\/)agents\.md$|^_pinakes\/ai-guide\.md$/i.test(path)) return false;
      return !path.split("/").includes(".gitignore") && isPortableVaultPath(path, { includeBinary });
    };
    const listed = typeof vault.getFiles === "function" ? vault.getFiles() : vault.getMarkdownFiles();
    for (const f of listed) {
      if (include(f.path)) found.add(f.path);
    }
    // Also check binaries directly on disk when localVaultPath is present (covers vaults or adapters where getFiles lags).
    const base = localVaultPath();
    if (includeBinary && base) {
      const walk = async (rel) => {
        let items = [];
        try { items = await fs.readdir(rel ? joinPath(base, rel) : base, { withFileTypes: true }); }
        catch (error) {
          throw new Error(`无法读取目录 ${rel || base}（${error.code || error.message}）`);
        }
        for (const item of items) {
          const next = rel ? `${rel}/${item.name}` : item.name;
          if (item.isDirectory()) {
            if ([".obsidian", ".trash", ".git", ".local", "node_modules", "raw", "backups", "__MACOSX"].includes(item.name)) continue;
            if (item.name.startsWith(".")) continue;
            await walk(next);
          } else if (item.isFile() && include(next)) {
            found.add(next);
          }
        }
      };
      await walk("");
    }
    for (const extra of ["_schema/kinds.yml", "_schema/fields.yml", "_schema/.compiled.json"]) {
      if (await vault.adapter.exists(extra)) found.add(extra);
    }
    return [...found].sort();
  }
  async function shareDirections(state) {
    state ||= await snapshot();
    const byFolder = new Map();
    for (const node of state.index.nodes.values()) {
      if (node.kind !== "paper") continue;
      const folder = dirname(dirname(node.path));
      if (!byFolder.has(folder)) byFolder.set(folder, []);
      byFolder.get(folder).push({ path: node.path, title: node.title });
    }
    return directions(state).filter(dir => state.index.nodes.get(dir.path)?.kind === "direction" && byFolder.has(dirname(dir.path)))
      .map(dir => ({ ...dir, papers: byFolder.get(dirname(dir.path)).sort((a, b) => a.title.localeCompare(b.title)) }));
  }

  async function sharePdfStat(path, file) {
    const base = localVaultPath();
    if (!base) return file.stat || await vault.adapter.stat?.(path) || {};
    const root = await fs.realpath(base);
    const absolute = joinPath(root, path);
    const real = await fs.realpath(absolute);
    const location = relative(root, real);
    if (location === ".." || location.startsWith(".." + sep) || isAbsolute(location))
      throw new Error(`PDF 指向研究库外的文件，请核对后再分享：${path}`);
    const stat = await fs.stat(real);
    if (!stat.isFile()) throw new Error(`PDF 文件无法读取：${path}`);
    return { size: stat.size, mtime: stat.mtimeMs, ctime: stat.ctimeMs, real };
  }

  async function buildSharePlan(directionPath, includePdf, paperPath) {
    const state = await snapshot();
    const direction = state.index.nodes.get(directionPath);
    if (direction?.kind !== "direction" || !isPortableVaultPath(directionPath))
      throw new Error("请选择要分享的论文方向。");
    const folder = dirname(directionPath);
    const records = state.records.filter(record => dirname(dirname(record.path)) === folder &&
      state.index.nodes.get(record.path)?.kind === "paper" && isPortableVaultPath(record.path) &&
      (!paperPath || record.path === paperPath));
    if (!records.length) throw new Error("这个方向还没有可分享的论文。");
    const sharedNames = new Set(records.map(record => record.basename));
    const notes = new Map(), pdfs = new Map(), nodes = new Map();
    const pdfStamp = ({ size, mtime, ctime }) => [size ?? null, mtime ?? null, ctime ?? null];
    for (const record of records) {
      const fm = model.parseFrontmatter(record.content);
      const naming = record.basename.match(/^【(\d{4})】(.+)$/);
      if (!naming || dirname(record.path).split("/").pop() !== record.basename)
        throw new Error(`论文路径不符合论文库结构：${record.path}`);
      const node = { ...state.index.nodes.get(record.path), year: naming[1], slug: naming[2],
        summary: safeBody(fm.summary || "", sharedNames) };
      nodes.set(record.path, node);
      const path = includePdf && linkedPdfPath(record.path, fm.pdf);
      const pdf = path && isPortableVaultPath(path) && fileAt(path);
      if (pdf && !pdf.children) {
        const stat = await sharePdfStat(path, pdf);
        pdfs.set(path, { stat, stamp: pdfStamp(stat) });
      }
      notes.set(record.path, sharePaperNote(record.content, fm, node, direction, pdfs.has(path) ? fm.pdf : "", sharedNames));
    }
    const root = paperRoot(state.schema);
    const library = indexName(root);
    let domain = state.index.nodes.get(direction.parent);
    if (domain?.kind !== "domain" || !isPortableVaultPath(domain.path)) {
      const basename = indexName("分享资料");
      domain = { path: `${root}/${basename}.md`, basename, title: "分享资料" };
      // Keep the generated domain separate from any existing domain or the library entry.
      for (let n = 2; state.index.byBasename.has(domain.basename); n++) {
        domain.basename = indexName("分享资料 " + n);
        domain.path = `${root}/${domain.basename}.md`;
      }
    }
    notes.set(overviewPath, indexNote("root", indexName("研究总览"), `## 大类别

- [[${library}]]
`));
    notes.set(`${root}/${library}.md`, indexNote("library", library, `## 大类别

- [[${domain.basename}]]
`));
    notes.set(domain.path, indexNote("domain", domain.title, `## 方向

- [[${direction.basename}]]
`));
    notes.set(direction.path, indexNote("direction", direction.title, model.buildIndexSection(
      { children: records.map(record => record.path) }, nodes, state.schema.kinds.direction?.index_columns)));
    const paths = [...notes.keys(), ...pdfs.keys()].sort();
    const planKey = hash(JSON.stringify(paths.map(path => [path, notes.has(path) ? hash(notes.get(path)) : pdfs.get(path).stamp])));
    const bytes = [...notes.values()].reduce((sum, note) => sum + Buffer.byteLength(note), 0) +
      [...pdfs.values()].reduce((sum, item) => sum + (item.stat.size || 0), 0);
    return { paths, files: paths, planKey, bytes, complete: [...pdfs.values()].every(item => Number.isFinite(item.stat.size)),
      paperCount: records.length, pdfCount: pdfs.size,
      async read(path) {
        if (notes.has(path)) return Buffer.from(notes.get(path), "utf8");
        const file = fileAt(path);
        const expected = JSON.stringify(pdfs.get(path).stamp);
        if (!file) throw new Error("PDF 已移动或删除，请重新核对分享范围。");
        const stat = await sharePdfStat(path, file);
        if (JSON.stringify(pdfStamp(stat)) !== expected)
          throw new Error("PDF 已变化，请重新核对分享范围。");
        const data = stat.real ? await fs.readFile(stat.real) : await readVaultBytes(path);
        const current = await sharePdfStat(path, file);
        if (current.real !== stat.real || JSON.stringify(pdfStamp(current)) !== expected)
          throw new Error("PDF 在导出时发生变化，请重新核对分享范围。");
        return data;
      },
    };
  }

  async function bundleSizes(paths) {
    const entries = [];
    for (let i = 0; i < paths.length; i += 32) {
      entries.push(...await Promise.all(paths.slice(i, i + 32).map(async path => {
        const cached = fileAt(path)?.stat?.size;
        const size = Number.isFinite(cached) ? cached : (await vault.adapter.stat?.(path))?.size;
        return { path, size };
      })));
    }
    return entries;
  }

  async function previewBundleExport({ mode = "full", includeAiGuide = true, purpose = "backup", directionPath, paperPath } = {}) {
    if (purpose === "share") {
      const { read, ...preview } = await buildSharePlan(directionPath, mode === "full", paperPath);
      checkBundleLimits(await bundleSizes([...preview.paths, "pinakes-manifest.json"]));
      return preview;
    }
    const paths = await collectPortablePaths(mode === "full", includeAiGuide);
    const files = [...paths];
    if (includeAiGuide) for (const path of AI_GUIDE_PATHS) if (!files.includes(path)) files.push(path);
    const entries = await bundleSizes(paths);
    checkBundleLimits([...entries, ...files.filter(path => !paths.includes(path)).map(path => ({ path })), { path: "pinakes-manifest.json" }]);
    const bytes = entries.reduce((total, entry) => total + (entry.size || 0), 0);
    return { paths, files: files.sort(), bytes: bytes + (files.length - paths.length) * Buffer.byteLength(SELF_CONTAINED_AI_GUIDE),
      complete: entries.every(entry => Number.isFinite(entry.size)) };
  }

  async function exportBundle({ mode = "notes", includeAiGuide = true, outputPath = undefined, onProgress = null,
    expectedPaths = null, purpose = "backup", directionPath, paperPath, expectedSharePlan = null, signal } = {}) {
    return serial(async () => {
      const includeBinary = mode === "full";
      signal?.throwIfAborted();
      const share = purpose === "share";
      const guide = !share && includeAiGuide;
      const plan = share ? await buildSharePlan(directionPath, includeBinary, paperPath) : null;
      if (expectedSharePlan && plan?.planKey !== expectedSharePlan)
        throw new Error("分享内容已变化，请核对更新后的清单再导出。");
      const targetPath = outputPath === undefined ? await defaultBundlePath(mode, purpose) : outputPath;
      if (outputPath === undefined && !targetPath) throw new Error("找不到压缩包保存目录。");
      const tmpPath = targetPath ? `${targetPath}.tmp-${process.pid}-${Date.now()}` : null;
      const paths = plan?.paths || await collectPortablePaths(includeBinary, guide);
      if (expectedPaths && (expectedPaths.length !== paths.length || paths.some((path, i) => path !== expectedPaths[i])))
        throw new Error("文件范围已变化，请核对更新后的清单再导出。");
      const entries = await bundleSizes(paths);
      const extra = guide ? AI_GUIDE_PATHS.filter(path => !paths.includes(path)).map(path => ({ path })) : [];
      checkBundleLimits([...entries, ...extra, { path: "pinakes-manifest.json" }]);
      signal?.throwIfAborted();
      const writer = await createZipWriter(tmpPath, { signal });
      const manifestFiles = [];
      let paperCount = 0;
      let pdfCount = 0;
      try {
        const total = paths.length + (guide ? 1 : 0);
        let done = 0;
        let bytesDone = 0;
        for (const relPath of paths) {
          signal?.throwIfAborted();
          let item;
          if (tmpPath && !plan && canStreamBundleFile(relPath) && localVaultPath()) {
            const base = await fs.realpath(localVaultPath());
            const real = await fs.realpath(joinPath(base, relPath));
            const location = relative(base, real);
            if (location === ".." || location.startsWith(".." + sep) || isAbsolute(location))
              throw new Error(`附件指向知识库外部：${relPath}`);
            let reported = 0;
            item = await writer.addStoredFile(relPath, real, (position) => {
              if (position - reported < 4 * 1024 * 1024) return;
              reported = position;
              onProgress?.({ done, total, current: relPath, bytesDone: bytesDone + position });
            });
          } else {
            const buf = await (plan ? plan.read(relPath) : readVaultBytes(relPath));
            if (!buf) throw new Error(`文件已移动或删除，请重新核对清单：${relPath}`);
            await writer.addFile(relPath, buf);
            item = { size: buf.length, sha256: sha256(buf) };
          }
          manifestFiles.push({ path: relPath, ...item });
          if (/^papers\/[^/]+\/【\d{4}】[^/]+\/【\d{4}】[^/]+\.md$/.test(relPath)) paperCount++;
          if (/\.pdf$/i.test(relPath)) pdfCount++;
          done++;
          bytesDone += item.size;
          if (onProgress) onProgress({ done, total, current: relPath, bytesDone });
        }
        if (guide) {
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
          if (onProgress) onProgress({ done, total, current: "_pinakes/AI-GUIDE.md", bytesDone });
        }
        const manifest = {
          format: "pinakes-bundle",
          version: 1,
          mode: includeBinary ? "full" : "notes",
          includeAiGuide: !!guide,
          purpose: share ? "share" : "backup",
          createdAt: new Date().toISOString(),
          sourceVault: share ? "Pinakes 分享" : vault.getName?.() || "Pinakes",
          stats: { papers: paperCount, pdfs: pdfCount, files: manifestFiles.length },
          files: manifestFiles,
        };
        await writer.addFile("pinakes-manifest.json", Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8"));
        const result = await writer.finish();
        signal?.throwIfAborted();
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
        if (tmpPath) await fs.unlink(tmpPath).catch(() => {});
        if (signal?.aborted) throw new Error("导出已取消。", { cause: error });
        throw new Error(`打包导出失败：${error.message}`);
      }
    });
  }
  async function previewBundleImport(source) {
    const resolved = await resolveBundleSource(source);
    const reader = await openZipReader(resolved);
    try {
      const preview = await inspectBundle(reader);
      const pending = (await readJournal()).find((o) => o.kind === "bundle" && o.fingerprint === preview.fingerprint);
      return { ...preview, pending: !!pending };
    } finally {
      await reader.close();
    }
  }
  async function inspectBundleIdentities(reader, added, manifestHash) {
    const state = await snapshot({ hierarchy: false, reuseRecords: true });
    const incoming = added.filter(entry => entry.path.endsWith(".md") && model.kindOfPath(state.schema, entry.path) === "paper");
    if (!incoming.length) return [];
    const local = state.records.filter(record => state.index.nodes.get(record.path)?.kind === "paper");
    if (!local.length) return [];
    const candidatesByKey = new Map(), localPdfs = new Map();
    const identityKeys = identity => [["doi", identity.doi], ["arxiv", identity.arxiv], ["title", identity.title]]
      .filter(([, value]) => value).map(([field, value]) => `${field}:${value}`);
    for (const record of local) {
      const fm = model.parseFrontmatter(record.content);
      const identity = identityOf(fm);
      const pdf = linkedPdfPath(record.path, fm.pdf);
      const item = { path: record.path, title: fm.title || record.basename, identity };
      for (const key of identityKeys(identity)) {
        if (!candidatesByKey.has(key)) candidatesByKey.set(key, []);
        candidatesByKey.get(key).push(item);
      }
      const file = pdf && fileAt(pdf);
      if (file && !file.children) localPdfs.set(item, file);
    }
    const pdfDigests = new Map();
    const duplicates = [];
    for (const incomingItem of incoming) {
      const fm = model.parseFrontmatter(await reader.readText(reader.get(incomingItem.path)));
      const identity = identityOf(fm);
      const candidates = new Map();
      for (const key of identityKeys(identity))
        for (const candidate of candidatesByKey.get(key) || []) candidates.set(candidate, paperIdentityMatches(identity, candidate.identity));
      const pdf = linkedPdfPath(incomingItem.path, fm.pdf);
      const expected = pdf && manifestHash.get(pdf);
      const archivePdf = expected && reader.get(pdf);
      if (archivePdf) {
        for (const [item, file] of localPdfs) {
          if (file.stat?.size != null && file.stat.size !== archivePdf.uncompressedSize) continue;
          if (!pdfDigests.has(file)) {
            try { pdfDigests.set(file, hash(await vault.readBinary(file))); }
            catch (error) { if (fileAt(file.path) === file) throw error; }
          }
          if (pdfDigests.get(file) === expected) candidates.set(item, [...(candidates.get(item) || []), "PDF 内容相同"]);
        }
      }
      if (candidates.size) duplicates.push({ path: incomingItem.path, title: fm.title || incomingItem.path,
        matches: [...candidates].map(([item, reasons]) => ({ path: item.path, title: item.title, reasons })) });
    }
    return duplicates;
  }

  async function readSharedDirections(reader, state) {
    const root = paperRoot(state.schema);
    const archiveLibrary = `${root}/${indexName(root)}.md`;
    const index = reader.get(archiveLibrary);
    if (!index) throw new Error("分享包缺少论文库索引。");
    const domains = model.sectionNoteLinks(await reader.readText(index), ["## 大类别"]);
    const ownership = new Map();
    for (const domain of domains) {
      if (!/^【索引】[^/\\\[\]#|]+$/u.test(domain) || domain === indexName(root)) continue;
      const domainPath = `${root}/${domain}.md`;
      const entry = reader.get(domainPath);
      if (!entry) continue;
      for (const direction of model.sectionNoteLinks(await reader.readText(entry), ["## 方向"])) {
        if (!/^【索引】[^/\\\[\]#|]+$/u.test(direction)) continue;
        const dir = `${root}/${direction.slice("【索引】".length)}`;
        const path = `${dir}/${direction}.md`;
        if (!reader.get(path)) continue;
        if (ownership.has(dir)) throw new Error(`分享包为同一个方向声明了多个大类别：${dir}`);
        ownership.set(dir, { dir, path, domainPath });
      }
    }
    const dirs = new Set(reader.entries.flatMap(({ path }) => {
      const parts = path.split("/");
      return parts.length === 4 && parts[0] === root && /^【\d{4}】.+$/.test(parts[2]) && parts[3] === parts[2] + ".md"
        ? [parts.slice(0, 2).join("/")] : [];
    }));
    if (!dirs.size || [...dirs].some(dir => !ownership.has(dir))) throw new Error("分享包缺少论文所属的大类别或方向索引。");
    return [...dirs].map(dir => ownership.get(dir));
  }

  function sharedDirectionLinks(state, item) {
    const root = paperRoot(state.schema);
    const libraryPath = `${root}/${indexName(root)}.md`;
    const overview = state.index.root?.kind === "root" ? state.index.root.path : overviewPath;
    const directionBase = item.path.split("/").pop().slice(0, -3);
    const direction = state.index.nodes.get(item.path);
    const domains = paperDomains(state).map(({ path }) => state.index.nodes.get(path));
    const declared = direction?.declaredParent && state.index.byBasename.get(direction.declaredParent);
    const existing = domains.find(domain => domain.path === direction?.parent) ||
      domains.find(domain => domain.path === declared?.path) ||
      domains.find(domain => domain.hierarchyLinks.includes(directionBase));
    const domainPath = existing?.path || item.domainPath;
    return [
      { parent: overview, child: libraryPath, heading: "## 大类别", kind: "library" },
      { parent: libraryPath, child: domainPath, heading: "## 大类别", kind: "domain" },
      { parent: domainPath, child: item.path, heading: "## 方向", kind: "direction" },
    ];
  }

  async function finishSharedDirection(item) {
    const state = await snapshot();
    const links = sharedDirectionLinks(state, item);
    for (const { child, kind } of links) {
      const node = state.index.nodes.get(child);
      if (node?.kind !== kind || state.index.byBasename.get(node.basename)?.path !== child)
        throw new Error(`无法确认分享包的分类索引：${child}`);
    }
    for (const { parent, child, heading } of links)
      await addIndexLink(parent, heading, state.index.nodes.get(child).basename);
    const verified = await snapshot({ rootPath: links[0].parent });
    for (const { parent, child } of links) {
      if (verified.index.nodes.get(child)?.parent !== parent)
        throw new Error(`方向归属与本地声明冲突，请检查：${child}`);
    }
  }

  async function inspectBundle(reader) {
    let manifest = null;
    const manifestEntry = reader.get("pinakes-manifest.json");
    if (manifestEntry) {
      try { manifest = JSON.parse(await reader.readText(manifestEntry)); }
      catch (_) { throw new Error("导入包的清单文件（pinakes-manifest.json）损坏，无法解析。"); }
      if (manifest.format !== "pinakes-bundle") throw new Error("这不是有效的 Pinakes 知识库包。");
    }
    const portable = reader.entries.filter((e) => e.path !== "pinakes-manifest.json" && isPortableVaultPath(e.path, { includeBinary: true }));
    if (new Set(portable.map((e) => e.path)).size !== portable.length) throw new Error("导入包中有重复的文件路径。");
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
      if (Math.max(entry.compressedSize, entry.uncompressedSize) > bufferLimits.MAX_LENGTH)
        throw new Error(`条目超出当前环境支持的大小：${entry.path}`);
      totalBytes += entry.uncompressedSize;
      const isPdf = /\.pdf$/i.test(entry.path);
      if (/^papers\/[^/]+\/【\d{4}】[^/]+\/【\d{4}】[^/]+\.md$/.test(entry.path)) paperCount++;
      if (isPdf) pdfCount++;
      const localBytes = await readVaultBytes(entry.path);
      const item = { path: entry.path, size: entry.uncompressedSize, isPdf, incomingHash: manifestHash.get(entry.path) || null };
      if (!localBytes) {
        added.push(item);
      } else {
        item.beforeSize = localBytes.length;
        item.beforeHash = sha256(localBytes);
        item.incomingHash ||= sha256(await reader.readBuffer(entry));
        if (item.beforeHash === item.incomingHash) identical.push(item);
        else conflicts.push(item);
      }
    }
    const duplicates = await inspectBundleIdentities(reader, added, manifestHash);
    const purpose = manifest?.purpose === "share" ? "share" : "backup";
    const shareState = purpose === "share" ? await snapshot() : null;
    const sharedDirections = shareState ? await readSharedDirections(reader, shareState) : [];
    const hierarchyRepairs = sharedDirections.filter(item => sharedDirectionLinks(shareState, item).some(({ parent, child }) => {
      const node = shareState.index.nodes.get(child);
      return node?.parent !== parent || !shareState.index.nodes.get(parent)?.hierarchyLinks.includes(node.basename);
    })).map(item => item.path);
    return {
      fingerprint: reader.fingerprint,
      planKey: hash(JSON.stringify([reader.fingerprint, added.map(file => file.path),
        conflicts.map(file => [file.path, file.beforeHash]), identical.map(file => file.path), duplicates, hierarchyRepairs])),
      duplicates,
      format: manifest?.format || "zip",
      mode: manifest?.mode || (pdfCount > 0 ? "full" : "notes"),
      purpose, sharedDirections, hierarchyRepairs,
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
  async function vaultFileHash(path) {
    const bytes = await readVaultBytes(path);
    return bytes === null ? null : sha256(bytes);
  }
  async function checkBundleDiskSpace(files) {
    const base = localVaultPath();
    if (!files.length || !base || typeof fs.statfs !== "function") return;
    const stats = await fs.statfs(base).catch(() => null);
    if (!stats || !(stats.bsize > 0) || stats.bavail < 0) return;
    const required = files.reduce((sum, file) => sum + Math.max(file.size, file.beforeSize || 0), 0);
    if (required > stats.bsize * stats.bavail)
      throw new Error("可用磁盘空间不足，请清理空间后再导入。");
  }
  async function applyBundleFile(reader, item, backupDir) {
    const entry = reader.get(item.path);
    if (!entry) throw new Error(`导入包缺少文件：${item.path}`);
    const data = await reader.readBuffer(entry);
    const incomingHash = sha256(data);
    if (item.incomingHash && item.incomingHash !== incomingHash)
      throw new Error(`导入包清单与文件内容不一致：${item.path}`);
    const beforeHash = item.beforeHash ?? null;
    const currentHash = await vaultFileHash(item.path);
    if (currentHash !== incomingHash) {
      if (currentHash !== beforeHash) return "skipped";
      if (beforeHash !== null) {
        const oldBytes = await readVaultBytes(item.path);
        if (oldBytes === null || sha256(oldBytes) !== beforeHash) return "skipped";
        const targetBak = `${backupDir}/${item.path}`;
        await mkdir(dirname(targetBak), true);
        await vault.adapter.writeBinary(targetBak, oldBytes);
        if (await vaultFileHash(item.path) !== beforeHash) return "skipped";
      }
      await writeImportedFile(item.path, data, beforeHash !== null);
      if (await vaultFileHash(item.path) !== incomingHash)
        throw new Error(`导入后文件校验失败：${item.path}`);
    }
    return beforeHash === null ? "added" : "updated";
  }
  async function importBundle(source, { conflictPolicy = "keep-local", onProgress = null, expectedPreview = null, allowIdentityDuplicates = false, signal } = {}) {
    return serial(async () => {
      if (!["keep-local", "backup-and-replace"].includes(conflictPolicy))
        throw new Error("不支持的冲突处理策略。");
      signal?.throwIfAborted();
      const reader = await openZipReader(await resolveBundleSource(source));
      let operation;
      try {
        operation = (await readJournal()).find((o) => o.kind === "bundle" && o.fingerprint === reader.fingerprint);
        if (!operation) {
          const preview = await inspectBundle(reader);
          if (expectedPreview && preview.planKey !== expectedPreview) throw new Error("本地文件已变化，请核对更新后的预览。");
          if (preview.duplicates.length && !allowIdentityDuplicates)
            throw new Error("导入包有可能重复的论文，请核对预览后确认再继续。");
          const replace = preview.purpose !== "share" && conflictPolicy === "backup-and-replace";
          const files = [...preview.added, ...(replace ? preview.conflicts : [])];
          await checkBundleDiskSpace(files);
          const directions = [...new Set(files
            .map(({ path }) => /^(papers\/[^/]+)\/【\d{4}】[^/]+\/【\d{4}】[^/]+\.md$/.exec(path)?.[1])
            .filter(Boolean))];
          const shared = preview.sharedDirections.filter(item => directions.includes(item.dir) || preview.hierarchyRepairs.includes(item.path));
          for (const { dir } of shared) if (!directions.includes(dir)) directions.push(dir);
          const id = randomUUID();
          const backupDir = replace && preview.conflicts.length ? `${dirname(journalPath)}/backups/bundle-${id}` : "";
          const result = { added: 0, updated: 0, skipped: replace ? 0 : preview.conflicts.length,
            identical: preview.identical.length, backupDir, directionsRebuilt: 0, missingDirections: [] };
          if (!files.length && !shared.length) return result;
          operation = { id, kind: "bundle", createdAt: new Date().toISOString(), fingerprint: reader.fingerprint,
            label: preview.sourceVault, files, directions, shared, nextFile: 0, nextDirection: 0, result };
          await saveOperation(operation);
        } else if (!operation.shared) {
          const manifest = reader.get("pinakes-manifest.json");
          operation.shared = manifest && JSON.parse(await reader.readText(manifest)).purpose === "share"
            ? await readSharedDirections(reader, await snapshot()) : [];
          if (operation.shared.length) {
            operation.nextDirection = 0;
            operation.result.directionsRebuilt = 0;
            operation.result.missingDirections = [];
            for (const { dir } of operation.shared) if (!operation.directions.includes(dir)) operation.directions.push(dir);
          }
          await saveOperation(operation);
        }
        const { files, directions, result } = operation;
        // The original plan survives preview changes. If a write completed before its
        // checkpoint, the imported hash makes retry safe without replacing the backup.
        let bytesDone = files.slice(0, operation.nextFile).reduce((total, item) => total + item.size, 0);
        for (let i = operation.nextFile; i < files.length; i++) {
          signal?.throwIfAborted();
          const item = files[i];
          result[await applyBundleFile(reader, item, result.backupDir)]++;
          operation.nextFile = i + 1;
          await saveOperation(operation);
          bytesDone += item.size;
          if (onProgress) onProgress({ done: operation.nextFile, total: files.length, current: item.path, bytesDone });
        }
        for (let i = operation.nextDirection; i < directions.length; i++) {
          signal?.throwIfAborted();
          const dir = directions[i];
          const shared = operation.shared.find(item => item.dir === dir);
          if (shared) await finishSharedDirection(shared);
          if (await rebuildDirection(dir, { allowMissing: true })) result.directionsRebuilt++;
          else result.missingDirections.push(dir);
          operation.nextDirection = i + 1;
          await saveOperation(operation);
        }
        await finishOperation(operation.id);
        return result;
      } catch (error) {
        if (signal?.aborted) throw new Error(operation ? "导入已暂停，重新选择原迁移包可继续。" : "导入已取消。", { cause: error });
        if (!operation) throw error;
        throw new Error(`导入未完成：${error.message}。请重新选择原迁移包继续导入。`, { cause: error });
      } finally {
        await reader.close();
      }
    });
  }
  async function recoverOperation(id) {
    return serial(async () => {
      const operation = (await readJournal()).find((o) => o.id === id);
      if (!operation) return;
      if (operation.kind === "delete") await finishDelete(operation);
      else if (operation.kind === "move") await finishMove(operation);
      else if (operation.kind === "direction-move") await finishDirectionMove(operation);
      else if (operation.kind === "pdf") {
        if (operation.stage === "committed") await finishOperation(id); else await restorePdf(operation);
      } else throw new Error("请使用对应类型的恢复操作。");
    });
  }
  return { schema, snapshot, invalidateRecord, clear, directions, paperDomains, createPaperClassification, preflightAttachment, confirmAttachment, attachmentIngestPrompt, defaultBundlePath, shareDirections, previewBundleExport, exportBundle, previewBundleImport, importBundle, ensurePaperStructure, rebuildDirection, reverseRelation, importPaper, checkPaperIdentity,
    pendingOperations: readJournal, recoverRelations, cancelImport, finishImport, createResearchNote, addTopicPapers, trashResearchNote,
    replacePdf, movePaper, movePapers, undoPaperMove, reorderDirections, moveDirection, deletePaper, recoverOperation };
}

module.exports = { createLibraryService };
