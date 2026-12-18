"use strict";

const { constants: bufferLimits } = require("buffer");
const { createHash, randomUUID } = require("crypto");
const fs = require("fs/promises");
const os = require("os");
const { isAbsolute, dirname: parentDirectory, join: joinPath } = require("path");
const {
  sha256,
  createZipWriter,
  openZipReader,
  isPortableVaultPath,
  RESEARCH_SCOPE,
  SELF_CONTAINED_AI_GUIDE,
} = require("./library-bundle.js");
const hash = (value) => createHash("sha256").update(typeof value === "string" ? value : Buffer.from(value)).digest("hex");
const dirname = (path) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
function createLibraryService({ app, plugin, model }) {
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
    if (!fileAt(unfiledPath)) await vault.create(unfiledPath, '---\nkind: partition\ntitle: "【索引】_unfiled"\n---\n\n## 论文\n');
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
  async function addIndexLink(path, heading, basename) {
    await vault.process(requireNote(path), (text) => {
      if (model.sectionNoteLinks(text, [heading]).includes(basename)) return text;
      const eol = text.includes("\r\n") ? "\r\n" : "\n";
      const lines = text.split(/\r?\n/);
      const at = lines.findIndex((line) => line.trimEnd() === heading);
      const link = `- [[${basename}]]`;
      if (at < 0) return [text.trimEnd(), "", heading, "", link, ""].join(eol);
      let end = lines.findIndex((line, index) => index > at && /^#{1,2}\s/.test(line));
      if (end < 0) end = lines.length;
      while (end > at + 1 && !lines[end - 1].trim()) end--;
      lines.splice(end, 0, ...(end === at + 1 ? [""] : []), link);
      return lines.join(eol);
    });
  }
  async function createPaperClassification({ domainPath, domain, direction }) {
    return serial(async () => {
      const namedDirection = classificationName(direction);
      const namedDomain = domainPath ? null : classificationName(domain);
      const state = await ensurePaperStructure({ withIndexes: true });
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
      if (!fileAt(targetDomain)) await vault.create(targetDomain, indexNote("domain", namedDomain.label, "## 方向\n"));
      await mkdir(dir);
      if (!fileAt(directionPath)) await vault.create(directionPath, indexNote("direction", namedDirection.label,
        model.buildIndexSection({ children: [] }, state.index.nodes, state.schema.kinds.direction?.index_columns)));
      await addIndexLink(libraryPath, "## 大类别", domainBase);
      await addIndexLink(targetDomain, "## 方向", directionBase);
      return { dirName, path: directionPath, libraryPath };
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

  async function moveDirection(notePath, targetDomain) {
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
      if (sourceDomain === targetDomain) return;
      if (sourceDomain) unlinkDirection(await vault.read(requireNote(sourceDomain)), direction.basename);
      const operation = { id: randomUUID(), kind: "direction-move", stage: "pending", createdAt: new Date().toISOString(),
        notePath, directionBase: direction.basename, sourceDomain, targetDomain };
      await saveOperation(operation);
      await finishDirectionMove(operation);
    });
  }
  async function rebuildDirection(dir, { allowMissing = false } = {}) {
    const state = await snapshot();
    const node = [...state.index.nodes.values()].find((n) => dirname(n.path) === dir && model.isPaperContainer(n, state.schema));
    if (!node && allowMissing) return false;
    if (!node) throw new Error(`找不到方向索引：${dir}`);
    const columns = state.schema.kinds[node.kind]?.index_columns;
    const section = model.buildIndexSection(node, state.index.nodes, columns);
    await vault.process(requireNote(node.path), (text) => {
      const at = text.search(/^## 论文[ \t]*$/m);
      return (at >= 0 ? text.slice(0, at) : text.replace(/\s*$/, "") + "\n\n") + section;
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
  async function importPaper(payload) {
    return serial(async () => {
      const state = await ensurePaperStructure();
      const { file, dirName, year, slug: baseSlug, autoSlug } = payload;
      if (!/^\d{4}$/.test(String(year)) || !/^[a-z0-9][a-z0-9-]*$/.test(baseSlug || "")) throw new Error("请填写四位年份和英文文件名，例如 2026、my-paper。");
      const direction = directions(state).find((d) => d.name === dirName);
      if (!direction) throw new Error("这个研究方向已不存在，请重新选择。");
      // Read the source before making a directory. A source-read failure leaves nothing behind.
      const bytes = file ? await file.arrayBuffer() : null;
      const dir = dirname(direction.path);
      const operations = await readJournal();
      const pending = new Map(operations.filter(o => o.kind === "import").map(o => [o.notePath, o]));
      const reservedNames = new Set([...pending.keys()].map(path => path.split("/").pop().slice(0, -3)));
      const pdfHash = bytes ? hash(bytes) : null;
      let folderPath, notePath, pdfPath, text, noteHash, operation;
      for (let attempt = 1; ; attempt++) {
        const suffix = attempt === 1 ? "" : "-" + attempt;
        const slug = suffix ? baseSlug.slice(0, 80 - suffix.length).replace(/-+$/, "") + suffix : baseSlug;
        const pdfName = file ? `【${year}】${slug}.pdf` : "";
        const note = model.buildPaperNote({ ...payload, slug, pdfName });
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
        if (operation.noteHash !== noteHash || operation.pdfHash !== pdfHash)
          throw new Error("这个位置有未完成的导入，请用原来的内容继续，或在“恢复未完成操作”中撤销后重新导入。");
      } else {
        if (fileAt(folderPath) || fileAt(notePath)) throw new Error("这篇笔记的文件夹已存在，请打开已有笔记或换一个文件名。");
        operation = { id: randomUUID(), kind: "import", createdAt: new Date().toISOString(), stage: "pending",
          folderPath, notePath, pdfPath, noteHash, pdfHash, direction: dir };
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
  async function createResearchNote(kind, title, options = {}) {
    return serial(async () => {
      if (!vault.getMarkdownFiles().length) await ensurePaperStructure();
      const sc = await schema();
      const clean = String(title || "").trim();
      if (!clean || /[\\/:*?"<>|#\[\]\n\r]/.test(clean)) throw new Error("请填写不含路径符号的名称。");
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
      if (noteKind === "idea") lines.push("stage: 待做");
      lines.push("---", "");
      const body = asPackage
        ? `# ${clean}\n\n`
        : kind === "topic"
          ? "## 研究问题\n\n## 论文与发现\n\n"
          : "## 想法\n\n## 下一步\n\n";
      await vault.create(notePath, lines.join("\n") + "\n" + body);
      return notePath;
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
  async function defaultBundlePath(mode = "notes") {
    const safeName = (vault.getName?.() || "Pinakes").replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "") || "Pinakes";
    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(value => String(value).padStart(2, "0")).join("");
    const fileName = `Pinakes-${safeName}-${stamp}-${time}-${mode === "full" ? "full" : "notes"}-${randomUUID().slice(0, 8)}.pinakes.zip`;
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
    const include = path => !path.split("/").includes(".gitignore") && isPortableVaultPath(path, { includeBinary });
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
  async function previewBundleExport({ mode = "full", includeAiGuide = true } = {}) {
    const paths = await collectPortablePaths(mode === "full");
    const files = [...paths];
    if (includeAiGuide) for (const path of ["AGENTS.md", "_pinakes/AI-GUIDE.md"]) if (!files.includes(path)) files.push(path);
    let bytes = 0;
    let identified = 0;
    const guideBytes = Buffer.byteLength(SELF_CONTAINED_AI_GUIDE);
    const sizes = async (path) => {
      const stored = fileAt(path)?.stat?.size;
      if (Number.isFinite(stored)) return stored;
      const stat = await vault.adapter.stat?.(path);
      return stat?.size;
    };
    for (let i = 0; i < paths.length; i += 32) {
      for (const size of await Promise.all(paths.slice(i, i + 32).map(sizes))) {
        if (Number.isFinite(size)) { bytes += size; identified++; }
      }
    }
    return { paths, files: files.sort(), bytes: bytes + (files.length - paths.length) * guideBytes, complete: identified === paths.length };
  }

  async function exportBundle({ mode = "notes", includeAiGuide = true, outputPath = undefined, onProgress = null, expectedPaths = null } = {}) {
    return serial(async () => {
      const includeBinary = mode === "full";
      const targetPath = outputPath === undefined ? await defaultBundlePath(mode) : outputPath;
      if (outputPath === undefined && !targetPath) throw new Error("找不到压缩包保存目录。");
      const tmpPath = targetPath ? `${targetPath}.tmp-${process.pid}-${Date.now()}` : null;
      const paths = await collectPortablePaths(includeBinary);
      if (expectedPaths && (expectedPaths.length !== paths.length || paths.some((path, i) => path !== expectedPaths[i])))
        throw new Error("文件范围已变化，请核对更新后的清单再导出。");
      const writer = await createZipWriter(tmpPath);
      const manifestFiles = [];
      let paperCount = 0;
      let pdfCount = 0;
      try {
        const total = paths.length + (includeAiGuide ? 1 : 0);
        let done = 0;
        for (const relPath of paths) {
          const buf = await readVaultBytes(relPath);
          if (!buf) throw new Error(`文件已移动或删除，请重新核对清单：${relPath}`);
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
        if (tmpPath) await fs.unlink(tmpPath).catch(() => {});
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
    return {
      fingerprint: reader.fingerprint,
      planKey: hash(JSON.stringify([reader.fingerprint, added.map(file => file.path),
        conflicts.map(file => [file.path, file.beforeHash]), identical.map(file => file.path)])),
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
  async function importBundle(source, { conflictPolicy = "keep-local", onProgress = null, expectedPreview = null } = {}) {
    return serial(async () => {
      if (!["keep-local", "backup-and-replace"].includes(conflictPolicy))
        throw new Error("不支持的冲突处理策略。");
      const reader = await openZipReader(await resolveBundleSource(source));
      let operation;
      try {
        operation = (await readJournal()).find((o) => o.kind === "bundle" && o.fingerprint === reader.fingerprint);
        if (!operation) {
          const preview = await inspectBundle(reader);
          if (expectedPreview && preview.planKey !== expectedPreview) throw new Error("本地文件已变化，请核对更新后的预览。");
          const replace = conflictPolicy === "backup-and-replace";
          const files = [...preview.added, ...(replace ? preview.conflicts : [])];
          await checkBundleDiskSpace(files);
          const directions = [...new Set(files
            .map(({ path }) => /^(papers\/[^/]+)\/【\d{4}】[^/]+\/【\d{4}】[^/]+\.md$/.exec(path)?.[1])
            .filter(Boolean))];
          const id = randomUUID();
          const backupDir = replace && preview.conflicts.length ? `${dirname(journalPath)}/backups/bundle-${id}` : "";
          const result = { added: 0, updated: 0, skipped: replace ? 0 : preview.conflicts.length,
            identical: preview.identical.length, backupDir, directionsRebuilt: 0, missingDirections: [] };
          if (!files.length) return result;
          operation = { id, kind: "bundle", createdAt: new Date().toISOString(), fingerprint: reader.fingerprint,
            label: preview.sourceVault, files, directions, nextFile: 0, nextDirection: 0, result };
          await saveOperation(operation);
        }
        const { files, directions, result } = operation;
        // The original plan survives preview changes. If a write completed before its
        // checkpoint, the imported hash makes retry safe without replacing the backup.
        for (let i = operation.nextFile; i < files.length; i++) {
          const item = files[i];
          result[await applyBundleFile(reader, item, result.backupDir)]++;
          operation.nextFile = i + 1;
          await saveOperation(operation);
          if (onProgress && (operation.nextFile === files.length || operation.nextFile % 8 === 0))
            onProgress({ done: operation.nextFile, total: files.length, current: item.path });
        }
        for (let i = operation.nextDirection; i < directions.length; i++) {
          const dir = directions[i];
          if (await rebuildDirection(dir, { allowMissing: true })) result.directionsRebuilt++;
          else result.missingDirections.push(dir);
          operation.nextDirection = i + 1;
          await saveOperation(operation);
        }
        await finishOperation(operation.id);
        return result;
      } catch (error) {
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
  return { schema, snapshot, directions, paperDomains, createPaperClassification, preflightAttachment, confirmAttachment, attachmentIngestPrompt, defaultBundlePath, previewBundleExport, exportBundle, previewBundleImport, importBundle, ensurePaperStructure, rebuildDirection, reverseRelation, importPaper,
    pendingOperations: readJournal, recoverRelations, cancelImport, finishImport, createResearchNote, trashResearchNote,
    replacePdf, movePaper, movePapers, moveDirection, deletePaper, recoverOperation };
}

module.exports = { createLibraryService };
