"use strict";

const { createHash } = require("crypto");
const fs = require("fs/promises");
const { promisify } = require("util");
const zlib = require("zlib");
const inflateRaw = promisify(zlib.inflateRaw);
const deflateRaw = promisify(zlib.deflateRaw);

const STORE_EXTS = /\.(?:pdf|png|jpe?g|webp|gif|avif|zip|gz|bz2|xz|7z|mp4|mov|mp3|woff2?)$/i;
const MAX_ZIP32 = 0xffffffff;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function crc32ForImport(buffer) {
  let crc = 0xffffffff;
  const chunkSize = 4 * 1024 * 1024;
  for (let start = 0; start < buffer.length; start += chunkSize) {
    if (start) await new Promise((resolve) => setImmediate(resolve));
    const end = Math.min(start + chunkSize, buffer.length);
    for (let i = start; i < end; i++) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function sha256(data) {
  return createHash("sha256").update(Buffer.isBuffer(data) ? data : Buffer.from(data)).digest("hex");
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, Math.min(2107, date.getFullYear()));
  const dosTime = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

function sanitizeZipPath(raw) {
  if (typeof raw !== "string") return null;
  if (raw.includes("\0") || raw.includes("\\")) return null;
  let clean = raw.replace(/^\.\//, "");
  if (!clean || clean.startsWith("/") || /^[a-zA-Z]:/.test(clean) || clean.endsWith("/")) return null;
  const parts = clean.split("/");
  if (parts.some((seg) => !seg || seg === "." || seg === "..")) return null;
  return parts.join("/");
}

/**
 * Streaming ZIP writer (PKZIP 2.0, UTF-8 names, STORE for binaries / DEFLATE for text).
 * Writes directly to a file handle when outputPath is given so multi-GB vaults stay low-memory.
 */
function checkBundleLimits(entries) {
  if (entries.length >= 0xffff) throw new Error("文件数量超过当前 ZIP 格式的上限，请缩小导出范围。");
  let minimum = 22;
  for (const { path, size } of entries) {
    if (size >= MAX_ZIP32) throw new Error(`文件超过当前 ZIP 格式上限：${path}`);
    minimum += 76 + 2 * Buffer.byteLength(path);
    if (STORE_EXTS.test(path)) minimum += size || 0;
    if (minimum >= MAX_ZIP32) throw new Error("仅无需压缩的文件已达到 ZIP 格式的 4 GiB 上限。可排除 PDF 或按方向分批导出。");
  }
}

async function createZipWriter(outputPath = null, { signal } = {}) {
  const fh = outputPath ? await fs.open(outputPath, "w") : null;
  const chunks = fh ? null : [];
  const entries = [];
  let offset = 0;
  let closed = false;

  async function writeAt(buf, at) {
    let written = 0;
    while (written < buf.length) {
      signal?.throwIfAborted();
      const { bytesWritten } = await fh.write(buf, written, buf.length - written, at + written);
      if (!bytesWritten) throw new Error("写入压缩包失败。");
      written += bytesWritten;
    }
  }

  async function writeBuf(buf) {
    signal?.throwIfAborted();
    if (offset + buf.length > MAX_ZIP32) {
      throw new Error("导出包体积超过 4GB（标准 ZIP 上限），请使用「轻量笔记包」或分批迁移 PDF。");
    }
    if (fh) await writeAt(buf, offset);
    else chunks.push(buf);
    offset += buf.length;
  }

  async function addFile(relPath, rawData, mtime = new Date()) {
    const clean = sanitizeZipPath(relPath);
    if (!clean) throw new Error(`无效的打包路径：${relPath}`);
    const data = Buffer.isBuffer(rawData) ? rawData : Buffer.from(rawData);
    const nameBuf = Buffer.from(clean, "utf8");
    const crc = await crc32ForImport(data);
    signal?.throwIfAborted();
    const compress = data.length > 64 && !STORE_EXTS.test(clean);
    const body = compress ? await deflateRaw(data, { level: 6 }) : data;
    const method = compress && body.length < data.length ? 8 : 0;
    const payload = method === 8 ? body : data;
    const { dosTime, dosDate } = dosDateTime(mtime);
    const localOffset = offset;

    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    header.writeUInt16LE(method, 8);
    header.writeUInt16LE(dosTime, 10);
    header.writeUInt16LE(dosDate, 12);
    header.writeUInt32LE(crc, 14);
    header.writeUInt32LE(payload.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(nameBuf.length, 26);
    header.writeUInt16LE(0, 28);

    await writeBuf(header);
    await writeBuf(nameBuf);
    await writeBuf(payload);

    entries.push({ nameBuf, crc, method, compressedSize: payload.length, uncompressedSize: data.length, dosTime, dosDate, localOffset });
  }

  async function addStoredFile(relPath, absolutePath, onBytes) {
    if (!fh) throw new Error("流式导出需要本地输出文件。");
    const clean = sanitizeZipPath(relPath);
    if (!clean) throw new Error(`无效的打包路径：${relPath}`);
    const input = await fs.open(absolutePath, "r");
    try {
      const start = await input.stat();
      if (!start.isFile() || start.size >= MAX_ZIP32) throw new Error(`文件无法打包：${relPath}`);
      const nameBuf = Buffer.from(clean, "utf8");
      const localOffset = offset;
      const { dosTime, dosDate } = dosDateTime(start.mtime);
      const header = Buffer.alloc(30);
      header.writeUInt32LE(0x04034b50, 0);
      header.writeUInt16LE(20, 4);
      header.writeUInt16LE(0x0800, 6);
      header.writeUInt16LE(dosTime, 10);
      header.writeUInt16LE(dosDate, 12);
      header.writeUInt32LE(start.size, 18);
      header.writeUInt32LE(start.size, 22);
      header.writeUInt16LE(nameBuf.length, 26);
      await writeBuf(header);
      await writeBuf(nameBuf);
      let crc = 0xffffffff;
      let size = 0;
      const digest = createHash("sha256");
      for await (const chunk of input.createReadStream({ autoClose: false, highWaterMark: 1024 * 1024 })) {
        if (size + chunk.length > start.size) throw new Error(`文件在导出时增长：${relPath}`);
        for (const byte of chunk) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
        digest.update(chunk);
        await writeBuf(chunk);
        size += chunk.length;
        onBytes?.(size);
      }
      const latest = await input.stat();
      if (size !== start.size || latest.size !== size || latest.mtimeMs !== start.mtimeMs || latest.ctimeMs !== start.ctimeMs)
        throw new Error(`文件在导出时发生变化：${relPath}`);
      crc = (crc ^ 0xffffffff) >>> 0;
      const value = Buffer.alloc(4);
      value.writeUInt32LE(crc);
      await writeAt(value, localOffset + 14);
      entries.push({ nameBuf, crc, method: 0, compressedSize: size, uncompressedSize: size, dosTime, dosDate, localOffset });
      return { size, sha256: digest.digest("hex") };
    } finally { await input.close(); }
  }

  async function finish() {
    if (closed) return null;
    closed = true;
    try {
      if (entries.length > 0xffff) throw new Error("文件数量超过标准 ZIP 上限（65535）。");
      const cdOffset = offset;
      for (const e of entries) {
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(0x0800, 8);
        cd.writeUInt16LE(e.method, 10);
        cd.writeUInt16LE(e.dosTime, 12);
        cd.writeUInt16LE(e.dosDate, 14);
        cd.writeUInt32LE(e.crc, 16);
        cd.writeUInt32LE(e.compressedSize, 20);
        cd.writeUInt32LE(e.uncompressedSize, 24);
        cd.writeUInt16LE(e.nameBuf.length, 28);
        cd.writeUInt16LE(0, 30);
        cd.writeUInt16LE(0, 32);
        cd.writeUInt16LE(0, 34);
        cd.writeUInt16LE(0, 36);
        cd.writeUInt32LE(0, 38);
        cd.writeUInt32LE(e.localOffset, 42);
        await writeBuf(cd);
        await writeBuf(e.nameBuf);
      }
      const cdSize = offset - cdOffset;
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(0, 4);
      eocd.writeUInt16LE(0, 6);
      eocd.writeUInt16LE(entries.length, 8);
      eocd.writeUInt16LE(entries.length, 10);
      eocd.writeUInt32LE(cdSize, 12);
      eocd.writeUInt32LE(cdOffset, 16);
      eocd.writeUInt16LE(0, 20);
      await writeBuf(eocd);
      return fh ? { size: offset, count: entries.length } : { size: offset, count: entries.length, buffer: Buffer.concat(chunks) };
    } finally {
      if (fh) await fh.close();
    }
  }

  async function abort() {
    if (closed) return;
    closed = true;
    if (fh) {
      await fh.close().catch(() => {});
      if (outputPath) await fs.unlink(outputPath).catch(() => {});
    }
  }

  return { addFile, addStoredFile, finish, abort };
}

/**
 * Random-access ZIP reader supporting both file paths on disk and in-memory Buffers/Uint8Arrays.
 */
async function openZipReader(source) {
  let fh = null;
  let mem = null;
  let totalSize = 0;

  if (typeof source === "string") {
    fh = await fs.open(source, "r");
    totalSize = (await fh.stat()).size;
  } else if (source instanceof Uint8Array || Buffer.isBuffer(source)) {
    mem = Buffer.isBuffer(source) ? source : Buffer.from(source.buffer, source.byteOffset, source.byteLength);
    totalSize = mem.length;
  } else if (source instanceof ArrayBuffer) {
    mem = Buffer.from(source);
    totalSize = mem.length;
  } else {
    throw new Error("不支持的导入包来源，请选择有效的 .pinakes.zip 或 .zip 文件。");
  }

  async function readSlice(pos, len) {
    if (pos < 0 || len < 0 || pos + len > totalSize) throw new Error("导入包结构损坏或不完整。");
    if (mem) return mem.subarray(pos, pos + len);
    const buf = Buffer.alloc(len);
    let done = 0;
    while (done < len) {
      const res = await fh.read(buf, done, len - done, pos + done);
      if (!res.bytesRead) throw new Error("导入包读取中断，文件可能不完整。");
      done += res.bytesRead;
    }
    return buf;
  }

  async function close() {
    if (fh) { const handle = fh; fh = null; await handle.close().catch(() => {}); }
  }

  try {
    if (totalSize < 22) throw new Error("文件不是有效的 ZIP 压缩包。");
    const tailLen = Math.min(totalSize, 65557);
    const tail = await readSlice(totalSize - tailLen, tailLen);
    let eocdPos = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) { eocdPos = i; break; }
    }
    if (eocdPos < 0) throw new Error("文件不是有效的 ZIP 压缩包（缺少目录尾）。");
    const entryCount = tail.readUInt16LE(eocdPos + 10);
    const cdSize = tail.readUInt32LE(eocdPos + 12);
    const cdOffset = tail.readUInt32LE(eocdPos + 16);
    if (cdOffset === MAX_ZIP32 || cdSize === MAX_ZIP32) throw new Error("暂不支持 ZIP64 格式大包。");
    const cd = await readSlice(cdOffset, cdSize);
    const entries = [];
    let p = 0;
    for (let i = 0; i < entryCount && p + 46 <= cd.length; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) throw new Error("导入包目录损坏。");
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      const compressedSize = cd.readUInt32LE(p + 20);
      const uncompressedSize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const localOffset = cd.readUInt32LE(p + 42);
      const rawName = cd.subarray(p + 46, p + 46 + nameLen).toString("utf8");
      p += 46 + nameLen + extraLen + commentLen;
      if (rawName.endsWith("/")) continue;
      const clean = sanitizeZipPath(rawName);
      if (!clean) continue; // Ignore unsafe paths silently
      entries.push({ path: clean, method, crc, compressedSize, uncompressedSize, localOffset });
    }

    async function readBuffer(entry) {
      const local = await readSlice(entry.localOffset, 30);
      if (local.readUInt32LE(0) !== 0x04034b50) throw new Error(`无法读取条目：${entry.path}`);
      const nameLen = local.readUInt16LE(26);
      const extraLen = local.readUInt16LE(28);
      const dataStart = entry.localOffset + 30 + nameLen + extraLen;
      if (dataStart + entry.compressedSize > cdOffset || (entry.method === 0 && entry.compressedSize !== entry.uncompressedSize))
        throw new Error(`导入包条目大小无效：${entry.path}`);
      const raw = await readSlice(dataStart, entry.compressedSize);
      let out;
      if (entry.method === 0) out = mem ? Buffer.from(raw) : raw;
      else if (entry.method === 8) out = await inflateRaw(raw, { maxOutputLength: Math.max(1, entry.uncompressedSize) });
      else throw new Error(`不支持的压缩算法（${entry.method}）：${entry.path}`);
      if (out.length !== entry.uncompressedSize || await crc32ForImport(out) !== entry.crc)
        throw new Error(`文件校验失败（已损坏）：${entry.path}`);
      return out;
    }

    const byPath = new Map(entries.map((e) => [e.path, e]));
    return {
      entries,
      fingerprint: sha256(cd),
      get: (relPath) => byPath.get(relPath) || null,
      readBuffer,
      readText: async (entry) => (await readBuffer(entry)).toString("utf8"),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

const PORTABLE_SKIP_SEGMENTS = new Set([".obsidian", ".trash", ".git", ".local", "node_modules", "raw", "backups", "__MACOSX"]);

function isPortableVaultPath(relPath, { includeBinary = true } = {}) {
  const clean = sanitizeZipPath(relPath);
  if (!clean) return false;
  const parts = clean.split("/");
  if (parts.some((seg) => PORTABLE_SKIP_SEGMENTS.has(seg) || seg === ".DS_Store")) return false;
  if (parts.some((seg) => seg.startsWith(".") && seg !== ".compiled.json" && seg !== ".gitignore")) return false;
  if (clean.endsWith(".md")) return true;
  if (clean === "_schema/kinds.yml" || clean === "_schema/fields.yml" || clean === "_schema/.compiled.json") return true;
  if (clean === ".gitignore") return true;
  if (!includeBinary) return false;
  // In full bundle mode, include paper PDFs and figures/attachments inside content roots.
  return /^(?:papers|deep-research|ideas|assets)\//.test(clean);
}

const { RESEARCH_SCOPE, buildAiGuide } = require("./ai-instructions.js");
const SELF_CONTAINED_AI_GUIDE = buildAiGuide();

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

module.exports = {
  crc32,
  sha256,
  sanitizeZipPath,
  createZipWriter,
  checkBundleLimits,
  canStreamBundleFile: path => STORE_EXTS.test(path),
  openZipReader,
  isPortableVaultPath,
  RESEARCH_SCOPE,
  SELF_CONTAINED_AI_GUIDE,
  formatBytes,
};
