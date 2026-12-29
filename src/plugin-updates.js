"use strict";
const fs = require("fs");
const path = require("path");
const { check, download, files, compare } = require("./github-updates");

// Obsidian renderer fetch blocks GitHub asset redirects under CORS.
function request(url, { signal, headers }, hops = 0) {
  return new Promise((resolve, reject) => {
    const req = require("https").get(url, { signal, headers }, (res) => {
      const status = res.statusCode;
      if (status >= 300 && status < 400 && res.headers.location && hops < 4) {
        res.destroy();
        try {
          const next = new URL(res.headers.location, url);
          if (
            ![
              "https://github.com",
              "https://release-assets.githubusercontent.com",
              "https://objects.githubusercontent.com",
            ].includes(next.origin) ||
            next.username ||
            next.password
          )
            throw Error("更新下载地址无效。");
          resolve(request(next.href, { signal, headers }, hops + 1));
        } catch (e) {
          reject(e);
        }
        return;
      }
      if (status !== 200) res.destroy();
      resolve({
        ok: status === 200,
        status,
        body: status === 200 ? require("stream").Readable.toWeb(res) : null,
      });
    });
    req.on("error", reject);
  });
}

function folder(plugin) {
  const { adapter, configDir } = plugin.app.vault;
  const base = adapter.getBasePath?.();
  const id = "pinakes-explorer";
  if (
    !base ||
    plugin.manifest.id !== id ||
    !configDir ||
    /[/\\]/.test(configDir) ||
    [".", ".."].includes(configDir)
  )
    throw Error("无法确认插件目录。");
  let dir = fs.realpathSync(base);
  for (const part of [configDir, "plugins", id]) {
    dir = path.join(dir, part);
    if (!fs.lstatSync(dir).isDirectory())
      throw Error("请在普通插件目录中更新。");
  }
  if (
    plugin.manifest.dir &&
    path.resolve(base, plugin.manifest.dir) !==
      path.resolve(base, configDir, "plugins", id)
  )
    throw Error("非标准安装路径，请手动更新。");
  return dir;
}
function install(
  plugin,
  version,
  buffers,
  compatible,
  replace = fs.renameSync,
) {
  const dir = folder(plugin);
  const old = files.map((name) => {
    const file = path.join(dir, name);
    if (!fs.lstatSync(file).isFile()) throw Error("插件文件异常，请手动更新。");
    return fs.readFileSync(file);
  });
  const current = JSON.parse(old[2]),
    next = JSON.parse(buffers[2]);
  if (
    current.id !== plugin.manifest.id ||
    current.version !== plugin.manifest.version ||
    next.id !== current.id ||
    next.version !== version ||
    compare(version, current.version) <= 0
  )
    throw Error("插件版本已变化，请重启 Obsidian 后检查。");
  if (
    !/^\d+\.\d+\.\d+$/.test(next.minAppVersion) ||
    !compatible(next.minAppVersion)
  )
    throw Error("请先升级 Obsidian 至 " + next.minAppVersion + " 或更高版本。");
  const backup = fs.mkdtempSync(path.join(dir, ".update-"));
  const done = [];
  try {
    for (const [i, name] of files.entries()) {
      fs.writeFileSync(path.join(backup, name), old[i], { flag: "wx" });
      fs.writeFileSync(path.join(backup, name + ".new"), buffers[i], {
        flag: "wx",
      });
    }
    // Commit manifest last. Each replacement is an atomic rename on this volume.
    for (const [i, name] of files.entries()) {
      const target = path.join(dir, name);
      if (!fs.readFileSync(target).equals(old[i])) throw Error("文件已变化");
      replace(path.join(backup, name + ".new"), target);
      done.push(name);
      if (!fs.readFileSync(target).equals(buffers[i])) throw Error("校验失败");
    }
  } catch {
    let failed = false;
    for (const name of done.reverse()) {
      try {
        fs.renameSync(path.join(backup, name), path.join(dir, name));
      } catch {
        failed = true;
      }
    }
    if (failed)
      throw Error("恢复未完成，请检查插件目录下的 " + path.basename(backup));
    fs.rmSync(backup, { recursive: true, force: true });
    throw Error("未完成更新，已保留原版本。");
  }
  return backup;
}
function pluginUpdater(plugin, { Notice, requireApiVersion }) {
  let available,
    busy = false,
    pending = false,
    disposed = false,
    redraw = () => {};
  async function run() {
    if (busy || disposed || pending) return;
    const updating = available;
    busy = true;
    redraw();
    try {
      if (!updating) {
        const result = await check("plugin", plugin.manifest.version, request);
        if (disposed) return;
        available = result;
        if (!result) new Notice("Pinakes 插件已是最新版本。");
      } else {
        const buffers = [];
        for (const asset of updating.assets) {
          const chunks = [];
          await download(asset, (b) => chunks.push(b), request);
          if (disposed) return;
          buffers.push(Buffer.concat(chunks));
        }
        install(plugin, updating.version, buffers, requireApiVersion);
        pending = true;
        new Notice("Pinakes 已更新。请重启 Obsidian 以加载新版本。", 10000);
      }
    } catch (e) {
      if (!disposed) new Notice("更新失败：" + e.message, 8000);
    } finally {
      busy = false;
      if (!disposed) redraw();
    }
  }
  plugin.register(() => {
    disposed = true;
    redraw = () => {};
  });
  return {
    render(container, Setting) {
      new Setting(container)
        .setName("Pinakes " + plugin.manifest.version)
        .addButton((btn) => {
          redraw = () =>
            btn
              .setDisabled(busy || pending)
              .setButtonText(
                pending
                  ? "重启后生效"
                  : busy
                    ? available
                      ? "正在更新…"
                      : "正在检查…"
                    : available
                      ? "更新至 " + available.version
                      : "检查更新",
              );
          redraw();
          btn.onClick(() => run());
        });
    },
    detach() {
      redraw = () => {};
    },
  };
}
module.exports = { install, pluginUpdater, request };
