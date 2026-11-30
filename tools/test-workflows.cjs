const assert = require('node:assert/strict');
const fs = require('node:fs/promises'); const os = require('node:os'); const path = require('node:path');
const { fixture, click, openedModals, getClipboardText, notices } = require('./test-host.cjs');
const model = require('../src/main.js');
const { createLibraryService } = require('../src/library-service.js');
const createService = (f) => createLibraryService({ app: f.app, plugin: f.plugin, model });
const source = 'papers/test/【2026】a/【2026】a.md';
const target = 'papers/test/【2026】b/【2026】b.md';
const nodes = [{ path: source, basename: '【2026】a' }, { path: target, basename: '【2026】b' }];
const pdf = { name: 'paper.pdf', arrayBuffer: async () => new Uint8Array([37, 80, 68, 70, 45, 49]).buffer };
const payload = { file: pdf, dirName: 'test', year: '2026', slug: 'imported', title: 'Imported paper', tags: ['test'], authors: ['Author'], summary: 'Meaningful summary', abstract: '' };
const importedPath = 'papers/test/【2026】imported/【2026】imported.md';
async function ready() {
  const f = fixture();
  await f.app.vault.create('【索引】研究总览.md', '---\ntitle: 研究总览\n---\n');
  return f;
}
async function relationFixture() {
  const f = await ready();
  f.contents.set(source, model.patchRelation(f.contents.get(source), { add: { field: 'extends', target: nodes[1].basename } }));
  return f;
}
const has = (f, path, base) => model.readRelation(f.contents.get(path), 'extends').includes(base);
const tests = [];
const test = (name, run) => tests.push({ name, run });

