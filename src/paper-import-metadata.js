"use strict";

const { normalizeArxiv } = require("./paper-identity.js");

function filenameMetadata(file, guessFromPdf) {
  return { title: guessFromPdf(file.name).title,
    year: file.name.match(/(?:^|[^0-9])((?:19|20)\d{2})(?![0-9])/)?.[1] || "" };
}

function authorNames(value = "") {
  return (Array.isArray(value) ? value : String(value || "").split(/[,，;；]/)).map(author => author.trim()).filter(Boolean);
}

async function readPdfImportMetadata(file, extractPaperInfo) {
  if (!/\.pdf$/i.test(file.name)) throw new Error("无法读取有效的 PDF");
  const bytes = await file.arrayBuffer();
  if (!new TextDecoder().decode(bytes.slice(0, 1024)).includes("%PDF-")) throw new Error("无法读取有效的 PDF");
  try {
    const info = extractPaperInfo(bytes);
    const arxiv = normalizeArxiv(info.arxivId);
    const arxivYear = /^\d{4}\./.test(arxiv) ? "20" + arxiv.slice(0, 2) : "";
    return { ...info, arxiv, title: info.title?.length > 6 ? info.title : "", year: /^\d{4}$/.test(info.year) ? info.year : arxivYear };
  } catch (_) { return { unreadable: true }; }
}

module.exports = { filenameMetadata, authorNames, readPdfImportMetadata };
