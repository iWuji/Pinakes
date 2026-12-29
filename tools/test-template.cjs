// Rebuild without an existing template or personal vault settings. Exercise the
// shipped template with stubbed Templater prompts and vault operations.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pinakes-template-'));
const config = '.obsidian/plugins';
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

async function test() {
  const inputs = ['tools', 'installer/defaults', 'installer/seed/_schema', 'installer/seed/_templates', 'installer/seed/_dashboards',
    'installer/seed/.obsidian/snippets', 'main.js', 'manifest.json', 'styles.css'];
  const enabled = readJson(path.join(root, 'installer/template/.obsidian/community-plugins.json'));
  for (const plugin of enabled.filter(id => id !== 'pinakes-explorer'))
    for (const file of ['main.js', 'manifest.json', 'styles.css']) inputs.push(`installer/seed/${config}/${plugin}/${file}`);
  for (const src of inputs) fs.cpSync(path.join(root, src), path.join(tmp, src), { recursive: true });
  const build = output => execFileSync(process.env.PYTHON || 'python3', ['tools/make_template.py', '--out', output], { cwd: tmp, stdio: 'pipe' });
  build('clean');
  const personal = path.join(tmp, 'installer/seed', config, 'quickadd');
  fs.writeFileSync(path.join(personal, 'data.json'), '{"private":"not for release"}');
  fs.writeFileSync(path.join(personal, 'operations.json'), '{"private":true}');
  const pinakes = path.join(tmp, 'installer/seed', config, 'pinakes-explorer');
  fs.mkdirSync(pinakes, { recursive: true });
  fs.writeFileSync(path.join(pinakes, 'data.json'), '{"pdfDeepLKey":"private-test"}');
  fs.writeFileSync(path.join(pinakes, 'pdf-annotations.json'), '{"private":true}');
  fs.mkdirSync(path.join(pinakes, 'pdf-translations'));
  fs.writeFileSync(path.join(pinakes, 'pdf-translations', '1.json'), '[["test","private translation"]]');
  fs.mkdirSync(path.join(personal, 'backups'));
  fs.writeFileSync(path.join(personal, 'backups/note.md'), 'private content');
  fs.writeFileSync(path.join(tmp, 'installer/seed/.obsidian/appearance.json'), '{"personal":true}');
  build('personal');
  const inventory = dir => Object.fromEntries(fs.readdirSync(dir, { recursive: true }).sort()
    .filter(rel => fs.statSync(path.join(dir, rel)).isFile()).map(rel => [rel, fs.readFileSync(path.join(dir, rel)).toString('base64')]));
  assert.deepEqual(inventory(path.join(tmp, 'clean')), inventory(path.join(tmp, 'personal')));
  const out = path.join(tmp, 'clean');
  const plugin = id => readJson(path.join(out, config, id, 'data.json'));
  const quickAdd = plugin('quickadd');
  const choice = quickAdd.choices.find(item => item.id === 'paper-note-quickadd');
  assert.equal(choice.type, 'Template'); assert.equal(choice.command, true);
  const templater = plugin('templater-obsidian');
  assert.equal(path.posix.dirname(choice.templatePath), templater.templates_folder);
  assert.ok(templater.enabled_templates_hotkeys.includes(choice.templatePath));
  assert.equal(plugin('pdf-plus').author, '');
  assert.equal(plugin('pinakes-explorer').readingHistory, undefined);
  const template = fs.readFileSync(path.join(out, choice.templatePath), 'utf8');
  const prelude = /^<%\*([\s\S]*?)-?%>\s*/.exec(template);
  assert.ok(prelude);
  let moved;
  const answers = ['Fixture paper', 'fixture-paper', '2026', 'Fixture paper', 'fixture.pdf', 'ranking, retrieval', 'A fixture.', '', 'KDD 2026', ''];
  const tp = { system: { suggester: async (_, dirs) => { assert.deepEqual(Array.from(dirs), ['literature-text']); return 'literature-text'; },
    prompt: async () => { assert.ok(answers.length); return answers.shift(); } },
    file: { move: async destination => { moved = destination; } } };
  assert.deepEqual(fs.readdirSync(path.join(out, 'papers')).sort(), ['_unfiled', '【索引】papers.md']);
  const app = { vault: { getAbstractFileByPath: p => p === 'papers' ? { children: [
    { name: '_unfiled', children: [{ name: '【索引】_unfiled.md' }] },
    { name: 'missing-index', children: [] },
    { name: 'literature-text', children: [{ name: '【索引】literature-text.md' }] },
  ] } : null } };
  // Keeping the commands in a single function mirrors Templater's shared scope.
  const text = template.slice(prelude[0].length);
  const parts = text.split(/<%\s*([a-z_]+)\s*%>/i);
  const expression = parts.map((part, i) => i % 2 ? `String(${part})` : JSON.stringify(part)).join(' + ');
  const render = new AsyncFunction('tp', 'app', 'Notice', prelude[1] + '\nreturn ' + expression);
  const note = await render(tp, app, message => { throw Error(message); });
  assert.equal(moved, '/papers/literature-text/【2026】fixture-paper/【2026】fixture-paper');
  const output = path.join(out, moved.slice(1) + '.md');
  fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, note);
  assert.match(fs.readFileSync(output, 'utf8'), /title: "【2026】Fixture paper"/);
  assert.match(note, /^## 阅读随记$/m);
  assert.ok(note.includes('direction: "[[【索引】literature-text]]"'));
  // The accepted venue becomes a quoted property; an unknown one leaves no empty field.
  assert.match(note, /organization: ""\nvenue: "KDD 2026"\n# importance/);
  answers.push('Second paper', 'second-paper', '2025', 'Second paper', 'second.pdf', 'ranking', 'Summary.', '', '', '');
  const unknown = await render(tp, app, message => { throw Error(message); });
  assert.match(unknown, /^venue: ""$/m); // kept empty so the property stays editable in the note
  assert.doesNotMatch(note, /<%/);
  console.log('Clean template rebuild ignores personal state; QuickAdd preset resolves and its Templater script creates the fixture note.');
}

test().catch(error => { console.error(error.stderr?.toString() || error); process.exitCode = 1; })
  .finally(() => fs.rmSync(tmp, { recursive: true, force: true }));
