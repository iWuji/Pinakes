const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { createHash } = require("node:crypto");
const {
  files,
  select,
  compare,
  check,
  download,
  REPO,
} = require("../src/github-updates");
const { install } = require("../src/plugin-updates");
const id = "pinakes-explorer";
const hash = (b) => createHash("sha256").update(b).digest("hex");
const release = (tag, names = files) => ({
  tag_name: tag,
  assets: names.map((name) => ({
    name,
    state: "uploaded",
    browser_download_url: REPO + "/download/" + tag + "/" + name,
    size: 3,
    digest: "sha256:" + hash("abc"),
  })),
});
test("separate Mac preview, stable, architecture and plugin tracks", async () => {
  const app = (v) =>
    release("macos-" + v, ["Pinakes-" + v + "-macOS-arm64.dmg"]);
  const previews = { ...app("0.2.0-alpha.10"), prerelease: true };
  const data = [
    app("0.1.9"),
    previews,
    release("1.2.8"),
    { ...release("1.5.0"), draft: true },
    release("ios-4.0.0"),
    release("1.2.10"),
    { ...release("1.3.0"), prerelease: true },
    release("9.9.9", []),
    release("2.0.0", files.slice(1)),
  ];
  assert.equal(select(data, "plugin", "0.1.2").version, "1.2.10");
  assert.equal(select(data, "mac", "0.2.0-alpha.9").version, "0.2.0-alpha.10");
  assert.equal(select(data, "mac", "0.1.8").version, "0.1.9");
  assert.equal(select(data, "mac", "0.2.0"), null);
  assert.equal(select(data, "mac", "0.1.8", "x86_64"), null);
  assert.equal(select(data, "plugin", "1.2.10"), null);
  assert.ok(compare("0.2.0", "0.2.0-rc.8") > 0);
  assert.throws(() => compare("1.2.3/../", "1.2.3"));
  const r = await check(
    "plugin",
    "1.0.1",
    async (url) =>
      new Response(
        JSON.stringify(
          url.endsWith("page=1") ? Array(50).fill(previews) : data,
        ),
      ),
  );
  assert.equal(r.version, "1.2.10");
});
test("ignore invalid hashes, paths and sizes, reject truncation, substitution and rate limits", async () => {
  const r = release("1.2.3");
  for (const bad of [
    { digest: null },
    { size: 0 },
    { size: 2 ** 30 },
    { browser_download_url: "https://example.org/main.js" },
  ]) {
    const modified = release("1.2.3");
    Object.assign(modified.assets[0], bad);
    assert.equal(select([modified], "plugin", "1.0.0"), null);
  }
  const [asset] = select([r], "plugin", "1.0.0").assets;
  for (const body of ["abc!", "ab", "bad"])
    await assert.rejects(
      download(
        asset,
        () => {},
        async () => new Response(body),
      ),
    );
  await download(
    asset,
    () => {},
    async () => new Response("abc"),
  );
  await assert.rejects(
    check("plugin", "1.0.0", async () => new Response("", { status: 403 })),
    /受限/,
  );
});
test("plugin keeps settings, notes and chats, backs up originals, restores failed installs", (t) => {
  const base = fs.mkdtempSync(path.join(tmpdir(), "pinakes-upgrade-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, ".obsidian/plugins", id);
  fs.mkdirSync(dir, { recursive: true });
  const plugin = {
    app: {
      vault: { configDir: ".obsidian", adapter: { getBasePath: () => base } },
    },
    manifest: { id, version: "1.0.0" },
  };
  const build = (version) =>
    [
      "js " + version,
      "css " + version,
      JSON.stringify({ version, id, minAppVersion: "1.7.0" }),
    ].map((s) => Buffer.from(s));
  const read = (d) => files.map((n) => fs.readFileSync(path.join(d, n)));
  const old = build("1.0.0"),
    next = build("1.1.0");
  files.forEach((n, i) => fs.writeFileSync(path.join(dir, n), old[i]));
  for (const n of ["data.json", "ai-chats", "my.md"])
    fs.writeFileSync(path.join(dir, n), "keep");
  const go = (compatible = () => true, move) =>
    install(plugin, "1.1.0", next, compatible, move);
  assert.throws(() => go(() => false), /Obsidian/);
  assert.throws(() => install(plugin, "2.0.0", next, () => true));
  for (const failed of files) {
    assert.throws(() =>
      go(undefined, (a, b) => {
        if (path.basename(b) === failed) throw Error("test");
        fs.renameSync(a, b);
      }),
    );
    assert.deepEqual(read(dir), old);
  }
  const backup = go();
  assert.deepEqual(read(dir), next);
  assert.deepEqual(read(backup), old);
  for (const n of ["data.json", "ai-chats", "my.md"])
    assert.equal(fs.readFileSync(path.join(dir, n), "utf8"), "keep");
  assert.throws(() => go());
});

test("legacy preferences cannot enable scheduled checks or add a toggle", () => {
  const plugin = {
    manifest: { version: "0.1.2" },
    settings: { checkUpdates: true },
    register(fn) { this.dispose = fn; },
  };
  const updater = require("../src/plugin-updates").pluginUpdater(plugin, {});
  const buttons = [];
  class Setting {
    setName() { return this; }
    addButton(setup) {
      setup({
        setDisabled() { return this; },
        setButtonText(text) { buttons.push(text); return this; },
        onClick(fn) { assert.equal(typeof fn, "function"); },
      });
    }
  }
  updater.render({}, Setting);
  assert.deepEqual(buttons, ["检查更新"]);
  updater.detach();
  plugin.dispose();
});
