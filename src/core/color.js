"use strict";

const { SCAFFOLD_PALETTE, COLOR_MIN_DISTANCE } = require("./constants.js");

function parseColor(s) {
  const v = String(s || "").trim();
  if (v.startsWith("#")) {
    if (v.length === 4) return [1, 2, 3].map((i) => parseInt(v[i] + v[i], 16));
    if (v.length >= 7) return [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16));
    return null;
  }
  const m = v.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (m) return [1, 2, 3].map((i) => Math.round(Number(m[i])));
  return null;
}

function mixHex(a, b, t) {
  const pa = parseColor(a), pb = parseColor(b);
  if (!pa || !pb || !pa.every(Number.isFinite) || !pb.every(Number.isFinite)) return a;
  const mix = pa.map((v, i) => Math.round(v + (pb[i] - v) * t));
  return "#" + mix.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("");
}

function rgbIntToHex(rgb) {
  return "#" + (rgb & 0xffffff).toString(16).padStart(6, "0");
}

function colorDistance(a, b) {
  const pa = parseColor(a), pb = parseColor(b);
  if (!pa || !pb) return Infinity;
  return Math.sqrt(pa.reduce((acc, v, i) => acc + (v - pb[i]) ** 2, 0));
}

function pickGraphColor(used) {
  return SCAFFOLD_PALETTE.find((c) =>
    used.every((u) => colorDistance(c, u) >= COLOR_MIN_DISTANCE)) || null;
}

module.exports = { parseColor, mixHex, rgbIntToHex, colorDistance, pickGraphColor };