test('Relation flip commits both endpoints and preserves unrelated notes', async () => {
  const f = await relationFixture(); const service = createService(f);
  await service.reverseRelation(...nodes, 'extends');
  assert.equal(has(f, source, nodes[1].basename), false);
  assert.equal(has(f, target, nodes[0].basename), true);
  assert.ok(f.contents.get(source).includes('不可覆盖的方法a'));
  assert.deepEqual(await service.pendingOperations(), []);
});
test('Failure of the second relation write restores the original', async () => {
  const f = await relationFixture(); const process = f.app.vault.process; let once = true;
  f.app.vault.process = async (file, fn) => {
    if (file.path === source && once) { once = false; throw new Error('disk full'); }
    return process(file, fn);
  };
  const service = createService(f);
  await assert.rejects(service.reverseRelation(...nodes, 'extends'), /原关系已恢复/);
  assert.equal(has(f, source, nodes[1].basename), true);
  assert.equal(has(f, target, nodes[0].basename), false);
  assert.deepEqual(await service.pendingOperations(), []);
});
test('A write that mutates then throws is also compensated', async () => {
  const f = await relationFixture(); const process = f.app.vault.process; let count = 0;
  f.app.vault.process = async (file, fn) => {
    const result = await process(file, fn);
    if (++count === 2) throw new Error('write completed but callback failed');
    return result;
  };
  await assert.rejects(createService(f).reverseRelation(...nodes, 'extends'), /原关系已恢复/);
  assert.ok(has(f, source, nodes[1].basename)); assert.ok(!has(f, target, nodes[0].basename));
});
test('Compensation failure leaves a surviving relation and can be recovered after restart', async () => {
  const f = await relationFixture(); const process = f.app.vault.process; let count = 0;
  f.app.vault.process = async (file, fn) => {
    if ([2, 4].includes(++count)) throw new Error('injected failure');
    return process(file, fn);
  };
  const service = createService(f);
  await assert.rejects(service.reverseRelation(...nodes, 'extends'), /恢复未完成操作/);
  assert.ok(has(f, source, nodes[1].basename) || has(f, target, nodes[0].basename));
  assert.equal((await service.pendingOperations()).length, 1);
  // Other edits made between the failure and recovery must survive.
  f.contents.set(source, f.contents.get(source) + '\n人工新增批注\n');
  f.app.vault.process = process;
  const restarted = createService(f);
  assert.equal((await restarted.recoverRelations())[0].ok, true);
  assert.ok(has(f, source, nodes[1].basename)); assert.ok(!has(f, target, nodes[0].basename));
  assert.ok(f.contents.get(source).includes('人工新增批注'));
  assert.deepEqual(await restarted.pendingOperations(), []);
});
test('A pre-existing reverse edge is not removed by compensation', async () => {
  const f = await relationFixture();
  f.contents.set(target, model.patchRelation(f.contents.get(target), { add: { field: 'extends', target: nodes[0].basename } }));
  const process = f.app.vault.process; let once = true;
  f.app.vault.process = async (file, fn) => { if (file.path === source && once) { once = false; throw Error('fail'); } return process(file, fn); };
  await assert.rejects(createService(f).reverseRelation(...nodes, 'extends'));
  assert.ok(has(f, source, nodes[1].basename)); assert.ok(has(f, target, nodes[0].basename));
});
test('Interrupted operation-record write recovers from the last good backup', async () => {
  const f = await relationFixture(); const service = createService(f);
  const process = f.app.vault.process; let count = 0;
  f.app.vault.process = async (file, fn) => { if ([2, 4].includes(++count)) throw Error('stop'); return process(file, fn); };
  await assert.rejects(service.reverseRelation(...nodes, 'extends'));
  const journal = '.obsidian/plugins/pinakes-explorer/operations.json';
  await f.app.vault.adapter.write(journal + '.bak', await f.app.vault.adapter.read(journal));
  await f.app.vault.adapter.write(journal, '{interrupted');
  f.app.vault.process = process;
  assert.equal((await createService(f).recoverRelations())[0].ok, true);
  assert.ok(has(f, source, nodes[1].basename)); assert.ok(!has(f, target, nodes[0].basename));
});
test('PDF source-read failure creates no paper directory', async () => {
  const f = await ready(); const service = createService(f);
  await assert.rejects(service.importPaper({ ...payload, file: { arrayBuffer: async () => { throw Error('cannot read'); } } }));
  assert.equal(f.app.vault.getAbstractFileByPath('papers/test/【2026】imported'), undefined);
  assert.deepEqual(await service.pendingOperations(), []);
});
test('PDF copy failure is retryable with exactly one PDF and note', async () => {
  const f = await ready(); const original = f.app.vault.createBinary; let once = true;
  f.app.vault.createBinary = async (...args) => { if (once) { once = false; throw Error('copy failed'); } return original(...args); };
  await assert.rejects(createService(f).importPaper(payload), /重试导入/);
  assert.ok(f.app.vault.getAbstractFileByPath('papers/test/【2026】imported'));
  const service = createService(f); const result = await service.importPaper(payload);
  assert.equal(result.notePath, importedPath);
  assert.equal(f.app.vault.getAbstractFileByPath(result.folderPath).children.length, 2);
  assert.ok(f.contents.get('papers/test/【索引】test.md').includes('Imported paper'));
  assert.deepEqual(await service.pendingOperations(), []);
});
test('Note creation failure resumes with an already copied PDF', async () => {
  const f = await ready(); const original = f.app.vault.create; let once = true;
  f.app.vault.create = async (path, text) => { if (path === importedPath && once) { once = false; throw Error('note failed'); } return original(path, text); };
  const service = createService(f);
  await assert.rejects(service.importPaper(payload));
  await service.importPaper(payload);
  assert.equal(f.app.vault.getAbstractFileByPath('papers/test/【2026】imported').children.length, 2);
});
test('Index write failure can be completed from persisted recovery records', async () => {
  const f = await ready(); const original = f.app.vault.process; let once = true;
  f.app.vault.process = async (file, fn) => { if (file.path.endsWith('【索引】test.md') && once) { once = false; throw Error('index failed'); } return original(file, fn); };
  const service = createService(f); await assert.rejects(service.importPaper(payload));
  const operation = (await service.pendingOperations())[0]; assert.ok(f.contents.has(importedPath));
  await createService(f).finishImport(operation.id);
  assert.ok(f.contents.get('papers/test/【索引】test.md').includes('Imported paper'));
  assert.deepEqual(await service.pendingOperations(), []);
});
test('Retry never overwrites manually changed imported notes', async () => {
  const f = await ready(); const original = f.app.vault.process;
  f.app.vault.process = async () => { throw Error('index blocked'); };
  const service = createService(f); await assert.rejects(service.importPaper(payload));
  f.contents.set(importedPath, f.contents.get(importedPath) + '\n人工内容\n');
  f.app.vault.process = original;
  await assert.rejects(service.importPaper(payload), /已被修改/);
  await assert.rejects(service.cancelImport((await service.pendingOperations())[0].id), /已被修改/);
  assert.ok(f.contents.get(importedPath).includes('人工内容'));
});
test('Undo only trashes unchanged files created by this import', async () => {
  const f = await ready(); f.app.vault.createBinary = async () => { throw Error('copy failed'); };
  const service = createService(f); await assert.rejects(service.importPaper(payload));
  const op = (await service.pendingOperations())[0];
  await service.cancelImport(op.id);
  assert.equal(f.app.vault.getAbstractFileByPath(op.folderPath), undefined);
  assert.ok(f.contents.has(source)); assert.ok(f.contents.has(target));
});
test('A newly created empty direction is a valid drop target and subtree', async () => {
  const f = await ready(); await f.plugin.onload();
  await f.app.vault.createFolder('papers/empty');
  await f.app.vault.create('papers/empty/【索引】empty.md', '---\nkind: direction\ntitle: Empty\n---\n## 论文\n');
  const service = createService(f); const state = await service.snapshot();
  const view = f.plugin.views.get('pinakes-explorer-view')({ app: f.app });
  view.index = state.index; view.schema = state.schema; view.dragPath = source;
  const node = state.index.nodes.get('papers/empty/【索引】empty.md');
  assert.equal(node.children.length, 0);
  assert.equal(view.canMoveTo(node), true);
  assert.equal(view.canMoveTo(state.index.root), false);
  assert.equal(model.computeSubGraph(state.index, node.path).mode, 'subtree');
  const sourcePdf = source.replace(/\.md$/, '.pdf');
  await f.app.vault.createBinary(sourcePdf, await pdf.arrayBuffer());
  f.app.fileManager = { renameFile: async (folder, newPath) => {
    const files = [...folder.children];
    const root = folder.path;
    await f.app.vault.createFolder(newPath);
    for (const file of files) {
      const newFilePath = newPath + file.path.slice(root.length);
      const text = f.contents.get(file.path);
      if (file.extension === 'pdf') await f.app.vault.createBinary(newFilePath, text);
      else await f.app.vault.create(newFilePath, text);
    }
    await f.app.vault.trash(folder);
  } };
  view.reindexAndRender = async () => view.reindex();
  await view.moveNote(source, node);
  const movedPath = 'papers/empty/【2026】a/【2026】a.md';
  assert.ok(f.contents.has(movedPath)); assert.equal(f.contents.has(source), false);
  assert.ok(f.contents.has(movedPath.replace(/\.md$/, '.pdf'))); assert.equal(f.contents.has(sourcePdf), false);
  assert.ok(f.contents.get(movedPath).includes('[[【索引】empty]]'));
  assert.ok(f.contents.get(node.path).includes('【2026】a'));
});
test('Standalone empty-vault Home opens all four native content pages and can create research notes', async () => {
  const f = fixture(true); await f.plugin.onload(); const home = await f.plugin.activateHome();
  for (const [label, mode] of [['阅读队列', 'queue'], ['论文库', 'papers'], ['专题研究', 'topic'], ['研究想法', 'idea']]) {
    await click(home, label); const view = f.app.workspace.activeLeaf.view;
    assert.equal(view.mode, mode); assert.equal(view.entries.length, 0);
    assert.ok(view.list.children.length > 0);
  }
  const service = createService(f);
  await service.ensurePaperStructure();
  await service.importPaper({ ...payload, file: null, dirName: '_unfiled' });
  await click(home, '阅读队列');
  const queue = f.app.workspace.activeLeaf.view; assert.equal(queue.entries.length, 1);
  await click(queue, '打开论文卡片'); const reader = f.plugin.browseModal; await reader.opened;
  assert.ok(reader.file.path.includes('imported')); await click(reader, '已读'); await reader.close();
  assert.equal(queue.list.children[0].tag, 'div', 'Read papers leave the active reading queue');
  await click(home, '专题研究'); const topic = f.app.workspace.activeLeaf.view;
  await click(topic, '新建专题'); const modal = openedModals.at(-1);
  modal.contentEl.querySelectorAll('input')[0].value = '研究问题';
  await click(modal, '创建并打开');
  assert.equal(modal.nativeClosed, true); assert.ok(f.app.openedFile.path.includes('【Deep Research】'));
  await click(home, '研究想法'); const idea = f.app.workspace.activeLeaf.view;
  await click(idea, '记录想法'); const ideaModal = openedModals.at(-1);
  ideaModal.contentEl.querySelectorAll('input')[0].value = '新的方案';
  await click(ideaModal, '创建并打开');
  assert.ok(f.app.openedFile.path.includes('【idea】')); assert.equal(model.parseFrontmatter(f.contents.get(f.app.openedFile.path)).stage, '待做');
  assert.equal(f.leaves.filter(l => l.type === 'pinakes-explorer-view').length, 0);
});
test('Import dialog retains its form on async failure and closes only after a successful result', async () => {
  const f = await ready(); await f.plugin.onload(); const home = await f.plugin.activateHome();
  await click(home, '添加论文'); const modal = openedModals.at(-1);
  const inputs = modal.contentEl.querySelectorAll('input');
  inputs.find(i => i.placeholder === String(new Date().getFullYear())).value = '2026';
  inputs.find(i => (i.placeholder || '').includes('my-paper')).value = 'dialog';
  inputs.find(i => i.placeholder === '英文原题').value = 'Dialog paper';
  let resolve; let calls = 0;
  modal.onSubmit = async () => { calls++; return new Promise(r => { resolve = r; }); };
  const save = click(modal, '创建');
  await Promise.resolve(); assert.equal(modal.nativeClosed, undefined); assert.equal(calls, 1);
  modal.close(); assert.equal(modal.nativeClosed, undefined, 'Close during writing must not discard form');
  resolve(null); await save;
  assert.equal(modal.nativeClosed, undefined); assert.ok(modal.contentEl.querySelectorAll('input').length > 0);
  assert.equal(inputs.find(i => i.placeholder === '英文原题').value, 'Dialog paper');
  modal.onSubmit = async (input) => createService(f).importPaper(input);
  await click(modal, '重试导入');
  assert.ok(modal.contentEl.querySelectorAll('button').some(b => b.textContent === '打开论文卡片'));
  await click(modal, '打开论文卡片'); assert.equal(modal.nativeClosed, true); await f.plugin.browseModal.opened; assert.ok(f.plugin.browseModal.file.path.includes('dialog')); await f.plugin.browseModal.close();
});
test('Creating a research idea first still initializes a usable graph root for later paper import', async () => {
  const f = fixture(true); const service = createService(f);
  await service.createResearchNote('idea', 'First idea');
  const imported = await service.importPaper({ ...payload, file: null, dirName: '_unfiled' });
  const state = await service.snapshot();
  assert.ok(state.index.root);
  assert.ok(state.index.nodes.get(imported.notePath).parent);
  assert.equal(state.index.nodes.get(imported.notePath).statusField, 'reading');
  assert.equal([...state.index.nodes.values()].filter(n => n.kind === 'idea').length, 1);
});
test('Native paper list filters year, state, importance, tags and summary without a template', async () => {
  const f = await ready(); await f.plugin.onload();
  f.contents.set(source, f.contents.get(source).replace('year: 2026', 'year: 2025').replace('importance: 1\n', '').replace('简介a', 'ranking method'));
  const view = await f.plugin.activateLibrary('papers');
  assert.equal(view.entries.length, 2);
  const filter = async (key, value) => { view.selects[key].value = value; await view.selects[key].events.change(); };
  await filter('year', '2025'); assert.equal(view.list.children.length, 1); assert.ok(view.list.children[0].querySelectorAll('button')[0].textContent.includes('a'));
  await filter('year', ''); await filter('importance', 'none'); assert.equal(view.list.children.length, 1);
  await filter('importance', ''); view.search.value = 'ranking'; view.search.events.input(); assert.equal(view.list.children.length, 1);
  view.search.value = ''; view.search.events.input(); await filter('tag', 'missing'); assert.equal(view.list.children[0].tag, 'div');
  await filter('tag', ''); await filter('reading', '已读'); assert.equal(view.list.children[0].tag, 'div');
});
test('Home and graph navigation reuse the same page without a split', async () => {
  const f = fixture(true); await f.plugin.onload();
  await f.plugin.activateHome();
  const leaf = f.app.workspace.activeLeaf;
  let leafRequests = 0;
  const getLeaf = f.app.workspace.getLeaf;
  f.app.workspace.getLeaf = (...args) => { leafRequests++; assert.notEqual(args[0], 'split'); return getLeaf(...args); };
  // This test checks routing, not Canvas rendering.
  f.plugin.views.set('pinakes-explorer-view', () => ({ getViewType: () => 'pinakes-explorer-view', onOpen: async () => {} }));
  await f.plugin.activateView();
  assert.equal(f.app.workspace.activeLeaf, leaf);
  assert.equal(leafRequests, 0);
  await f.plugin.activateHome();
  assert.equal(f.app.workspace.activeLeaf, leaf);
  assert.equal(leaf.view.getViewType(), 'pinakes-home-view');
  assert.equal(leafRequests, 0);
});
test('Late PDF parsing cannot overwrite a newer file selection or manual title', async () => {
  const f = await ready(); await f.plugin.onload(); const home = await f.plugin.activateHome();
  await click(home, '添加论文'); const modal = openedModals.at(-1);
  const input = modal.contentEl.querySelectorAll('input').find(i => i.attributes.accept);
  const title = modal.contentEl.querySelectorAll('input').find(i => i.placeholder === '英文原题');
  let release; const slow = { name: '2026-first.pdf', size: 8, arrayBuffer: () => new Promise(r => { release = r; }) };
  input.files = [slow]; const first = input.events.change();
  input.files = [{ name: '2026-second.pdf', size: 8, arrayBuffer: async () => new TextEncoder().encode('%PDF-1.4 /Title (Second Paper)').buffer }];
  await input.events.change(); title.value = '我的标题'; title.events.input();
  release(new TextEncoder().encode('%PDF-1.4 /Title (First Delayed Paper)').buffer); await first;
  assert.equal(title.value, '我的标题'); assert.equal(modal.file.name, '2026-second.pdf');
  const third = { name: '2026-third.pdf', size: 8, arrayBuffer: () => new Promise(r => { release = r; }) };
  input.files = [third]; const pending = input.events.change();
  title.value = '人工输入'; title.events.input();
  release(new TextEncoder().encode('%PDF-1.4 /Title (Should Not Replace Manual Title)').buffer); await pending;
  assert.equal(title.value, '人工输入'); modal.close();
});

