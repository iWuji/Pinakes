const assert = require('node:assert/strict');
const { createPaperDiscovery } = require('../src/paper-discovery.js');

const direction = { path: 'models', groupPath: 'rec' };
const elsewhere = { path: 'generation', groupPath: 'other' };
const a = { path: 'a', kind: 'paper', title: 'A', reading: '未读', importance: 1 };
const b = { path: 'b', kind: 'paper', title: 'B', reading: '已读' };
const c = { path: 'c', kind: 'paper', title: 'C', reading: '已读', importance: 1 };

function input(papers, edges = []) {
  return {
    papers, createdAt: () => undefined,
    index: { nodes: new Map(papers.map(paper => [paper.path, paper])), edges },
    catalog: {
      byPath: new Map([[direction.path, direction], [elsewhere.path, elsewhere]]),
      byDomain: new Map([['rec', {}], ['other', {}]]),
      byPaper: new Map([['a', direction], ['b', direction], ['c', elsewhere], ['d', elsewhere]]),
    },
  };
}

async function testHistory() {
  let saved;
  const plugin = { settings: {}, saveData: async data => { saved = structuredClone(data); } };
  const discovery = createPaperDiscovery(plugin, () => 0);
  const papers = input([a, b, c]);
  assert.equal(discovery.select(papers).paper.path, 'a');
  assert.equal(discovery.select(papers, { step: 1, skipped: true }).paper.path, 'b');
  assert.equal(discovery.select(papers, { step: 1 }).paper.path, 'c');
  assert.equal(discovery.select(papers, { step: -1 }).paper.path, 'b');
  await discovery.flush();
  assert.deepEqual(saved.paperDiscovery.skipped, ['a']);
  assert.equal(saved.readingHistory, undefined, 'Previewing papers never creates an actual visit');
  const reopened = createPaperDiscovery({ ...plugin, settings: saved }, () => 0);
  assert.equal(reopened.select(papers).paper.path, 'b');
  assert.equal(reopened.select(papers, { step: 1 }).paper.path, 'c', 'Forward replays the existing trail');
  assert.equal(reopened.select(papers, { step: 1 }).paper.path, 'a', 'A new round can show previous items again');
  assert.equal(reopened.select(papers, { scope: 'rec' }).paper.path, 'a');
  assert.equal(reopened.select(papers, { step: 1 }).paper.path, 'b');
  assert.equal(reopened.select(papers, { scope: 'generation' }).canNext, false);
  assert.equal(reopened.select(papers, { step: 1 }).paper.path, 'c');
  assert.equal(reopened.select(papers, { scope: 'rec' }).paper.path, 'b');
  await reopened.rekey('b', 'renamed');
  const moved = input([a, { ...b, path: 'renamed' }, c]);
  moved.catalog.byPaper.set('renamed', direction);
  assert.equal(reopened.select(moved).paper.path, 'renamed');
  assert.equal(reopened.select(input([a, c])).paper.path, 'a');
}

function testSignals() {
  const papers = [a, { ...b, reading: '未读' }, { ...c, reading: '未读' }];
  const plugin = () => ({ settings: { readingHistory: [{ path: 'a' }] }, saveData: async () => {} });
  const discover = (type) => createPaperDiscovery(plugin(), () => 0.48)
    .select(input(papers, [{ src: 'c', dst: 'a', type }]));
  assert.equal(discover('link').paper.path, 'b', 'Recent direction gets weight but a Markdown link does not count as a relationship');
  const connected = discover('extends');
  assert.equal(connected.paper.path, 'c', 'An explicit paper relation increases the chance of discovery');
  assert.equal(connected.related.title, 'A');
}

function testStarPriority() {
  const high = { ...b, reading: '未读', importance: 5 };
  const readHigh = { ...c, importance: 5 };
  const candidates = input([a, high, readHigh]);
  const plugin = { settings: {}, saveData: async () => {} };
  const discovery = createPaperDiscovery(plugin, () => 0.45);
  assert.equal(discovery.select(candidates).paper.path, 'b', 'High stars raise the chance within the unread pool');
  assert.equal(discovery.select(candidates, { step: 1 }).paper.path, 'a', 'Unread still wins over a five-star read paper');
  assert.equal(discovery.select(candidates, { step: 1 }).paper.path, 'c', 'The read paper remains available in the same round');
  assert.equal(discovery.select(candidates, { reconsider: true }).paper.path, 'c', 'Refresh does not restart a completed round');

  const added = { ...a, path: 'new' };
  assert.equal(discovery.select(input([...candidates.papers, added]), { reconsider: true }).paper.path, 'new');
}

function testDirectionVariety() {
  const extra = { ...a, path: 'extra' };
  const candidates = input([a, { ...b, reading: '未读' }, extra, { ...c, reading: '未读' }]);
  candidates.catalog.byPaper.set(extra.path, direction);
  const plugin = { settings: {}, saveData: async () => {} };
  const discovery = createPaperDiscovery(plugin, () => 0.42);
  discovery.select(candidates, { path: 'a' });
  discovery.select(candidates, { path: 'b' });
  assert.equal(discovery.select(candidates, { step: 1 }).paper.path, 'c',
    'Two consecutive previews in a direction gently favor other directions');
  assert.equal(discovery.select(candidates, { scope: direction.path }).paper.path, 'b',
    'Restricting discovery to a direction still excludes out-of-scope papers');
}

function testSkipCooldown() {
  const candidates = input([a, { ...b, reading: '未读' }]);
  const discover = skipped => createPaperDiscovery({
    settings: { paperDiscovery: { scope: '', tracks: [], skipped } }, saveData: async () => {},
  }, () => 0.4).select(candidates).paper.path;
  assert.equal(discover(['a']), 'b');
  assert.equal(discover(['a', ...Array.from({ length: 12 }, (_, i) => `elsewhere-${i}`)]), 'a',
    'A skip loses influence as subsequent papers are skipped');
}

async function testCoalescedSave() {
  const writes = [];
  let unblock;
  const firstWrite = new Promise(resolve => { unblock = resolve; });
  const plugin = {
    settings: {},
    saveData: async settings => {
      writes.push(structuredClone(settings.paperDiscovery));
      if (writes.length === 1) await firstWrite;
    },
  };
  const candidates = input([a, b, c]);
  const discovery = createPaperDiscovery(plugin, () => 0);
  discovery.select(candidates);
  await Promise.resolve();
  assert.equal(writes.length, 1);
  let current;
  for (let i = 0; i < 100; i++) {
    current = discovery.select(candidates, { step: 1 }).paper.path;
  }
  assert.equal(writes.length, 1, 'Fast switching leaves only one write in flight');
  unblock();
  await discovery.flush();
  assert.equal(writes.length, 2, 'Waiting changes are persisted together');
  const track = writes[1].tracks[0];
  assert.equal(track.trail[track.cursor], current);
}

testHistory().then(async () => {
  testSignals();
  testStarPriority();
  testDirectionVariety();
  testSkipCooldown();
  await testCoalescedSave();
  console.log('Paper discovery verified: unread and star priorities, direction variety, skip cooldown, and scoped history.');
}).catch(error => { console.error(error); process.exitCode = 1; });
