"use strict";

// Geometry stays local. The model only sees numbered sentences.
async function annotationCandidates(doc, signal, progress, measure) {
  if (doc.numPages > 160) throw Error("论文超过 160 页，请按章节阅读。");
  const fingerprint = doc.fingerprints?.[0];
  if (!fingerprint) throw Error("无法确认 PDF 版本。");
  const segments = new Intl.Segmenter("en", { granularity: "sentence" });
  const candidates = [];
  let total = 0;
  for (let page = 1; page <= doc.numPages; page++) {
    signal.throwIfAborted();
    progress("定位原句 · " + page + "/" + doc.numPages);
    const pdfPage = await doc.getPage(page);
    const { width, height, convertToViewportPoint } = viewport(pdfPage);
    const { items, styles } = await pdfPage.getTextContent();
    const runs = [];
    function flush() {
      if (!runs.length) return;
      let text = "";
      for (const run of runs) {
        if (text && run.gap) {
          if (run.lineBreak && /[a-z]-$/i.test(text) && /^[a-z]/.test(run.str))
            text = text.slice(0, -1);
          else if (!text.endsWith(" ")) text += " ";
        }
        run.start = text.length;
        text += run.str;
      }
      for (const { segment, index } of segments.segment(text)) {
        const quote = segment.trim();
        if (
          quote.length < 22 ||
          quote.length > 480 ||
          !/[。！？.!?][”’"')\d]*$/u.test(quote) ||
          (quote.match(/\p{L}/gu) || []).length < 15
        )
          continue;
        const start = index + segment.indexOf(quote),
          end = start + quote.length;
        const rects = [];
        for (const r of runs) {
          if (r.start >= end || r.start + r.str.length <= start) continue;
          const part = (i) => {
            if (i <= 0) return 0;
            if (i >= r.str.length) return r.w;
            if (measure) measure.font = "100px " + r.font;
            const len = (s) => measure?.measureText(s).width || s.length;
            return (r.w * len(r.str.slice(0, i))) / len(r.str);
          };
          const x = Math.max(0, r.x + part(start - r.start));
          const right = Math.min(width, r.x + part(end - r.start));
          const y = Math.max(0, r.y - r.h * 0.82),
            bottom = Math.min(height, r.y + r.h * 0.2);
          if (right <= x || bottom <= y) continue;
          const last = rects.at(-1);
          if (
            last &&
            Math.abs(last.y * height - y) < r.h * 0.4 &&
            x >= last.x * width - 1 &&
            x - (last.x + last.w) * width < r.h * 1.6
          ) {
            last.w = Math.max(last.w, right / width - last.x);
          } else
            rects.push({
              x: x / width,
              y: y / height,
              w: (right - x) / width,
              h: (bottom - y) / height,
            });
        }
        if (rects.length && rects.length <= 9)
          candidates.push({ page, quote, rects });
      }
      runs.length = 0;
    }
    for (const item of items) {
      const str = item.str?.normalize("NFKC").replace(/\s+/g, " ");
      if (!str?.trim()) continue;
      if ((total += str.length) > 360000)
        throw Error("原文过长，请按章节阅读。");
      const [a, b, , d, u, v] = item.transform;
      if (
        a <= 0 ||
        Math.abs(b) > 0.01 ||
        d <= 0 ||
        item.width <= 0 ||
        item.dir === "rtl"
      ) {
        flush();
        continue;
      }
      const [x, y] = convertToViewportPoint(u, v);
      const h = item.height || d;
      const prev = runs.at(-1);
      const gap = prev && x - prev.x - prev.w;
      const nextLine = prev && y - prev.y > h * 0.55;
      if (
        prev &&
        (y < prev.y - h * 0.65 ||
          y - prev.y > h * 2.05 ||
          (nextLine
            ? Math.abs(x - runs.at(-1).left) > h * 3
            : gap > h * 2 || gap < -h))
      )
        flush();
      runs.push({
        str,
        x,
        y,
        h,
        w: item.width,
        font: styles[item.fontName]?.fontFamily || "serif",
        left: !runs.length || nextLine ? x : prev.left,
        lineBreak: nextLine,
        gap: nextLine || gap > h * 0.12,
      });
      if (runs.length > 500) flush();
    }
    flush();
    pdfPage.cleanup();
  }
  if (!candidates.length)
    throw Error("没有能可靠定位的原句。扫描件请先做 OCR。");
  return { candidates, fingerprint };
}

function viewport(page) {
  const v = page.getViewport({ scale: 1 });
  if (v.rotation) throw Error("暂不支持旋转页面，未添加批注。");
  return {
    width: v.width,
    height: v.height,
    convertToViewportPoint: (x, y) => v.convertToViewportPoint(x, y),
  };
}

module.exports = { annotationCandidates };
