"use strict";

// Only public release metadata and the canonical assets. Never reuse library credentials.
const { createHash } = require("crypto");
const REPO = "https://github.com/iWuji/Pinakes/releases";
const API = "https://api.github.com/repos/iWuji/Pinakes/releases";
const files = ["main.js", "styles.css", "manifest.json"];
const MB = 1024 * 1024;
function parts(v) {
  const m =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.(0|[1-9]\d*))?$/.exec(
      v,
    );
  if (!m) return null;
  const p = [
    ...m.slice(1, 4).map(Number),
    ["alpha", "beta", "rc", undefined].indexOf(m[4]),
    Number(m[5] || 0),
  ];
  return p.every(Number.isSafeInteger) ? p : null;
}
function compare(a, b) {
  const x = parts(a),
    y = parts(b);
  if (!x || !y) throw Error("无法识别版本号");
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}
function select(releases, kind, current, arch = "arm64") {
  const mac = kind === "mac";
  if ((!mac && kind !== "plugin") || !parts(current))
    throw Error("无法识别当前版本");
  let best = null;
  for (const r of releases) {
    const tag = r?.tag_name;
    if (
      typeof tag !== "string" ||
      r.draft ||
      (mac && !tag.startsWith("macos-"))
    )
      continue;
    const version = mac ? tag.slice(6) : tag;
    if (
      !parts(version) ||
      ((r.prerelease || version.includes("-")) &&
        !(mac && current.includes("-")))
    )
      continue;
    if (
      compare(version, current) <= 0 ||
      (best && compare(version, best.version) <= 0)
    )
      continue;
    const names = mac ? [`Pinakes-${version}-macOS-${arch}.dmg`] : files;
    const assets = names.map((name) => {
      const url = `${REPO}/download/${tag}/${name}`;
      const asset = r.assets?.find(
        (a) =>
          a.name === name &&
          a.state === "uploaded" &&
          a.browser_download_url === url,
      );
      const limit = mac ? 512 * MB : name === "manifest.json" ? 65536 : 24 * MB;
      if (
        !asset ||
        !Number.isSafeInteger(asset.size) ||
        asset.size <= 0 ||
        asset.size > limit ||
        !/^sha256:[a-f0-9]{64}$/.test(asset.digest)
      )
        return null;
      return { name, url, size: asset.size, hash: asset.digest.slice(7) };
    });
    if (assets.every(Boolean))
      best = { version, assets, page: REPO + "/tag/" + tag };
  }
  return best;
}
async function get(url, limit, write, request, timeout) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeout);
  try {
    const res = await request(url, {
      signal: abort.signal,
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: { Accept: "application/json", "User-Agent": "Pinakes-Updates" },
    });
    if (!res.ok || !res.body)
      throw Error(
        res.status === 403 || res.status === 429
          ? "GitHub 请求受限，请稍后重试。"
          : "GitHub 请求失败 (" + res.status + ")",
      );
    let n = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > limit) throw Error("更新文件超出预期大小");
      await write(value);
    }
    return n;
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
}
async function check(kind, current, request, arch) {
  for (let page = 1; page <= 5; page++) {
    const chunks = [];
    await get(
      API + "?per_page=50&page=" + page,
      8 * MB,
      (b) => chunks.push(b),
      request,
      15000,
    );
    const data = JSON.parse(Buffer.concat(chunks).toString());
    if (!Array.isArray(data)) throw Error("GitHub 返回格式错误");
    const best = select(data, kind, current, arch);
    if (best || data.length < 50) return best;
  }
  throw Error("未找到对应平台的发行记录，请查看 GitHub。");
}
async function download(asset, write, request) {
  const sha = createHash("sha256");
  const size = await get(
    asset.url,
    asset.size,
    async (bytes) => {
      sha.update(bytes);
      await write(bytes);
    },
    request,
    240000,
  );
  if (size !== asset.size || sha.digest("hex") !== asset.hash)
    throw Error("下载不完整或 SHA-256 不匹配，已停止更新。");
}
module.exports = { REPO, files, compare, select, check, download };
