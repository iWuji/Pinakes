"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { createAnnotationStore } = require("../src/pdf-annotations");

const pdf = "论文/A.pdf";
const entry = { page: 3, quote: "A quoted sentence.", rects: [{ x: 0.1, y: 0.2, w: 0.4, h: 0.03 }],
  color: "green", comment: "我的理解", translation: "引用的句子。", fingerprint: "v1" };

function setup(t) {
  const root = fs.mkdtempSync(join(tmpdir(), "pinakes-annotations-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const vault = { configDir: ".custom", adapter: { getFullPath: path => join(root, path) } };
  const file = join(root, ".custom/plugins/pinakes-explorer/pdf-annotations.json");
  const open = () => createAnnotationStore(vault);
  return { file, backup: file + ".bak", open, store: open() };
}

test("annotations persist locally, remain ordered and survive concurrent reader views", t => {
  const { file, backup, open, store } = setup(t);
  assert.deepEqual(store.list(pdf), []);
  assert.equal(fs.existsSync(file), false);
  const saved = store.save(pdf, entry);
  assert.ok(saved.id);
  assert.deepEqual(open().list(pdf), [saved]);
  const snapshot = fs.readFileSync(file);
  store.list(pdf)[0].rects[0].x = 1;
  assert.deepEqual(store.list(pdf), [saved]);
  const first = open().save(pdf, { ...entry, page: 1 });
  assert.deepEqual(fs.readFileSync(backup), snapshot);
  assert.deepEqual(store.list(pdf), [first, saved]);
  const edited = store.save(pdf, { id: saved.id, comment: "新想法" });
  assert.deepEqual(edited, { ...saved, comment: "新想法" });
  assert.deepEqual(open().list(pdf), [first, edited]);
  assert.equal(store.remove(pdf, first.id), true);
  assert.equal(store.remove(pdf, first.id), false);
  assert.deepEqual(open().list(pdf), [edited]);
  assert.equal(store.remove(pdf, edited.id), true);
  assert.deepEqual(open().list(pdf), []);
});

test("file and folder renames respect path boundaries and never overwrite annotations", t => {
  const { store, open } = setup(t);
  const a = store.save(pdf, entry);
  const b = store.save("论文/子/B.pdf", entry);
  const c = store.save("论文集/C.pdf", entry);
  assert.equal(store.rename("论文", "归档"), true);
  assert.equal(store.rename("归档/A.pdf", "归档/D.pdf"), true);
  const next = open();
  assert.deepEqual(next.list(pdf), []);
  assert.deepEqual(next.list("归档/D.pdf"), [a]);
  assert.deepEqual(next.list("归档/子/B.pdf"), [b]);
  assert.deepEqual(next.list("论文集/C.pdf"), [c]);
  assert.throws(() => store.rename("归档/D.pdf", "论文集/C.pdf"), /已有/);
  assert.deepEqual(next.list("归档/D.pdf"), [a]);
  assert.deepEqual(next.list("论文集/C.pdf"), [c]);
});

test("invalid selections and failed backup writes leave the original file intact", t => {
  const { store, file, backup } = setup(t);
  store.save(pdf, entry);
  const before = fs.readFileSync(file);
  for (const invalid of [{ quote: "" }, { page: 0 }, { rects: [] }, { rects: [{ x: 0.9, y: 0, w: 0.4, h: 1 }] }]) {
    assert.throws(() => store.save(pdf, { ...entry, ...invalid }), /无效/);
  }
  fs.mkdirSync(backup);
  assert.throws(() => store.save(pdf, entry));
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(fs.readdirSync(join(file, "..")).some(name => name.endsWith(".tmp")), false);
});

test("a damaged primary permits backup reads only, never destructive writes", t => {
  const { store, file, backup } = setup(t);
  const saved = store.save(pdf, entry);
  store.save(pdf, entry);
  const before = fs.readFileSync(backup);
  for (const invalid of ["{", '{"version":2,"files":{}}', '{"version":1,"files":{"a.pdf":[{}]}}']) {
    fs.writeFileSync(file, invalid);
    assert.deepEqual(store.list(pdf), [saved]);
    assert.throws(() => store.save(pdf, entry), /停止写入/);
    assert.throws(() => store.remove(pdf, saved.id), /停止写入/);
    assert.throws(() => store.rename(pdf, "B.pdf"), /停止写入/);
    assert.equal(fs.readFileSync(file, "utf8"), invalid);
    assert.deepEqual(fs.readFileSync(backup), before);
  }
  fs.writeFileSync(backup, "");
  assert.throws(() => store.list(pdf), /损坏/);
  fs.unlinkSync(file);
  assert.throws(() => store.save(pdf, entry), /损坏/);
  assert.equal(fs.existsSync(file), false);
});

test("AI batch rejects overlaps atomically, keeps original and edited items, and survives a reopen", t => {
  const { store, open } = setup(t);
  const manual = store.save(pdf, entry);
  const first = { ...entry, page: 1 }, second = { ...entry, page: 2 };
  assert.throws(() => store.addBatch(pdf, [first, entry]), /重叠/);
  assert.deepEqual(open().list(pdf), [manual]);
  const added = store.addBatch(pdf, [first,second]);
  const edited = open().save(pdf, { ...added[0], comment: "自己的补充" });
  assert.equal(store.undoBatch(pdf, added), 1);
  assert.deepEqual(open().list(pdf), [edited, manual]);
  assert.equal(store.undoBatch(pdf, added), 0);
});

test("PDF.js geometry isolates columns, clips partial lines, normalizes ligatures and avoids unreadable pages", async () => {
  const {annotationCandidates} = require("../src/ai/annotation-candidates");
  const row = (str,x,y) => ({ str, transform: [10,0,0,10,x,y], width:str.length*3, height:10 });
  let items = [row("First complete sentence on the left. Next sen-",40,60),
    row("tence explains the ﬁnal training objective.",40,73),
    row("A separate sentence on the right.",330,60)];
  const doc = { numPages:1, fingerprints:["v1"], getPage:async () => ({
    getViewport:()=>({width:600,height:800,rotation:0,convertToViewportPoint:(x,y)=>[x,y]}),
    getTextContent:async()=>({items,styles:{}}), cleanup(){}
  }) };
  const run = () => annotationCandidates(doc,new AbortController().signal,()=>{});
  const {candidates} = await run();
  assert.equal(candidates.length,3);
  assert.equal(candidates[1].quote,"Next sentence explains the final training objective.");
  assert.equal(candidates[1].rects.length,2);
  assert.ok(candidates[1].rects.every(r=>r.x+r.w<.5));
  assert.ok(candidates[2].rects[0].x>.5);
  items = [];
  await assert.rejects(run(),/OCR/);
});
