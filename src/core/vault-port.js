"use strict";

/**
 * VaultPort —— 跨平台存储端口契约。
 *
 * 为未来将 Pinakes 迁移至独立桌面 App（Electron / Tauri）或 Web 应用提供统一接缝：
 * 业务层依赖这组最小异步文件操作，而非直接绑定 Obsidian `app.vault`。
 *
 * @typedef {Object} VaultPort
 * @property {() => Promise<Array<{path: string, basename: string, stat?: {ctime?: number, mtime?: number, size?: number}}>>} listMarkdownFiles
 * @property {(path: string) => Promise<string>} readText
 * @property {(path: string, text: string) => Promise<void>} writeText
 * @property {(path: string, transform: (current: string) => string) => Promise<string>} processText
 * @property {(path: string) => Promise<ArrayBuffer>} readBinary
 * @property {(path: string, data: ArrayBuffer) => Promise<void>} writeBinary
 * @property {(path: string) => Promise<boolean>} exists
 * @property {(path: string) => Promise<{ctime?: number, mtime?: number, size?: number} | null>} getStat
 * @property {(path: string) => Promise<void>} mkdir
 * @property {(oldPath: string, newPath: string) => Promise<void>} rename
 * @property {(path: string, system?: boolean) => Promise<void>} trash
 */

/**
 * 创建基于 Obsidian `App` 的默认 VaultPort 实现。
 * @param {object} app
 * @returns {VaultPort}
 */
function createObsidianVaultPort(app) {
  const vault = app.vault;
  const requireFile = (path) => {
    const file = vault.getAbstractFileByPath(path);
    if (!file) throw new Error(`文件不存在：${path}`);
    return file;
  };
  return {
    async listMarkdownFiles() {
      return vault.getMarkdownFiles().map((file) => ({
        path: file.path,
        basename: file.basename,
        stat: file.stat,
      }));
    },
    async readText(path) {
      const file = vault.getAbstractFileByPath(path);
      if (file) return vault.read(file);
      return vault.adapter.read(path);
    },
    async writeText(path, text) {
      const file = vault.getAbstractFileByPath(path);
      if (file) await vault.modify(file, text);
      else await vault.adapter.write(path, text);
    },
    async processText(path, transform) {
      return vault.process(requireFile(path), transform);
    },
    async readBinary(path) {
      const file = vault.getAbstractFileByPath(path);
      if (file) return vault.readBinary(file);
      return vault.adapter.readBinary(path);
    },
    async writeBinary(path, data) {
      const file = vault.getAbstractFileByPath(path);
      if (file) await vault.modifyBinary(file, data);
      else await vault.adapter.writeBinary(path, data);
    },
    async exists(path) {
      if (vault.getAbstractFileByPath(path)) return true;
      return Boolean(await vault.adapter.exists?.(path));
    },
    async getStat(path) {
      const file = vault.getAbstractFileByPath(path);
      if (file?.stat) return file.stat;
      if (typeof vault.adapter.stat === "function") return vault.adapter.stat(path);
      return null;
    },
    async mkdir(path) {
      if (await vault.adapter.exists?.(path)) return;
      await vault.adapter.mkdir(path);
    },
    async rename(oldPath, newPath) {
      await app.fileManager.renameFile(requireFile(oldPath), newPath);
    },
    async trash(path, system = true) {
      await vault.trash(requireFile(path), system);
    },
  };
}

module.exports = { createObsidianVaultPort };
