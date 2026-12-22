"use strict";

const constants = require("./constants.js");
const color = require("./color.js");
const schema = require("./schema.js");
const frontmatter = require("./frontmatter.js");
const pdfMeta = require("./pdf-meta.js");
const wikiIndex = require("./wiki-index.js");
const vaultPort = require("./vault-port.js");

module.exports = {
  ...constants,
  ...color,
  ...schema,
  ...frontmatter,
  ...pdfMeta,
  ...wikiIndex,
  ...vaultPort,
};
