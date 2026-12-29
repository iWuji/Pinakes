"use strict";
const fs = require("node:fs");
const { validate } = require("./api.cjs");
const [manifest, source, output] = process.argv.slice(2);
if (!manifest || !source || !output)
  throw Error(
    "用法：node pack.cjs manifest.json view.html output.pinakes.json",
  );
const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
pkg.app = { ...pkg.app, html: fs.readFileSync(source, "utf8") };
const spec = validate(JSON.stringify(pkg), "any");
fs.writeFileSync(output, JSON.stringify(spec, null, 2), { flag: "wx" });
console.log("✓", spec.id, output);