test('Attachment preflight counts unique PDFs and broken relations without saving settings or notes', async () => {
  const f = fixture(); const service = createService(f);
  f.app.vault.getName = () => 'Independent research';
  f.app.vault.adapter.getBasePath = () => '/Users/test/Research Vault';
  await f.app.vault.create('【索引】另一座库.md', '---\nkind: root\n---\n');
  await f.app.vault.createBinary(source.replace(/[^/]+$/, 'a.pdf'), await pdf.arrayBuffer());
  f.contents.set(source, model.patchScalarField(f.contents.get(source), 'pdf', 'a.pdf'));
  f.contents.set(target, model.patchRelation(f.contents.get(target), { add: { field: 'extends', target: 'Missing reference' } }));
  const before = [...f.contents]; const settings = JSON.stringify(f.plugin.settings);
  f.plugin.saveData = async () => { throw Error('preflight wrote settings'); };
  const report = await service.preflightAttachment();
  assert.equal(report.paperCount, 2); assert.equal(report.pdfCount, 1);
  assert.equal(report.missingPdf[0].path, target); assert.equal(report.dangling.length, 1);
  assert.equal(report.selectedRoot, '【索引】另一座库.md'); assert.equal(report.vaultName, 'Independent research');
  assert.deepEqual([...f.contents], before); assert.equal(JSON.stringify(f.plugin.settings), settings);
  const prompt = service.attachmentIngestPrompt('/Users/test/Pinakes source', report);
  assert.ok(prompt.includes('"/Users/test/Research Vault"')); assert.ok(prompt.includes('"/Users/test/Pinakes source"'));
  assert.throws(() => service.attachmentIngestPrompt('relative', report), /源码仓库绝对路径/);
  f.app.vault.adapter.getBasePath = () => '/Users/test/Other';
  assert.throws(() => service.attachmentIngestPrompt('/Users/test/Pinakes', report), /重新预检/);
});
const servicePrompt = (f) => {
  f.app.vault.adapter.getBasePath = () => '/v';
  return createLibraryService({ app: f.app, plugin: f.plugin, model }).attachmentIngestPrompt('/r', { vaultPath: '/v', agentSupported: true });
};
const textOf = (el) => el.textContent + el.children.map(textOf).join('');
// File-system checks finish on later event-loop turns than a single microtask.
const eventually = async (ready, label) => {
  for (let i = 0; i < 400 && !ready(); i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(ready(), label);
};
// A recording stand-in for git; `fail` names the step that rejects.
const gitService = (f, fail) => {
  const calls = [];
  const service = createLibraryService({ app: f.app, plugin: f.plugin, model, run: async (args, cwd) => {
    if (fail === 'missing' && args[0] === 'init') throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' });
    if (fail === args[0]) throw new Error(args[0] === 'commit' ? 'Author identity unknown\n\n*** Please tell me who you are.' : 'disk full');
    calls.push([args.join(' '), cwd]);
    if (args[0] === '--no-optional-locks') return '## main\0?? .gitignore\0';
    if (args[0] === 'remote') return '';
  } });
  return { service, calls };
};
test('Preflight reports the git state without touching the file system; init writes only the ignore file and commits once', async () => {
  const f = fixture(); assert.equal((await createService(f).preflightAttachment()).git.status, 'unknown');
  const outer = await fs.mkdtemp(path.join(os.tmpdir(), 'pinakes-git-')); const base = path.join(outer, 'Library');
  await fs.mkdir(base); f.app.vault.adapter.getBasePath = () => base;
  let state = await createService(f).preflightAttachment(); assert.equal(state.git.status, 'none');
  assert.deepEqual(await fs.readdir(base), []);
  await fs.mkdir(path.join(outer, '.git'));
  state = await createService(f).preflightAttachment(); assert.equal(state.git.status, 'nested'); assert.equal(state.git.root, outer);
  const { service, calls } = gitService(f);
  const result = await service.initGit(); const ignore = await f.app.vault.adapter.read('.gitignore');
  assert.equal(result.status, 'nested'); assert.equal(ignore.endsWith('\n'), true);
  assert.match(ignore, /^\.obsidian\/workspace\.json$/m); assert.match(ignore, /plugins\/\*\/data\.json/);
  assert.ok(calls.some(([cmd]) => cmd === 'add -A -- :(top,literal).gitignore'));
  assert.ok(calls.some(([cmd]) => cmd === 'commit -m 初始化论文库'));
  await fs.mkdir(path.join(base, '.git'));
  await assert.rejects(service.initGit(), /已经是独立 git 仓库/); assert.equal(calls.filter(([cmd]) => cmd === "init").length, 1);
  assert.match(servicePrompt(f), /不要执行 commit、push/);
});
test('Git init keeps an existing ignore file and reports whether it or the first commit failed', async () => {
  const outer = await fs.mkdtemp(path.join(os.tmpdir(), 'pinakes-git-')); const base = path.join(outer, 'Library');
  await fs.mkdir(base); const f = fixture(); f.app.vault.adapter.getBasePath = () => base;
  await assert.rejects(gitService(f, 'missing').service.initGit(), /没有修改任何文件：没有找到 git 命令/); assert.equal(await f.app.vault.adapter.exists('.gitignore'), false);
  await f.app.vault.adapter.write('.gitignore', 'private\n');
  await assert.rejects(gitService(f, 'commit').service.initGit(), /首次提交未完成：Author identity unknown.*Please tell me who you are\. 请先设置 git 的 user\.name 和 user\.email/);
  const ignore = await f.app.vault.adapter.read('.gitignore');
  assert.match(ignore, /^private$/m); assert.match(ignore, /^\.trash\/$/m); assert.match(ignore, /^papers\/\*\*\/\*\.pdf$/m);
  assert.match(ignore, /plugins\/\*\/backups\//);  await assert.rejects(gitService(f, 'add').service.initGit(), /但首次提交未完成：disk full/);
});
test('Attaching a regular Markdown folder creates nothing; explicit confirmation builds only missing indexes', async () => {
  const plain = fixture(true); await plain.app.vault.create('普通笔记.md', '自己的 Markdown');
  const bare = await createService(plain).preflightAttachment();
  assert.equal(bare.compatible, false); assert.deepEqual(bare.plan, []);
  await assert.rejects(createService(plain).confirmAttachment(), /尚未识别/);
  const f = fixture(true); const service = createService(f);
  await f.app.vault.create(source, '---\ntitle: "Old paper"\n---\n\n## 阅读随记\n原有批注\n');
  const old = f.contents.get(source);
  const report = await service.preflightAttachment();
  assert.deepEqual(report.plan.map(entry => entry.path), ['papers/【索引】papers.md', 'papers/test/【索引】test.md', '【索引】研究总览.md']);
  await service.confirmAttachment(); assert.equal(f.contents.size, 1);
  const result = await service.confirmAttachment({ indexes: report.plan });
  assert.equal(result.created.length, 3); assert.equal(f.contents.get(source), old);
  assert.match(f.contents.get('papers/test/【索引】test.md'), /Old paper/);
  assert.equal((await service.preflightAttachment()).plan.length, 0);
  await assert.rejects(service.confirmAttachment({ indexes: report.plan }), /已经变化/);
});
test('Attachment from the command chooses an existing root and opens the original PDF', async () => {
  const f = await ready(); await f.plugin.onload();
  await f.app.vault.create('【索引】自定义.md', '---\nkind: root\n---\n');
  const file = source.replace(/[^/]+$/, 'attached.pdf'); await f.app.vault.createBinary(file, await pdf.arrayBuffer());
  f.contents.set(source, model.patchScalarField(f.contents.get(source), 'pdf', 'attached.pdf'));
  const original = f.contents.get(source);
  f.app.vault.adapter.getBasePath = () => '/Users/test/Detached Research Vault';
  const command = f.plugin.commands.find(command => command.id === 'attach-current-library');
  const modal = command.callback(); await modal.opened;
  assert.match(textOf(modal.contentEl), /还没有版本记录/);
  assert.equal(modal.contentEl.querySelectorAll('button').filter(el => el.textContent === '初始化 git 仓库').length, 1);
  modal.contentEl.querySelectorAll('input').find(el => el.attributes['aria-label'] === 'Pinakes 源码仓库绝对路径').value = '/Users/test/Pinakes';
  await click(modal, '复制指令');
  assert.match(getClipboardText(), /目标知识库.*"\/Users\/test\/Detached Research Vault"/);
  assert.match(getClipboardText(), /--external/);
  const select = modal.contentEl.querySelectorAll('select').find(el => el.attributes['aria-label'] === '图谱根索引');
  select.value = '【索引】自定义.md';
  await click(modal, '打开论文库');
  assert.equal(f.plugin.settings.rootNote, select.value);
  assert.equal(f.contents.get(source), original);
  const view = f.app.workspace.activeLeaf.view;
  await click(view, '打开 PDF'); assert.equal(f.app.openedFile.path, file);
});

// A scripted git for sync: `replies` maps a command prefix to stdout.
const syncBase = require('node:fs').mkdtempSync(path.join(os.tmpdir(), 'pinakes-sync-repo-'));
require('node:fs').mkdirSync(path.join(syncBase, '.git'));
function syncService(replies, calls, missing = () => '', app = { vault: { adapter: { getBasePath: () => syncBase } } }, plugin = {}) {
  return createLibraryService({ app, plugin, model, run: async (args) => {
    calls.push(args.join(' '));
    const value = replies[args[0] === '--no-optional-locks' ? 'status --porcelain=v1 -b --untracked-files=all' : args.join(' ')];
    const reply = typeof value === 'function' ? value() : value;
    if (reply instanceof Error) throw reply;
    if (args[0] === "--no-optional-locks" && typeof reply === "string") return reply.replace(/\n/g, "\0");
    return reply !== undefined ? reply : missing(args);
  } });
}
const gitDir = async () => { const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinakes-sync-')); await fs.mkdir(path.join(dir, '.git')); return dir; };
test('Sync preview is read-only and reports branch, uncommitted files and distance to the remote', async () => {
  const calls = [];
  const service = syncService({ 'status --porcelain=v1 -b --untracked-files=all': '## main...origin/main [ahead 2, behind 1]\n M papers/a/a.md\n?? papers/b/b.md\n', remote: 'origin\n' }, calls);
  const preview = await service.syncPreview();
  assert.deepEqual([preview.branch, preview.changed, preview.ahead, preview.behind, preview.remote, preview.upstream], ['main', 2, 2, 1, 'origin', true]);
  assert.ok(calls[0].startsWith('--no-optional-locks status')); assert.equal(calls[1], 'remote');
  assert.equal((await syncService({ 'status --porcelain=v1 -b --untracked-files=all': '## No commits yet on research\n' }, []).syncPreview()).branch, 'research');
});
test('Sync commits, pulls and pushes in order, and commits nothing when there is nothing to commit', async () => {
  const calls = []; let status = '## main...origin/main [ahead 1]\n M papers/a/a.md\n';
  const service = syncService({ remote: 'origin\n', 'status --porcelain=v1 -b --untracked-files=all': () => status }, calls, () => '');
  const result = await service.syncLibrary();
  assert.deepEqual(calls.filter(c => /^(add|commit|pull|push)/.test(c)), [
    'add -A -- :(top,literal)papers/a/a.md',
    'commit --only -m 同步论文库：1 个文件 -- :(top,literal)papers/a/a.md',
    'pull --rebase origin main', 'push origin main']);
  assert.deepEqual([result.committed, result.pulled, result.pushed, result.changed], [true, true, true, 1]);
  calls.length = 0; status = '## main...origin/main\n';
  const uploaded = await service.syncLibrary({ uploadOnly: true });
  assert.equal(uploaded.pushed, true);
  assert.equal(uploaded.pulled, false);
  assert.ok(!calls.some(c => c.startsWith('pull')));
  calls.length = 0;
  const idle = await service.syncLibrary();
  assert.deepEqual(calls.filter(c => /^(add|commit)/.test(c)), []); assert.equal(idle.committed, false); assert.equal(idle.pushed, true);
  const local = []; const noRemote = syncService({ 'status --porcelain=v1 -b --untracked-files=all': '## notes\n A papers/a/a.md\n', remote: '' },
    local, () => '');
  const outcome = await noRemote.syncLibrary({ message: '读完两篇' });
  assert.deepEqual(local.filter(c => /fetch|pull|push/.test(c)), []); assert.equal(outcome.pushed, false);
  assert.ok(local.some(c => c.startsWith('commit --only -m 读完两篇')));
});
test('Sync stops on a conflict, aborts the rebase and never pushes or merges', async () => {
  const calls = []; let status = '## main...origin/main [ahead 1]\n M papers/a/a.md\n';
  const service = syncService({ remote: 'origin\n', 'status --porcelain=v1 -b --untracked-files=all': () => status,
    'pull --rebase origin main': new Error('CONFLICT (content): Merge conflict in papers/a/a.md') }, calls, () => '');
  await assert.rejects(service.syncLibrary(), /远程和本地改动了同一处.*本地提交和文件保持原样.*obsidian-git/);
  assert.ok(calls.includes('rebase --abort')); assert.equal(calls.some(c => c.startsWith('push')), false);
  assert.equal(calls.filter(c => c.startsWith('commit')).length, 1);
  calls.length = 0; status = '## main...origin/main\n';
  const offline = syncService({ remote: 'origin\n', 'status --porcelain=v1 -b --untracked-files=all': () => status,
    'pull --rebase origin main': new Error('Could not resolve host: github.com') }, calls, () => '');
  await assert.rejects(offline.syncLibrary(), /但拉取失败：Could not resolve host: github\.com/);
  assert.equal(calls.some(c => /^(push|rebase)/.test(c)), false);
  const denied = syncService({ remote: 'origin\n', 'status --porcelain=v1 -b --untracked-files=all': () => status,
    'push origin main': new Error('Permission denied (publickey)') }, [], () => '');
  await assert.rejects(denied.syncLibrary(), /但推送失败：Permission denied \(publickey\)/);
});
test('Sync refuses a library without its own repository instead of committing into a parent project', async () => {
  const outer = await fs.mkdtemp(path.join(os.tmpdir(), 'pinakes-sync-')); const base = path.join(outer, 'Library'); await fs.mkdir(base);
  const f = fixture(); f.app.vault.adapter.getBasePath = () => base; const calls = [];
  const none = createLibraryService({ app: f.app, plugin: f.plugin, model, run: async (args) => { calls.push(args); } });
  await assert.rejects(none.syncLibrary(), /还没有 git 仓库/);
  await fs.mkdir(path.join(outer, '.git'));
  const nested = createLibraryService({ app: f.app, plugin: f.plugin, model, run: async (args) => { calls.push(args); } });
  assert.equal((await nested.syncPreview()).status, 'nested');
  await assert.rejects(nested.syncLibrary(), /没有自己的 git 仓库/); assert.deepEqual(calls, []);
});
test('Attachment dialog previews the sync scope, supports commit message/fetch/remote config, and refreshes in place', async () => {
  const f = await ready(); await f.plugin.onload();
  const plain = await fs.mkdtemp(path.join(os.tmpdir(), 'pinakes-nogit-')); f.app.vault.adapter.getBasePath = () => plain;
  f.plugin.openLibraryAttachment(); await openedModals.at(-1).opened;
  await eventually(() => /PDF 可用文件同步工具管理/.test(textOf(openedModals.at(-1).contentEl)), 'init description explains PDFs and existing ignore files');
  f.app.vault.adapter.getBasePath = () => syncBase;
  const calls = []; let status = '## main...origin/main [ahead 1]\n M papers/a/a.md\n?? papers/b/b.md\n';
  let refreshCalls = 0;
  const origRefresh = f.plugin.refreshBrowseViews.bind(f.plugin);
  f.plugin.refreshBrowseViews = async () => { refreshCalls++; return origRefresh(); };
  f.plugin.library = syncService({
    remote: 'origin\n',
    'remote get-url origin': 'https://token@github.com/user/papers.git\n',
    'log -n 5 --format=%h%x1f%cs%x1f%s': 'abc1234\x1f2026-11-29\x1f初始化论文库\n',
    'fetch --prune origin': () => { status = '## main...origin/main [ahead 1, behind 2]\n M papers/a/a.md\n?? papers/b/b.md\n'; return ''; },
    'status --porcelain=v1 -b --untracked-files=all': () => status,
  }, calls, () => '', f.app, f.plugin);
  const modalCountBefore = openedModals.length;
  const modal = f.plugin.openLibraryAttachment(); await modal.opened;
  await eventually(() => /main 分支/.test(textOf(modal.contentEl)), 'sync preview is shown');
  let text = textOf(modal.contentEl);
  assert.match(text, /main 分支/);
  assert.match(text, /领先 1 · 落后 0.*2 个文件待提交.*papers\/a\/a\.md/);
  assert.ok(!text.includes('token@'), 'remote credentials must be redacted in UI');
  assert.match(text, /https:\/\/\*\*\*@github\.com\/user\/papers\.git/);
  assert.match(text, /最近提交（1）/);

  // Explicit remote check updates ahead/behind in place.
  await click(modal, '检查远程');
  await eventually(() => /已检查远程，领先 1 · 落后 2/.test(textOf(modal.contentEl)), 'fetch updates distance in place');
  assert.equal(openedModals.length, modalCountBefore + 1, 'fetch refreshes in place without reopening');

  // Custom commit message is passed to git commit and sync refreshes in place + updates views.
  const msgInput = modal.contentEl.querySelectorAll('input').find(el => el.attributes['aria-label'] === '提交说明');
  assert.ok(msgInput, 'commit message input is rendered');
  msgInput.value = '新增两篇论文笔记';
  const before = calls.length;
  await click(modal, '同步');
  await eventually(() => notices.some(message => /同步完成 · 2 个文件/.test(message)), 'sync notice shown');
  assert.ok(calls.slice(before).some(c => c.includes('commit --only -m 新增两篇论文笔记')));
  assert.ok(calls.slice(before).includes('push origin main'));
  assert.equal(openedModals.length, modalCountBefore + 1, 'sync refreshes in place without modal flicker');
  assert.equal(modal.nativeClosed, undefined);
  assert.ok(refreshCalls >= 1, 'pulled sync refreshes browse views');

  // Idle and local-only states + inline remote setup.
  status = '## main...origin/main\n'; f.plugin.library = syncService({ remote: 'origin\n', 'status --porcelain=v1 -b --untracked-files=all': () => status }, [], () => '', f.app, f.plugin);
  f.plugin.openLibraryAttachment(); await openedModals.at(-1).opened;
  await eventually(() => /领先 0 · 落后 0/.test(textOf(openedModals.at(-1).contentEl)), 'idle preview');
  text = textOf(openedModals.at(-1).contentEl); assert.match(text, /相对上次获取的远程状态，领先 0 · 落后 0/);

  const remoteCalls = []; let remoteList = '';
  f.plugin.library = syncService({
    'status --porcelain=v1 -b --untracked-files=all': '## notes\n',
    remote: () => remoteList,
    'remote add origin https://github.com/user/wiki.git': () => { remoteList = 'origin\n'; return ''; },
    'remote get-url origin': 'https://github.com/user/wiki.git\n',
  }, remoteCalls, () => '', f.app, f.plugin);
  const localModal = f.plugin.openLibraryAttachment(); await localModal.opened;
  await eventually(() => /没有远程仓库/.test(textOf(localModal.contentEl)), 'no-remote preview');
  await click(localModal, '配置远程');
  const urlInput = localModal.contentEl.querySelectorAll('input').find(el => el.attributes['aria-label'] === '远程仓库地址');
  urlInput.value = 'https://github.com/user/wiki.git';
  await click(localModal, '保存');
  await eventually(() => /首次推送到 origin/.test(textOf(localModal.contentEl)), 'remote configured in place');
  assert.ok(remoteCalls.includes('remote add origin https://github.com/user/wiki.git'));
  await click(localModal, '关闭');
  assert.equal(localModal.nativeClosed, true, 'Close button in sync dialog must close the modal');
  for (const opened of openedModals) opened.close();
});

test('Self-contained .pinakes.zip exports notes or full PDFs and merges incrementally without overwriting local edits', async () => {
  const { openZipReader, sanitizeZipPath } = require('../src/library-bundle.js');
  assert.equal(sanitizeZipPath('../etc/passwd'), null);
  assert.equal(sanitizeZipPath('/abs/path.md'), null);
  assert.equal(sanitizeZipPath('papers/test/【2026】a/【2026】a.md'), 'papers/test/【2026】a/【2026】a.md');

  const src = await ready();
  const pdfPath = source.replace(/\.md$/, '.pdf');
  await src.app.vault.createBinary(pdfPath, await pdf.arrayBuffer());
  src.app.vault.getFiles = () => [...src.contents.keys()].map(p => src.app.vault.getAbstractFileByPath(p)).filter(Boolean);
  const srcService = createService(src);
  await srcService.rebuildDirection('papers/test');

  // 1. Lightweight notes bundle excludes PDFs and embeds self-contained AI guide.
  const notesBundle = await srcService.exportBundle({ mode: 'notes', includeAiGuide: true, outputPath: null });
  assert.ok(notesBundle.buffer && notesBundle.buffer.length > 0);
  assert.equal(notesBundle.pdfCount, 0);
  assert.equal(notesBundle.paperCount, 2);
  const notesReader = await openZipReader(notesBundle.buffer);
  try {
    assert.ok(notesReader.get('pinakes-manifest.json'));
    assert.ok(notesReader.get(source));
    assert.ok(notesReader.get('_pinakes/AI-GUIDE.md'));
    assert.ok(notesReader.get('AGENTS.md'));
    assert.equal(notesReader.get(pdfPath), null);
  } finally { await notesReader.close(); }

  // 2. Full bundle streams to disk and includes PDFs.
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinakes-bundle-out-'));
  const fullPath = path.join(outDir, 'library-full.pinakes.zip');
  const fullBundle = await srcService.exportBundle({ mode: 'full', includeAiGuide: true, outputPath: fullPath });
  assert.equal(fullBundle.outputPath, fullPath);
  assert.equal(fullBundle.pdfCount, 1);
  assert.equal(fullBundle.paperCount, 2);

  // 3. Import into a fresh vault with one modified local note: keep-local preserves edits, adds missing files.
  const dst = fixture(true);
  dst.app.vault.getFiles = () => [...dst.contents.keys()].map(p => dst.app.vault.getAbstractFileByPath(p)).filter(Boolean);
  await dst.app.vault.create(source, '---\ntitle: Local edited A\n---\n\n## 阅读随记\n我本地写的想法\n');
  const dstService = createService(dst);
  const preview = await dstService.previewBundleImport(fullPath);
  assert.equal(preview.mode, 'full');
  assert.equal(preview.conflicts.length, 1);
  assert.equal(preview.conflicts[0].path, source);
  assert.ok(preview.added.some(e => e.path === target));
  assert.ok(preview.added.some(e => e.path === pdfPath));

  const kept = await dstService.importBundle(fullPath, { conflictPolicy: 'keep-local' });
  assert.equal(kept.skipped, 1);
  assert.equal(kept.updated, 0);
  assert.ok(kept.added >= 3);
  assert.match(dst.contents.get(source), /我本地写的想法/, 'keep-local must preserve user edits');
  assert.ok(dst.contents.has(target));
  assert.ok(dst.contents.has(pdfPath));

  // 4. Backup-and-replace backs up local version before updating (both modified paper and its rebuilt direction index).
  const replaced = await dstService.importBundle(fullPath, { conflictPolicy: 'backup-and-replace' });
  assert.ok(replaced.updated >= 1);
  assert.ok(replaced.backupDir.includes('backups/bundle-'));
  assert.match(dst.contents.get(source), /不可覆盖的方法a/);
  const backupFile = `${replaced.backupDir}/${source}`;
  assert.ok(await dst.app.vault.adapter.exists(backupFile), 'previous local file backed up before overwrite');

  // 5. Re-importing after full sync is completely idempotent.
  const after = await dstService.previewBundleImport(fullPath);
  assert.equal(after.added.length, 0);
  assert.equal(after.conflicts.length, 0);
  assert.equal(after.identical.length, after.totalFiles);

  // 6. Rejects invalid non-zip buffers cleanly.
  await assert.rejects(dstService.previewBundleImport(Buffer.from('not a zip')), /不是有效的 ZIP/);
  await fs.rm(outDir, { recursive: true, force: true });
});

(async () => {
  for (const { name, run } of tests) { await run(); console.log('  ✓ ' + name); }
  console.log(`All ${tests.length} reliability workflows passed using a fixed in-memory vault.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
