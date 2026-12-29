"use strict";
const fs = require("node:fs");
const { validate, limit } = require("./api.cjs");
if (!process.argv[2]) {
  console.error("用法：node check.cjs 文件.pinakes.json");
  process.exitCode = 1;
}
for (const file of process.argv.slice(2)) {
  try {
    if (fs.statSync(file).size > limit) throw Error("文件超过 512 KiB。");
    const spec = validate(
      new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(file)),
      "any",
    );
    console.log(
      file,
      "✓",
      spec.id,
      spec.name,
      spec.views?.join(", ") ?? spec.template,
    );
  } catch (e) {
    console.error(file, e.message);
    process.exitCode = 1;
  }
}
