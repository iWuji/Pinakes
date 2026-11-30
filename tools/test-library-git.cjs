// Real git in temporary directories. The stubbed tests in test-workflows.cjs
// cannot show what the first commit actually contains, which is the point here.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const model = require('../src/main.js');
const { createLibraryService } = require('../src/library-service.js');
const temporary = [];
const temp = (prefix) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); temporary.push(dir); return dir; };
const config = temp('pinakes-git-config-');
fs.writeFileSync(path.join(config, 'gitconfig'), '');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: path.join(config, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Pinakes Test', GIT_COMMITTER_NAME: 'Pinakes Test', GIT_AUTHOR_EMAIL: 'pinakes@example.invalid', GIT_COMMITTER_EMAIL: 'pinakes@example.invalid' });
const haveGit = (() => { try { execFileSync('git', ['--version'], { stdio: 'ignore' }); return true; } catch (error) { return false; } })();
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const attempt = (cwd, ...args) => { try { return { ok: true, out: git(cwd, ...args) }; } catch (error) { return { ok: false, out: String(error.stderr) }; } };
const note = 'papers/rl/【2026】a/【2026】a.md', second = 'papers/rl/【2026】b/【2026】b.md', shared = 'shared.md', conflict = 'conflict.md';
const write = (base, rel, text) => { fs.mkdirSync(path.dirname(path.join(base, rel)), { recursive: true }); fs.writeFileSync(path.join(base, rel), text); };
const read = (base, rel) => fs.readFileSync(path.join(base, rel), 'utf8');
function library(extra = () => {}) {
  const base = temp('pinakes-library-');
  write(base, '.gitignore', 'private-drafts/\n');
  write(base, note, '---\ntitle: A\n---\n第一版\n');
  write(base, note.replace(/\.md$/, '.pdf'), '%PDF-1.7 original');
  write(base, shared, 'shared line\n');
  write(base, '.obsidian/plugins/pinakes-explorer/activity.json', '{"days":{}}');
  write(base, '.obsidian/plugins/pinakes-explorer/backups/op1/note.md', 'deleted paper backup');
  write(base, '.trash/deleted.pdf', 'old pdf');
  write(base, 'private-drafts/draft.md', 'draft');
  extra(base);
  const ignore = path.join(base, '.gitignore');
  const vault = { adapter: { getBasePath: () => base,
    exists: async (name) => name === '.gitignore' && fs.existsSync(ignore),
    read: async (name) => fs.readFileSync(ignore, 'utf8'),
    write: async (name, text) => fs.writeFileSync(ignore, text) } };
  return { base, service: createLibraryService({ app: { vault }, plugin: {}, model }) };
}

async function run() {
  // 1. An existing .gitignore must not let private state or PDFs into the first commit.
  const { base, service } = library();
  assert.equal((await service.syncPreview()).status, 'none');
  await service.initGit();
  const tracked = git(base, '-c', 'core.quotePath=false', 'ls-files').split('\n');
  for (const file of ['.gitignore', note, shared]) assert.ok(tracked.includes(file), 'tracked: ' + file);
  for (const file of [note.replace(/\.md$/, '.pdf'), '.obsidian/plugins/pinakes-explorer/activity.json',
    '.obsidian/plugins/pinakes-explorer/backups/op1/note.md', '.trash/deleted.pdf', 'private-drafts/draft.md'])
    assert.ok(!tracked.includes(file), 'must stay out: ' + file);
  assert.equal(read(base, '.gitignore').split('\n')[0], 'private-drafts/');
  assert.equal((await service.syncPreview()).status, 'independent');
  await assert.rejects(service.initGit(), /已经是独立 git 仓库/);
  assert.equal(git(base, 'rev-list', '--count', 'HEAD'), '1');

  // 2. Sync pushes, pulls and keeps a local-only library usable.
  const remote = temp('pinakes-remote-');
  const bare = path.join(remote, 'library.git'); git(remote, 'init', '-q', '--bare', bare);
  git(base, 'remote', 'add', 'origin', bare);
  let preview = await service.syncPreview();
  assert.deepEqual([preview.changed, preview.remote, preview.upstream, preview.branch.length > 0], [0, 'origin', false, true]);
  const first = await service.syncLibrary();
  assert.deepEqual([first.committed, first.pushed, first.pulled], [false, true, false]);
  assert.equal(git(bare, 'rev-list', '--count', 'HEAD'), '1');
  write(base, note, '---\ntitle: A\n---\n第二版\n'); write(base, second, '---\ntitle: B\n---\n新论文\n');
  assert.equal((await service.syncPreview()).changed, 2);
  const edited = await service.syncLibrary({ message: '读完一篇' });
  assert.deepEqual([edited.changed, edited.committed, edited.pushed], [2, true, true]);
  assert.equal(git(base, 'log', '-1', '--format=%s'), '读完一篇'); assert.equal(edited.remaining, 0);
  assert.equal(git(bare, 'rev-list', '--count', 'HEAD'), '2'); assert.equal(git(bare, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', 'HEAD').includes(second), true);

  const other = path.join(remote, 'other'); git(remote, 'clone', '-q', bare, other);
  write(other, 'from-other.md', 'written on another device\n'); git(other, 'add', '-A'); git(other, 'commit', '-qm', 'other device');
  git(other, 'pull', '--rebase', '-q'); git(other, 'push', '-q'); write(base, shared, 'shared line\nlocal addition\n'); write(base, conflict, 'base line\n');
  const merged = await service.syncLibrary();
  assert.deepEqual([merged.committed, merged.pulled, merged.pushed], [true, true, true]);
  assert.equal(fs.existsSync(path.join(base, 'from-other.md')), true); assert.match(git(bare, 'show', 'HEAD:' + shared), /local addition/);
  const commits = git(base, 'rev-list', '--count', 'HEAD'); assert.equal((await service.syncLibrary()).committed, false);
  assert.equal(git(base, 'rev-list', '--count', 'HEAD'), commits);

  // 3. Both sides edit the same line: stop, keep the local commit, leave the remote alone.
  git(other, 'pull', '--rebase', '-q'); write(other, conflict, 'remote rewrite\n'); git(other, 'commit', '-qam', 'remote rewrite'); git(other, 'push', '-q');
  write(base, conflict, 'local rewrite\n');
  await assert.rejects(service.syncLibrary(), /远程和本地改动了同一处.*本地提交和文件保持原样/);
  assert.match(read(base, conflict), /local rewrite/); assert.equal(git(base, 'status', '--porcelain'), '');
  for (const state of ['rebase-merge', 'rebase-apply']) assert.equal(fs.existsSync(path.join(base, '.git', state)), false, state);
  assert.match(git(bare, 'show', 'HEAD:' + conflict), /remote rewrite/);
  assert.match(git(base, 'status', '-sb'), /ahead 1/);
  assert.equal(attempt(base, 'rebase', '--continue').ok, false);

  // 4. A failed commit reports the cause and changes nothing; a library without a remote stays local.
  const lonely = library(); await lonely.service.initGit();
  write(lonely.base, second, '---\ntitle: B\n---\n');
  const local = await lonely.service.syncLibrary();
  assert.deepEqual([local.committed, local.pushed, local.remote], [true, false, '']);
  assert.equal(git(lonely.base, 'log', '-1', '--format=%s'), '同步论文库：1 个文件');
  write(lonely.base, shared, 'changed without identity\n');
  // An unset identity is auto-detected on some machines; an empty one is what git rejects.
  const saved = { ...process.env }; process.env.GIT_AUTHOR_NAME = process.env.GIT_COMMITTER_NAME = process.env.GIT_AUTHOR_EMAIL = process.env.GIT_COMMITTER_EMAIL = '';
  try { await assert.rejects(lonely.service.syncLibrary(), /提交未完成，笔记文件的内容没有被改动：.*请先设置 git 的 user\.name 和 user\.email/); }
  finally { Object.assign(process.env, { GIT_AUTHOR_NAME: saved.GIT_AUTHOR_NAME, GIT_COMMITTER_NAME: saved.GIT_COMMITTER_NAME, GIT_AUTHOR_EMAIL: saved.GIT_AUTHOR_EMAIL, GIT_COMMITTER_EMAIL: saved.GIT_COMMITTER_EMAIL }); }
  assert.equal(git(lonely.base, 'status', '--porcelain'), 'M  ' + shared); // staged by add, content untouched
  const scoped = library();
  write(scoped.base, 'raw/private.md', 'source material');
  write(scoped.base, 'papers/UPPER.PDF', 'attachment');
  await scoped.service.initGit();
  assert.ok(!git(scoped.base, 'ls-files').includes('raw/private.md'));
  assert.ok(!git(scoped.base, 'ls-files').includes('UPPER.PDF'));
  write(scoped.base, 'project.js', 'local project file');
  git(scoped.base, 'add', 'project.js');
  write(scoped.base, 'reviewed.md', 'reviewed');
  const expected = await scoped.service.syncPreview();
  assert.deepEqual(expected.files.map(file => file.path), ['reviewed.md']);
  write(scoped.base, 'not-reviewed.md', 'new after preview');
  await assert.rejects(scoped.service.syncLibrary({ expected }), /待提交清单已变化/);
  assert.equal(git(scoped.base, 'rev-list', '--count', 'HEAD'), '1');
  await scoped.service.syncLibrary({ expected: await scoped.service.syncPreview() });
  assert.equal(git(scoped.base, 'diff', '--cached', '--name-only'), 'project.js');
  assert.ok(!git(scoped.base, 'ls-tree', '-r', '--name-only', 'HEAD').includes('project.js'));

  // 5. setRemote configures/updates origin safely, fetchRemote detects remote updates, syncDetails reports history, and in-progress merge blocks sync.
  const configured = library();
  await configured.service.initGit();
  await assert.rejects(configured.service.setRemote(''), /请输入远程仓库地址/);
  await assert.rejects(configured.service.setRemote('--upload-pack=evil'), /格式不正确/);
  await assert.rejects(configured.service.setRemote('not-a-url'), /完整的 Git 远程地址/);
  const remote2 = temp('pinakes-remote2-');
  const bare2 = path.join(remote2, 'lib2.git'); git(remote2, 'init', '-q', '--bare', bare2);
  const added = await configured.service.setRemote(bare2);
  assert.deepEqual(added, { remote: 'origin', url: bare2 });
  await configured.service.syncLibrary();
  const clone2 = path.join(remote2, 'clone2'); git(remote2, 'clone', '-q', bare2, clone2);
  write(clone2, 'remote-added.md', 'from another machine\n');
  git(clone2, 'add', '-A'); git(clone2, 'commit', '-qm', 'remote note'); git(clone2, 'push', '-q');
  assert.equal((await configured.service.syncPreview()).behind, 0);
  const fetched = await configured.service.fetchRemote();
  assert.equal(fetched.behind, 1);
  const details = await configured.service.syncDetails(fetched);
  assert.equal(details.remoteUrl, bare2);
  assert.ok(details.commits.length >= 1 && details.commits[0].message === '初始化论文库');
  // Detect an in-progress merge even if no library markdown file has conflict markers.
  fs.writeFileSync(path.join(configured.base, '.git', 'MERGE_HEAD'), '0000000000000000000000000000000000000000\n');
  const merging = await configured.service.syncPreview();
  assert.equal(merging.conflicted, true);
  assert.equal(merging.inProgress, 'merge');
  await assert.rejects(configured.service.syncLibrary(), /解决 Git 冲突/);
  fs.unlinkSync(path.join(configured.base, '.git', 'MERGE_HEAD'));

  console.log('Real git: first commit excludes private state and PDFs; sync commits, pushes, pulls, configures remote, fetches updates, and stops safely on conflicts.');
}

if (!haveGit) { console.log('Real git tests skipped: git is not installed.'); }
else run().catch((error) => { console.error(error); process.exitCode = 1; })
  .finally(() => { for (const dir of temporary) fs.rmSync(dir, { recursive: true, force: true }); });
