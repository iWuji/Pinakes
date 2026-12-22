"use strict";

const { lstatSync } = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const model = require("../src/main.js");
const { createLibraryService } = require("../src/library-service.js");
const { normalizeDoi, normalizeArxiv } = require("../src/paper-identity.js");

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { title: { type: "string" }, doi: { type: "string" }, arxiv: { type: "string" }, pdf: { type: "string" } },
  });
  if (positionals.length !== 1 || !Object.values(values).some(Boolean))
    throw new Error("用法 node tools/check-paper-identity.cjs <vault> [--title 标题] [--doi DOI] [--arxiv ID] [--pdf 文件]");
  if (values.doi && !normalizeDoi(values.doi)) throw new Error("DOI 格式无效。");
  if (values.arxiv && !normalizeArxiv(values.arxiv)) throw new Error("arXiv 标识无效。");

  const root = await fs.realpath(positionals[0]);
  const absolute = relative => path.join(root, relative);
  const files = [];
  const vault = {
    getMarkdownFiles: () => files,
    getAbstractFileByPath(relative) {
      try {
        const stat = lstatSync(absolute(relative));
        return stat.isFile() ? { path: relative, stat } : null;
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    read: file => fs.readFile(absolute(file.path), "utf8"),
    readBinary: file => fs.readFile(absolute(file.path)),
    adapter: {
      exists: async relative => fs.access(absolute(relative)).then(() => true, () => false),
      read: relative => fs.readFile(absolute(relative), "utf8"),
    },
  };
  const service = createLibraryService({ app: { vault }, plugin: { settings: {} }, model });
  const { scan = model.DEFAULT_SCHEMA.scan } = await service.schema();
  async function walk(relative = "") {
    for (const item of await fs.readdir(absolute(relative), { withFileTypes: true })) {
      if (item.name.startsWith(".")) continue;
      const next = relative ? relative + "/" + item.name : item.name;
      if (item.isDirectory() && !(scan.skip_dirs || []).includes(item.name)) await walk(next);
      else if (item.isFile() && item.name.endsWith(".md")) files.push({ path: next, basename: item.name.slice(0, -3) });
    }
  }
  await walk();
  const bytes = values.pdf ? await fs.readFile(values.pdf) : null;
  console.log(JSON.stringify(await service.checkPaperIdentity({ ...values, bytes }), null, 2));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
