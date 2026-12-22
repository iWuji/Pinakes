#!/usr/bin/env python3
"""Generate deterministic Pinakes product demo video (MP4), GIF, hero image, and verification keyframes."""

import argparse
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
OUT_MP4 = DOCS / "pinakes-demo.mp4"
OUT_GIF = DOCS / "pinakes-demo-v2.gif"
OUT_HERO = DOCS / "pinakes-paper-card.jpg"
KEYFRAME_DIR = Path("/tmp/pinakes-demo-frames")

FPS = 30
DURATION = 36.0
TOTAL_FRAMES = int(DURATION * FPS)
HERO_TIME = 12.2

LOGO_SVG_PATH = DOCS / "pinakes-logo.svg"
LOGO_SVG = LOGO_SVG_PATH.read_text(encoding="utf-8").strip() if LOGO_SVG_PATH.exists() else ""

# Monochrome small icon for the Obsidian ribbon.
RIBBON_ICON = """
<svg viewBox="0 0 100 100" fill="none" stroke="currentColor" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M50 26C41 19 24 18 12 22V77C24 73 41 74 50 81"/>
  <path d="M50 26C59 19 76 18 88 22V77C76 73 59 74 50 81"/>
  <path d="M50 26V34M50 73V81" opacity="0.7"/>
  <path d="M35 52C46 47 54 46 64 42.5"/>
  <circle cx="30" cy="54" r="6" fill="currentColor" stroke="none"/>
  <circle cx="69" cy="41" r="5.5" fill="currentColor" stroke="none"/>
</svg>
"""

HTML_TEMPLATE = r"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>Pinakes Demo</title>
<style>
  :root {
    --accent: #456b55;
    --accent-hover: #385845;
    --accent-soft: rgba(69, 107, 85, 0.12);
    --accent-ring: rgba(69, 107, 85, 0.28);
    --warm: #8c6239;
    --warm-soft: rgba(140, 98, 57, 0.10);
    --warm-border: rgba(140, 98, 57, 0.28);
    --green: #2e9e5b;
    --green-soft: rgba(46, 158, 91, 0.13);
    --green-text: #24573a;
    --paper: #fdfbf8;
    --canvas: #f3efe8;
    --surface: #ece6dc;
    --border: rgba(45, 36, 26, 0.11);
    --border-strong: rgba(45, 36, 26, 0.18);
    --text: #1f1c18;
    --muted: #625c53;
    --faint: #8a8276;
    --font: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    --serif: Georgia, "Times New Roman", "Songti SC", serif;
    --mono: "SF Mono", ui-monospace, Menlo, monospace;
    --shadow-win: 0 30px 75px rgba(38, 30, 20, 0.18), 0 8px 22px rgba(38, 30, 20, 0.08), inset 0 1px 0 rgba(255,255,255,0.7);
    --shadow-card: 0 14px 36px rgba(34, 26, 16, 0.10), 0 2px 8px rgba(34, 26, 16, 0.05);
    --shadow-sm: 0 2px 8px rgba(34, 26, 16, 0.06);
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1600px; height: 1000px; overflow: hidden;
    font-family: var(--font); color: var(--text);
    -webkit-font-smoothing: antialiased;
    background:
      radial-gradient(ellipse 1100px 760px at 14% 12%, #f8f3ea 0%, rgba(248,243,234,0) 70%),
      radial-gradient(ellipse 1000px 760px at 88% 86%, #e4ece6 0%, rgba(228,236,230,0) 68%),
      linear-gradient(135deg, #efe8dc 0%, #e7ece7 52%, #e8e0d4 100%);
  }

  /* Studio outer stage */
  .stage {
    position: relative;
    width: 1600px; height: 1000px;
    display: flex; align-items: center; justify-content: center;
    padding: 36px 56px 92px;
  }

  /* macOS Obsidian Window */
  .window {
    position: relative;
    width: 1488px; height: 872px;
    border-radius: 18px;
    background: var(--canvas);
    border: 1px solid rgba(45, 36, 26, 0.13);
    box-shadow: var(--shadow-win);
    overflow: hidden;
    display: flex; flex-direction: column;
  }
  .titlebar {
    height: 44px; flex: 0 0 44px;
    display: flex; align-items: center; justify-content: space-between;
    padding: 0 18px;
    background: #ece7de;
    border-bottom: 1px solid var(--border);
  }
  .traffic { display: flex; gap: 8px; width: 96px; }
  .traffic span { width: 12px; height: 12px; border-radius: 50%; display: block; }
  .traffic .r { background: #ff5f57; }
  .traffic .y { background: #febc2e; }
  .traffic .g { background: #28c840; }
  .tabs {
    display: flex; align-items: flex-end; gap: 6px; height: 100%; padding-top: 8px;
    flex: 1;
  }
  .tab {
    height: 36px; padding: 0 16px;
    border-radius: 10px 10px 0 0;
    font-size: 13px; font-weight: 500; color: var(--muted);
    display: flex; align-items: center; gap: 7px;
  }
  .tab.is-active {
    background: var(--paper); color: var(--text); font-weight: 600;
    border: 1px solid var(--border); border-bottom: none;
  }
  .tab-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); }
  .vault-badge {
    font-size: 12px; color: var(--faint); font-weight: 500;
    display: flex; align-items: center; gap: 6px;
  }

  .app-body {
    flex: 1; min-height: 0;
    display: flex; position: relative;
  }
  .ribbon {
    width: 50px; flex: 0 0 50px;
    background: #ebe5dc;
    border-right: 1px solid var(--border);
    display: flex; flex-direction: column; align-items: center;
    padding: 14px 0; gap: 14px;
  }
  .ribbon-btn {
    width: 34px; height: 34px; border-radius: 9px;
    display: flex; align-items: center; justify-content: center;
    color: var(--muted);
  }
  .ribbon-btn.is-active {
    background: var(--accent-soft); color: var(--accent);
  }
  .ribbon-btn svg { width: 19px; height: 19px; }

  .workspace {
    position: relative; flex: 1; min-width: 0; overflow: hidden;
    background: var(--canvas);
  }

  /* Scenes */
  .scene {
    position: absolute; inset: 0;
    opacity: 0; pointer-events: none;
    overflow: hidden;
  }

  /* ---------- Scene 1: Home ---------- */
  .home-inner {
    width: 1120px; margin: 0 auto; padding: 34px 20px 24px;
    display: flex; flex-direction: column; gap: 18px;
  }
  .home-header {
    display: flex; align-items: center; justify-content: space-between;
  }
  .home-brand { display: flex; align-items: center; gap: 12px; }
  .home-brand-logo { width: 42px; height: 42px; }
  .home-brand-logo svg { width: 100%; height: 100%; display: block; }
  .home-brand h1 { font-family: var(--serif); font-size: 30px; font-weight: 700; letter-spacing: -0.02em; }
  .home-stats { font-size: 13px; color: var(--muted); margin-top: 2px; }
  .home-actions { display: flex; align-items: center; gap: 10px; }
  .btn {
    height: 36px; padding: 0 15px; border-radius: 10px;
    border: 1px solid var(--border-strong);
    background: var(--paper); color: var(--text);
    font-size: 13.5px; font-weight: 550;
    display: inline-flex; align-items: center; gap: 6px;
    box-shadow: 0 1px 2px rgba(24,18,12,0.04);
  }
  .btn-primary {
    background: var(--accent); border-color: var(--accent); color: #fff;
    box-shadow: 0 2px 6px rgba(69,107,85,0.22);
  }
  .btn-soft {
    background: var(--accent-soft); border-color: var(--accent-ring); color: var(--accent);
  }
  .btn-sm { height: 29px; padding: 0 11px; font-size: 12.5px; border-radius: 8px; }

  .search-bar {
    height: 44px; padding: 0 16px;
    border-radius: 12px; background: var(--paper);
    border: 1px solid var(--border-strong);
    display: flex; align-items: center; gap: 10px;
    color: var(--faint); font-size: 14px;
    box-shadow: var(--shadow-sm);
  }
  .search-kbd {
    margin-left: auto; font-family: var(--mono); font-size: 11px;
    padding: 2px 7px; border-radius: 6px; background: var(--surface); color: var(--muted);
  }

  .continue-strip {
    display: flex; align-items: center; gap: 10px;
    height: 44px; padding: 0 16px; border-radius: 12px;
    background: var(--paper); border: 1px solid var(--border);
    font-size: 13.5px;
  }
  .continue-label {
    font-size: 12px; font-weight: 600; color: var(--accent);
    background: var(--accent-soft); padding: 2px 9px; border-radius: 999px;
  }
  .continue-title { font-weight: 600; color: var(--text); }
  .continue-meta { margin-left: auto; font-size: 12px; color: var(--faint); }

  /* Featured Shuffle Card */
  .featured-box {
    background: linear-gradient(180deg, #fdfbf8 0%, #f7f3ec 100%);
    border: 1px solid var(--border-strong);
    border-radius: 16px; padding: 20px 24px 18px;
    box-shadow: var(--shadow-sm);
    position: relative; overflow: hidden;
  }
  .featured-head {
    display: flex; align-items: center; justify-content: space-between;
    margin-bottom: 12px;
  }
  .featured-kicker {
    display: flex; align-items: center; gap: 8px;
    font-size: 15px; font-weight: 650; color: var(--text);
  }
  .kicker-dot {
    width: 24px; height: 24px; border-radius: 7px;
    background: var(--accent-soft); color: var(--accent);
    display: inline-flex; align-items: center; justify-content: center; font-size: 13px;
  }
  .scope-pill {
    font-size: 12.5px; color: var(--muted);
    background: var(--paper); border: 1px solid var(--border);
    padding: 4px 12px; border-radius: 999px;
  }
  .shuffle-viewport { position: relative; height: 150px; overflow: hidden; }
  .shuffle-slide { position: absolute; inset: 0; display: flex; flex-direction: column; gap: 8px; }
  .meta-line { display: flex; align-items: center; gap: 10px; font-size: 12.5px; }
  .dir-badge {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 2px 9px; border-radius: 999px; font-weight: 600;
    background: var(--accent-soft); color: var(--accent);
  }
  .dir-badge::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--accent); }
  .dir-badge.blue { background: rgba(0,114,178,0.10); color: #006199; }
  .dir-badge.blue::before { background: #0072B2; }
  .venue-text { color: var(--muted); font-weight: 550; }
  .paper-title-lg {
    font-size: 21px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.3; color: var(--text);
  }
  .paper-lead { font-size: 14px; color: #4a443c; line-height: 1.55; max-width: 92%; }
  .tag-row { display: flex; gap: 7px; margin-top: 2px; }
  .pill-tag {
    font-size: 11.5px; padding: 2px 9px; border-radius: 999px;
    background: rgba(45, 36, 26, 0.055); color: var(--muted); font-weight: 500;
  }
  .shuffle-actions {
    display: flex; align-items: center; justify-content: flex-end; gap: 10px;
    margin-top: 10px; padding-top: 12px; border-top: 1px solid var(--border);
  }
  .shuffle-actions .btn-prev { margin-right: auto; }

  /* Direction 3-col Grid */
  .section-head { display: flex; align-items: center; justify-content: space-between; margin-top: 4px; }
  .section-head h2 { font-size: 16px; font-weight: 650; }
  .dir-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
  .dir-card {
    background: var(--paper); border: 1px solid var(--border);
    border-radius: 14px; padding: 14px 16px;
    box-shadow: 0 1px 3px rgba(24,18,12,0.03);
    display: flex; flex-direction: column; gap: 8px;
  }
  .dir-card-title {
    display: flex; align-items: center; gap: 8px;
    font-size: 14.5px; font-weight: 650; padding-bottom: 6px;
    border-bottom: 1px solid var(--border);
  }
  .dir-card-dot { width: 9px; height: 9px; border-radius: 50%; }
  .dir-count { margin-left: auto; font-size: 12px; color: var(--faint); font-weight: 500; font-variant-numeric: tabular-nums; }
  .dir-item { display: flex; justify-content: space-between; font-size: 13px; color: var(--muted); }
  .dir-item span:last-child { color: var(--faint); font-variant-numeric: tabular-nums; }

  /* Activity Heatmap Strip */
  .heatmap-strip {
    background: var(--paper); border: 1px solid var(--border);
    border-radius: 14px; padding: 12px 16px;
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
  }
  .heatmap-title { font-size: 13.5px; font-weight: 650; }
  .heatmap-sub { font-size: 12px; color: var(--muted); margin-top: 2px; }
  .heatmap-grid { display: grid; grid-template-columns: repeat(42, 10px); grid-template-rows: repeat(5, 10px); gap: 3px; }
  .hm-cell { width: 10px; height: 10px; border-radius: 2.5px; background: #eae5dc; }
  .hm-1 { background: #d2e7db; } .hm-2 { background: #91b8a3; } .hm-3 { background: #53866c; } .hm-4 { background: #2c5c45; }

  /* ---------- Scene 2: Paper Card Modal ---------- */
  .backdrop-blur {
    position: absolute; inset: 0;
    filter: blur(8px) saturate(0.9);
    opacity: 0.55; transform: scale(1.015);
    pointer-events: none;
  }
  .modal-scrim {
    position: absolute; inset: 0;
    background: rgba(34, 28, 22, 0.22);
    display: flex; align-items: center; justify-content: center;
    padding: 28px;
  }
  .paper-modal {
    width: 960px;
    background: var(--paper);
    border-radius: 20px;
    border: 1px solid rgba(45, 36, 26, 0.14);
    box-shadow: 0 28px 68px rgba(24, 18, 12, 0.24), 0 4px 14px rgba(24, 18, 12, 0.08);
    overflow: hidden;
    display: flex; flex-direction: column;
  }
  .pm-top {
    display: flex; align-items: center; justify-content: space-between;
    padding: 16px 28px 12px;
    border-bottom: 1px solid var(--border);
    background: linear-gradient(180deg, #ffffff 0%, #faf6f0 100%);
  }
  .pm-crumb { font-size: 12.5px; color: var(--accent); font-weight: 600; display: flex; align-items: center; gap: 6px; }
  .pm-pool { font-size: 12px; color: var(--faint); margin-top: 2px; }
  .pm-body { padding: 22px 30px 18px; display: flex; flex-direction: column; gap: 16px; }
  .pm-title { font-size: 24px; font-weight: 700; letter-spacing: -0.025em; line-height: 1.3; color: var(--text); }
  .pm-identity { display: flex; align-items: center; gap: 10px; font-size: 13px; color: var(--muted); flex-wrap: wrap; }
  .pm-venue {
    background: var(--warm-soft); color: var(--warm);
    font-weight: 650; padding: 2px 9px; border-radius: 6px; font-size: 12px;
  }
  .pm-controls {
    display: flex; align-items: center; justify-content: space-between;
    padding-bottom: 14px; border-bottom: 1px solid var(--border);
  }
  .status-pills { display: flex; gap: 7px; }
  .status-pill {
    padding: 5px 13px; border-radius: 999px; font-size: 12.5px; font-weight: 550;
    background: var(--surface); color: var(--muted); border: 1px solid transparent;
  }
  .status-pill.is-on {
    background: var(--accent); color: #fff; font-weight: 600;
    box-shadow: 0 2px 6px rgba(69,107,85,0.28);
  }
  .stars { display: flex; gap: 4px; font-size: 19px; color: #d3c9ba; align-items: center; }
  .stars .on { color: #d49635; }
  .stars-label { font-size: 12px; color: var(--faint); margin-right: 6px; }

  .pm-section { display: flex; flex-direction: column; gap: 7px; }
  .pm-sec-head { display: flex; align-items: center; justify-content: space-between; font-size: 13px; font-weight: 650; color: var(--text); }
  .pm-sec-sub { font-size: 11.5px; color: var(--faint); font-weight: 500; }
  .pm-overview {
    background: #f6f2eb; border: 1px solid var(--border);
    border-radius: 12px; padding: 13px 16px;
    font-size: 14px; line-height: 1.68; color: #2e2922;
  }
  .pm-collapsibles { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .pm-collapse {
    display: flex; align-items: center; justify-content: space-between;
    padding: 9px 14px; border-radius: 10px;
    background: var(--canvas); border: 1px solid var(--border);
    font-size: 13px; font-weight: 600; color: var(--muted);
  }
  .pm-collapse span:last-child { font-size: 12px; color: var(--faint); font-weight: 500; }
  .pm-notes {
    border: 1px solid var(--warm-border);
    background: #fbf5ec; border-radius: 12px; padding: 12px 16px;
  }
  .pm-notes-head {
    display: flex; align-items: center; justify-content: space-between;
    font-size: 12.5px; font-weight: 650; color: var(--warm); margin-bottom: 6px;
  }
  .saved-badge {
    font-size: 11.5px; color: var(--green-text); font-weight: 600;
    background: var(--green-soft); padding: 2px 8px; border-radius: 999px;
  }
  .pm-notes-text { font-size: 14px; line-height: 1.65; color: #31261a; min-height: 26px; }
  .caret {
    display: inline-block; width: 2px; height: 15px; background: var(--warm);
    vertical-align: -2px; margin-left: 1px;
  }
  .pm-footer {
    display: flex; align-items: center; justify-content: space-between;
    padding: 14px 28px;
    border-top: 1px solid var(--border);
    background: #faf7f2;
  }
  .pm-foot-left { display: flex; gap: 9px; align-items: center; }

  /* ---------- Scene 3: Split AI Chat ---------- */
  .split { display: grid; grid-template-columns: 1fr 486px; height: 100%; }
  .doc-pane {
    padding: 28px 34px; overflow: hidden;
    background: var(--paper); border-right: 1px solid var(--border);
    display: flex; flex-direction: column; gap: 16px;
  }
  .doc-pane-head { display: flex; align-items: center; justify-content: space-between; font-size: 12.5px; color: var(--muted); }
  .pdf-badge {
    font-size: 11.5px; font-weight: 600; color: var(--accent);
    background: var(--accent-soft); padding: 3px 9px; border-radius: 999px;
  }
  .doc-title { font-size: 20px; font-weight: 700; line-height: 1.35; letter-spacing: -0.02em; }
  .doc-h2 { font-size: 15px; font-weight: 650; margin-top: 4px; color: var(--text); }
  .doc-p { font-size: 13.8px; line-height: 1.72; color: #3a342c; }
  .pdf-preview {
    border: 1px solid var(--border-strong); border-radius: 12px;
    background: #fff; padding: 16px 18px;
    box-shadow: var(--shadow-sm);
  }
  .pdf-preview-head {
    display: flex; justify-content: space-between; align-items: center;
    font-size: 12px; color: var(--muted); margin-bottom: 10px;
    padding-bottom: 7px; border-bottom: 1px solid var(--border);
  }
  .pdf-formula {
    background: #f8f6f2; border-radius: 8px; padding: 10px 14px;
    font-family: var(--serif); font-style: italic; font-size: 15px;
    text-align: center; color: #221d17; margin-bottom: 10px;
  }
  .mini-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  .mini-table th, .mini-table td {
    padding: 6px 8px; border-bottom: 1px solid var(--border); text-align: left;
  }
  .mini-table th { color: var(--muted); font-weight: 600; background: #faf7f2; }
  .mini-table .num { text-align: right; font-variant-numeric: tabular-nums; font-family: var(--mono); font-size: 12px; }
  .mini-table .hl { background: var(--accent-soft); font-weight: 650; color: var(--accent); }

  /* AI Chat Sidebar */
  .chat-pane {
    background: var(--canvas); display: flex; flex-direction: column;
    padding: 12px 14px 14px; gap: 8px; position: relative;
  }
  .chat-top { display: flex; align-items: center; justify-content: space-between; padding: 2px 2px 4px; }
  .chat-top b { font-size: 15px; font-weight: 650; }
  .chat-tools { display: flex; gap: 5px; font-size: 12px; color: var(--muted); }
  .icon-chip {
    width: 28px; height: 28px; border-radius: 8px;
    display: inline-flex; align-items: center; justify-content: center;
    background: transparent; border: 1px solid transparent;
  }
  .icon-chip.on { background: var(--accent-soft); color: var(--accent); border-color: var(--accent-ring); }
  .scope-card {
    background: var(--paper); border: 1px solid var(--border);
    border-radius: 11px; padding: 8px 11px;
    display: flex; flex-direction: column; gap: 5px;
  }
  .scope-title { font-size: 13px; font-weight: 650; color: var(--text); }
  .scope-meta { font-size: 11.5px; color: var(--muted); }
  .scope-btns { display: flex; gap: 5px; margin-top: 2px; }
  .scope-btns span {
    font-size: 11px; padding: 2px 8px; border-radius: 6px;
    background: var(--surface); color: var(--text); font-weight: 550;
  }
  .scope-btns span.pdf-img { background: var(--accent-soft); color: var(--accent); }

  .chat-log {
    flex: 1; min-height: 0; overflow: hidden;
    display: flex; flex-direction: column; gap: 10px;
    padding: 6px 2px;
  }
  .bubble-user {
    align-self: flex-end; max-width: 86%;
    background: rgba(69, 107, 85, 0.14); color: var(--text);
    padding: 9px 13px; border-radius: 14px 14px 4px 14px;
    font-size: 13px; line-height: 1.5; font-weight: 500;
  }
  .bubble-ai {
    align-self: flex-start; width: 100%;
    background: var(--paper); border: 1px solid var(--border);
    padding: 12px 13px; border-radius: 12px;
    font-size: 12.6px; line-height: 1.58; color: var(--text);
    box-shadow: 0 1px 4px rgba(24,18,12,0.035);
  }
  .bubble-ai p { margin-bottom: 8px; }
  .bubble-ai p:last-child { margin-bottom: 0; }
  .cite {
    display: inline-block; padding: 0 4px; border-radius: 4px;
    font-size: 11px; font-weight: 650; color: var(--accent);
    background: var(--accent-soft); font-variant-numeric: tabular-nums;
  }
  .ref-bar {
    margin-top: 8px; padding-top: 7px; border-top: 1px solid var(--border);
    display: flex; align-items: center; justify-content: space-between;
    font-size: 11.5px; color: var(--muted);
  }
  .jump-pill {
    font-size: 11px; font-weight: 600; color: var(--accent);
    background: var(--accent-soft); border: 1px solid var(--accent-ring);
    padding: 2px 8px; border-radius: 999px;
  }

  .chip-bar { display: flex; flex-wrap: wrap; gap: 6px; min-height: 24px; }
  .chip-skill {
    font-size: 11.5px; font-weight: 600;
    color: var(--warm); background: var(--warm-soft); border: 1px solid var(--warm-border);
    padding: 3px 9px; border-radius: 999px;
  }
  .chip-ref {
    font-size: 11.5px; font-weight: 600;
    color: var(--accent); background: var(--accent-soft); border: 1px solid var(--accent-ring);
    padding: 3px 9px; border-radius: 999px;
  }

  .composer-wrap { position: relative; }
  .popover {
    position: absolute; left: 0; right: 0; bottom: calc(100% + 8px);
    background: var(--paper); border: 1px solid var(--border-strong);
    border-radius: 13px; padding: 6px;
    box-shadow: 0 12px 30px rgba(24,18,12,0.14);
    display: flex; flex-direction: column; gap: 2px;
    z-index: 10;
  }
  .pop-title { font-size: 11px; font-weight: 600; color: var(--faint); padding: 3px 9px 4px; }
  .pop-item {
    display: grid; grid-template-columns: auto 1fr; gap: 2px 8px;
    padding: 7px 10px; border-radius: 9px; font-size: 12.5px;
  }
  .pop-item.is-active { background: var(--accent-soft); color: var(--accent); }
  .pop-item b { font-weight: 650; }
  .pop-item .pop-key { font-family: var(--mono); font-size: 11.5px; color: var(--muted); }
  .pop-item.is-active .pop-key { color: var(--accent); }
  .pop-item small { grid-column: 1 / -1; font-size: 11px; color: var(--muted); }

  .composer {
    background: var(--paper); border: 1px solid var(--border-strong);
    border-radius: 13px; padding: 10px 12px 8px;
    box-shadow: var(--shadow-sm);
  }
  .composer-input {
    font-size: 13px; line-height: 1.5; color: var(--text);
    min-height: 40px; white-space: pre-wrap;
  }
  .composer-input .placeholder { color: var(--faint); }
  .composer-foot {
    display: flex; align-items: center; justify-content: space-between;
    margin-top: 6px; padding-top: 6px; border-top: 1px solid var(--border);
  }
  .composer-opts { display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: var(--muted); }
  .model-pill {
    padding: 2px 8px; border-radius: 6px; background: var(--surface); color: var(--text); font-weight: 550;
  }
  .send-btn {
    width: 28px; height: 28px; border-radius: 8px;
    background: var(--accent); color: #fff;
    display: inline-flex; align-items: center; justify-content: center;
    font-size: 14px; font-weight: 700;
  }

  /* ---------- Scene 4: AI Edit Diff Review ---------- */
  .edit-view {
    padding: 30px 44px; height: 100%; display: flex; flex-direction: column; gap: 18px;
    background: var(--canvas);
  }
  .edit-header {
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
  }
  .edit-header h2 { font-size: 23px; font-weight: 700; letter-spacing: -0.025em; }
  .edit-sub { font-size: 13px; color: var(--muted); margin-top: 4px; display: flex; align-items: center; gap: 10px; }
  .safety-badge {
    font-size: 12px; font-weight: 600; color: var(--green-text);
    background: var(--green-soft); padding: 3px 10px; border-radius: 999px;
  }
  .diff-card {
    background: var(--paper); border: 1px solid var(--border-strong);
    border-radius: 16px; padding: 20px 22px;
    box-shadow: var(--shadow-sm);
    display: flex; flex-direction: column; gap: 14px;
  }
  .diff-sec-head { display: flex; align-items: center; gap: 10px; font-size: 16px; font-weight: 650; }
  .op-tag {
    font-size: 11.5px; font-weight: 600; color: var(--accent);
    background: var(--accent-soft); padding: 2px 9px; border-radius: 999px;
  }
  .diff-pair {
    display: grid; grid-template-columns: 1fr 1fr;
    border: 1px solid var(--border-strong); border-radius: 12px; overflow: hidden;
  }
  .diff-col { padding: 16px 20px; font-size: 14px; line-height: 1.7; }
  .diff-col + .diff-col {
    border-left: 1px solid var(--border);
    background: rgba(46, 158, 91, 0.085);
  }
  .diff-col h4 { font-size: 12px; font-weight: 650; color: var(--muted); margin-bottom: 10px; text-transform: uppercase; letter-spacing: 0.04em; }
  .diff-col + .diff-col h4 { color: var(--green-text); }
  .diff-col ul { padding-left: 18px; display: flex; flex-direction: column; gap: 8px; }
  .diff-sources {
    display: flex; align-items: center; gap: 10px;
    background: var(--canvas); border: 1px solid var(--border);
    border-radius: 10px; padding: 10px 14px; font-size: 12.5px; color: var(--muted);
  }
  .protected-row {
    background: var(--warm-soft); border: 1px solid var(--warm-border);
    border-radius: 12px; padding: 12px 18px;
    display: flex; align-items: center; justify-content: space-between;
    font-size: 13px; color: #5b3f24;
  }
  .applied-banner {
    background: var(--green-soft); border: 1px solid rgba(46,158,91,0.32);
    color: var(--green-text); border-radius: 12px; padding: 12px 18px;
    font-size: 13.5px; font-weight: 650;
    display: flex; align-items: center; justify-content: space-between;
  }

  /* ---------- Scene 5: Relation Graph ---------- */
  .graph-wrap {
    height: 100%; display: flex; flex-direction: column;
    background: var(--paper); position: relative;
  }
  .graph-top {
    height: 54px; padding: 0 22px;
    border-bottom: 1px solid var(--border);
    background: #faf7f2;
    display: flex; align-items: center; justify-content: space-between;
  }
  .graph-crumbs { font-size: 13.5px; color: var(--muted); display: flex; gap: 7px; align-items: center; }
  .graph-crumbs b { color: var(--text); font-weight: 650; }
  .seg-ctrl {
    display: inline-flex; padding: 3px; border-radius: 10px;
    background: var(--surface); border: 1px solid var(--border); gap: 2px;
  }
  .seg-ctrl span {
    padding: 5px 14px; border-radius: 7px; font-size: 12.5px; font-weight: 550; color: var(--muted);
  }
  .seg-ctrl span.is-on {
    background: var(--paper); color: var(--accent); font-weight: 650;
    box-shadow: 0 1px 3px rgba(24,18,12,0.08);
  }
  .graph-stage {
    position: relative; flex: 1;
    background: radial-gradient(circle at 50% 48%, #fdfbf8 15%, #efe9df 100%);
  }
  .graph-svg { width: 100%; height: 100%; display: block; }
  .graph-legend {
    position: absolute; top: 18px; left: 20px;
    background: rgba(253, 251, 248, 0.88); backdrop-filter: blur(12px);
    border: 1px solid var(--border); border-radius: 12px;
    padding: 10px 14px; display: flex; flex-direction: column; gap: 6px;
    font-size: 12px; color: var(--muted); box-shadow: var(--shadow-sm);
  }
  .lg-row { display: flex; align-items: center; gap: 8px; }
  .lg-line { width: 18px; height: 2.5px; border-radius: 2px; display: inline-block; }
  .graph-ask-btn {
    position: absolute; bottom: 20px; left: 20px;
    box-shadow: var(--shadow-sm);
  }
  .graph-card {
    position: absolute; bottom: 20px; right: 20px; width: 320px;
    background: rgba(253, 251, 248, 0.94); backdrop-filter: blur(16px);
    border: 1px solid var(--border-strong); border-radius: 15px;
    padding: 16px 18px; box-shadow: var(--shadow-card);
    display: flex; flex-direction: column; gap: 9px;
  }
  .gc-title { font-size: 15px; font-weight: 700; line-height: 1.35; }
  .gc-meta { font-size: 12px; color: var(--muted); }
  .gc-sum { font-size: 12.5px; color: #433d35; line-height: 1.55; }
  .gc-acts { display: flex; gap: 8px; margin-top: 2px; }

  /* ---------- Scene 6: Closing ---------- */
  .closing {
    width: 100%; height: 100%;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 24px; padding: 48px;
    background:
      radial-gradient(ellipse 900px 560px at 50% 42%, #fdfbf8 0%, rgba(253,251,248,0) 70%),
      linear-gradient(155deg, #f3ede3 0%, #e7eee9 100%);
  }
  .closing-logo { width: 92px; height: 92px; filter: drop-shadow(0 12px 24px rgba(38,61,53,0.16)); }
  .closing-logo svg { width: 100%; height: 100%; display: block; }
  .closing h1 { font-family: var(--serif); font-size: 52px; font-weight: 700; letter-spacing: -0.025em; color: #1f2b24; }
  .closing-tagline { font-size: 21px; color: #464038; font-weight: 500; }
  .closing-cards { display: grid; grid-template-columns: repeat(3, 290px); gap: 18px; margin-top: 8px; }
  .c-card {
    background: rgba(255, 253, 250, 0.85); border: 1px solid var(--border-strong);
    border-radius: 16px; padding: 20px 22px; text-align: left;
    box-shadow: var(--shadow-sm);
    display: flex; flex-direction: column; gap: 6px;
  }
  .c-card-icon {
    width: 34px; height: 34px; border-radius: 9px;
    background: var(--accent-soft); color: var(--accent);
    display: inline-flex; align-items: center; justify-content: center; font-size: 16px; margin-bottom: 4px;
  }
  .c-card b { font-size: 15.5px; color: var(--text); }
  .c-card span { font-size: 13px; color: var(--muted); line-height: 1.5; }
  .closing-foot { font-size: 13px; color: var(--faint); margin-top: 6px; letter-spacing: 0.01em; }

  /* ---------- Animated Cursor & Click Ripple ---------- */
  .cursor {
    position: fixed; left: 0; top: 0; width: 28px; height: 28px;
    pointer-events: none; z-index: 900;
    filter: drop-shadow(0 3px 6px rgba(0,0,0,0.28));
    transform-origin: 4px 2px;
  }
  .ripple {
    position: fixed; left: 0; top: 0; width: 46px; height: 46px;
    border-radius: 50%; border: 2.5px solid var(--accent);
    background: rgba(69, 107, 85, 0.16);
    pointer-events: none; z-index: 890; opacity: 0;
    transform: translate(-50%, -50%) scale(0.3);
  }

  /* ---------- Bottom Floating Caption ---------- */
  .caption {
    position: fixed; left: 50%; bottom: 26px; transform: translateX(-50%);
    height: 48px; padding: 0 22px 0 10px;
    border-radius: 999px;
    background: rgba(31, 30, 27, 0.88);
    backdrop-filter: blur(14px);
    color: #f6f3ed;
    display: flex; align-items: center; gap: 12px;
    box-shadow: 0 12px 32px rgba(24, 18, 12, 0.24);
    z-index: 850;
  }
  .cap-tag {
    height: 30px; padding: 0 12px; border-radius: 999px;
    background: var(--accent); color: #fff;
    font-size: 12.5px; font-weight: 650;
    display: inline-flex; align-items: center;
  }
  .cap-text { font-size: 14.5px; font-weight: 500; letter-spacing: 0.01em; white-space: nowrap; }
</style>
</head>
<body>
<div class="stage">
  <div class="window">
    <div class="titlebar">
      <div class="traffic"><span class="r"></span><span class="y"></span><span class="g"></span></div>
      <div class="tabs">
        <div class="tab is-active" id="tab-home"><span class="tab-dot"></span><span id="tab-label">Pinakes 首页</span></div>
        <div class="tab">papers / 生成式推荐</div>
        <div class="tab">关系图谱</div>
      </div>
      <div class="vault-badge">Research-Wiki · Obsidian Desktop</div>
    </div>
    <div class="app-body">
      <div class="ribbon">
        <div class="ribbon-btn is-active" id="rib-home">__RIBBON_ICON__</div>
        <div class="ribbon-btn" id="rib-chat">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        </div>
        <div class="ribbon-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.2 7l7.4.6M7.3 8.2l3.4 7.6M16.5 10l-3.2 5.8"/></svg>
        </div>
      </div>
      <div class="workspace">

        <!-- SCENE 1: HOME & SHUFFLE -->
        <div class="scene" id="scene-1">
          <div class="home-inner">
            <div class="home-header">
              <div class="home-brand">
                <div class="home-brand-logo">__LOGO_SVG__</div>
                <div>
                  <h1>Pinakes</h1>
                  <div class="home-stats">653 篇论文 · 4 个大类别 · 28 个研究方向 · 142 篇未读</div>
                </div>
              </div>
              <div class="home-actions">
                <span class="btn">问 AI</span>
                <span class="btn btn-primary">＋ 添加论文</span>
                <span class="btn">⋯</span>
              </div>
            </div>
            <div class="search-bar">
              <span>🔍</span>
              <span>搜索论文标题、作者、标签或研究方向…</span>
              <span class="search-kbd">⌘ K</span>
            </div>
            <div class="continue-strip">
              <span class="continue-label">上次阅读</span>
              <span class="continue-title">TIGER: Recommender Systems with Generative Retrieval</span>
              <span class="continue-meta">NeurIPS 2023 · 阅读随记 3 条 ›</span>
            </div>
            <div class="featured-box">
              <div class="featured-head">
                <div class="featured-kicker"><span class="kicker-dot">⇄</span><span>刷一刷</span></div>
                <span class="scope-pill">全部方向 ▾</span>
              </div>
              <div class="shuffle-viewport">
                <div class="shuffle-slide" id="slide-a">
                  <div class="meta-line">
                    <span class="dir-badge blue">推理与对齐 / 强化学习</span>
                    <span class="venue-text">arXiv 2025 · DeepSeek-AI</span>
                  </div>
                  <div class="paper-title-lg">DeepSeek-R1: Incentivizing Reasoning Capability in LLMs via RL</div>
                  <div class="paper-lead">仅靠大规模纯强化学习（GRPO）即可涌现自我验证、反思与长思维链能力；结合冷启动数据后可高效蒸馏至小参数模型。</div>
                  <div class="tag-row"><span class="pill-tag">GRPO</span><span class="pill-tag">Reasoning</span><span class="pill-tag">RLVR</span></div>
                </div>
                <div class="shuffle-slide" id="slide-b">
                  <div class="meta-line">
                    <span class="dir-badge">LLM4Rec / 生成式推荐</span>
                    <span class="venue-text">SIGIR 2026</span>
                  </div>
                  <div class="paper-title-lg">Learning Semantic Tokens for Generative Recommendation</div>
                  <div class="paper-lead">将物品表示为离散语义标记，融合内容语义与协同行为，在长交互序列下实现端到端生成式检索与召回。</div>
                  <div class="tag-row"><span class="pill-tag">生成式推荐</span><span class="pill-tag">Semantic ID</span><span class="pill-tag">Tokenization</span></div>
                </div>
              </div>
              <div class="shuffle-actions">
                <span class="btn btn-sm btn-prev">‹ 上一篇</span>
                <span class="btn btn-sm" id="btn-shuffle-next">↻ 换一篇</span>
                <span class="btn btn-sm btn-primary" id="btn-shuffle-read">读这一篇 →</span>
              </div>
            </div>
            <div class="section-head"><h2>研究方向</h2><span class="btn btn-sm">管理分类</span></div>
            <div class="dir-grid">
              <div class="dir-card">
                <div class="dir-card-title"><span class="dir-card-dot" style="background:#456b55"></span>LLM4Rec<span class="dir-count">248</span></div>
                <div class="dir-item"><span>生成式推荐</span><span>86</span></div>
                <div class="dir-item"><span>训练目标与偏好对齐</span><span>64</span></div>
                <div class="dir-item"><span>语义 ID 与编码</span><span>52</span></div>
              </div>
              <div class="dir-card">
                <div class="dir-card-title"><span class="dir-card-dot" style="background:#0072B2"></span>推理与对齐<span class="dir-count">184</span></div>
                <div class="dir-item"><span>强化学习与 GRPO</span><span>72</span></div>
                <div class="dir-item"><span>长思维链蒸馏</span><span>58</span></div>
                <div class="dir-item"><span>奖励建模</span><span>54</span></div>
              </div>
              <div class="dir-card">
                <div class="dir-card-title"><span class="dir-card-dot" style="background:#8c6239"></span>AgenticRec<span class="dir-count">221</span></div>
                <div class="dir-item"><span>工具调用与检索</span><span>91</span></div>
                <div class="dir-item"><span>多智能体协同</span><span>68</span></div>
                <div class="dir-item"><span>评测与 Benchmark</span><span>62</span></div>
              </div>
            </div>
            <div class="heatmap-strip">
              <div>
                <div class="heatmap-title">研究足迹</div>
                <div class="heatmap-sub">近一年 412 次记录 · 连续 18 天</div>
              </div>
              <div class="heatmap-grid" id="heatmap-grid"></div>
            </div>
          </div>
        </div>

        <!-- SCENE 2: PAPER CARD -->
        <div class="scene" id="scene-2">
          <div class="backdrop-blur" id="card-backdrop"></div>
          <div class="modal-scrim">
            <div class="paper-modal" id="paper-modal">
              <div class="pm-top">
                <div>
                  <div class="pm-crumb">LLM4Rec / 生成式推荐</div>
                  <div class="pm-pool">刷一刷 · 优先未读 · 42 篇候选</div>
                </div>
                <span class="btn btn-sm">⋯ 更多操作</span>
              </div>
              <div class="pm-body">
                <div class="pm-title">Learning Semantic Tokens for Generative Recommendation</div>
                <div class="pm-identity">
                  <span class="pm-venue">SIGIR 2026</span>
                  <span>L. Zhang、Y. Chen、M. Wang 等 5 人</span>
                  <span>· arXiv:2601.08421</span>
                </div>
                <div class="pm-controls">
                  <div class="status-pills">
                    <span class="status-pill" id="st-unread">未读</span>
                    <span class="status-pill">在读</span>
                    <span class="status-pill">已读</span>
                    <span class="status-pill" id="st-deep">精读</span>
                  </div>
                  <div class="stars" id="pm-stars">
                    <span class="stars-label">重要度</span>
                    <span class="on">★</span><span class="on">★</span><span class="on">★</span><span class="on">★</span><span id="star-5">★</span>
                  </div>
                </div>
                <div class="pm-section">
                  <div class="pm-sec-head"><span>整体综述</span><span class="pm-sec-sub">可就地编辑 · 实时写回 Markdown</span></div>
                  <div class="pm-overview">
                    提出融合内容语义与协同信号的残差语义标记化框架，把海量物品映射为固定长度的离散 Semantic ID，并在长交互序列上使用约束束搜索直接生成目标物品。在 Amazon Beauty 与 Sports 基准上较传统双塔召回提升显著，同时降低了长尾物品的冷启动退化。
                  </div>
                </div>
                <div class="pm-collapsibles">
                  <div class="pm-collapse"><span>› 论文细节</span><span>3 个章节</span></div>
                  <div class="pm-collapse"><span>🔖 原文定位</span><span>2 处 PDF 定位</span></div>
                </div>
                <div class="pm-notes">
                  <div class="pm-notes-head">
                    <span>✦ 阅读随记（个人思考 · 与 AI 整理分区隔离，永不覆盖）</span>
                    <span class="saved-badge" id="notes-saved">✓ 已实时写回 Markdown</span>
                  </div>
                  <div class="pm-notes-text"><span id="notes-typed"></span><span class="caret" id="notes-caret"></span></div>
                </div>
              </div>
              <div class="pm-footer">
                <div class="pm-foot-left">
                  <span class="btn btn-soft" id="btn-card-ai">✦ 问 AI</span>
                  <span class="btn">PDF 原文</span>
                  <span class="btn">打开完整笔记</span>
                </div>
                <span class="btn btn-primary">再刷一篇 →</span>
              </div>
            </div>
          </div>
        </div>

        <!-- SCENE 3: AI CHAT WITH / SKILLS & @ MENTIONS -->
        <div class="scene" id="scene-3">
          <div class="split">
            <div class="doc-pane">
              <div class="doc-pane-head">
                <span>papers / 生成式推荐 / 【2026】semantic-tokens.md</span>
                <span class="pdf-badge">已关联 PDF · 12 页</span>
              </div>
              <div class="doc-title">Learning Semantic Tokens for Generative Recommendation</div>
              <div class="doc-h2">论文细节 · 核心目标与实验</div>
              <p class="doc-p">
                采用残差矢量量化（RQ-VAE）结合协同对比损失联合优化物品码本，避免纯文本 Semantic ID 忽略用户行为共现结构。推理阶段通过前缀 Trie 约束解码，保证生成结果严格落在合法候选集内。
              </p>
              <div class="pdf-preview">
                <div class="pdf-preview-head">
                  <b>PDF 第 4 页 · Eq. (4) & Table 2</b>
                  <span>已授权本轮摘录与图像核对</span>
                </div>
                <div class="pdf-formula">L = L<sub>recon</sub> + α · L<sub>commit</sub> + β · L<sub>collab</sub>(z<sub>i</sub>, z<sub>j</sub><sup>+</sup>)</div>
                <table class="mini-table">
                  <thead><tr><th>模型</th><th>数据集</th><th class="num">Recall@10</th><th class="num">NDCG@10</th></tr></thead>
                  <tbody>
                    <tr><td>SASRec</td><td>Beauty</td><td class="num">0.089</td><td class="num">0.048</td></tr>
                    <tr><td>TIGER (2023)</td><td>Beauty</td><td class="num">0.104</td><td class="num">0.056</td></tr>
                    <tr class="hl"><td>Semantic Tokens</td><td>Beauty</td><td class="num">0.121</td><td class="num">0.068</td></tr>
                  </tbody>
                </table>
              </div>
              <p class="doc-p" style="font-size:12.8px; color:var(--muted);">
                提示：在右侧点击回复中的 <b>[1]</b>、<b>[2]</b> 引用编号或「跳至第 4 页」，即可在分屏 PDF 中直接定位原页。
              </p>
            </div>
            <div class="chat-pane">
              <div class="chat-top">
                <b>AI 对话</b>
                <div class="chat-tools">
                  <span class="icon-chip on" title="自动跟随">📌</span>
                  <span class="icon-chip">＋</span>
                  <span class="icon-chip">◷</span>
                </div>
              </div>
              <div class="scope-card">
                <div class="scope-title">Semantic Tokens for Generative Rec</div>
                <div class="scope-meta">当前论文 · SIGIR 2026 · 自动跟随</div>
                <div class="scope-btns">
                  <span>原文</span><span>笔记</span><span>对照</span><span class="pdf-img">看本页图/公式</span>
                </div>
              </div>
              <div class="chat-log" id="chat-log">
                <div class="bubble-user" id="user-msg" style="opacity:0">对比这篇论文和 TIGER 的评测口径、协同信号利用与局限。</div>
                <div class="bubble-ai" id="ai-msg" style="opacity:0">
                  <p id="ai-stream-text"></p>
                  <table class="mini-table" id="ai-table" style="margin:6px 0 8px; opacity:0">
                    <thead><tr><th>维度</th><th>TIGER</th><th>本文</th></tr></thead>
                    <tbody>
                      <tr><td>编码信号</td><td>仅文本</td><td>文本 + 协同对比 <span class="cite">[1]</span></td></tr>
                      <tr><td>Beauty R@10</td><td class="num">0.104</td><td class="num">0.121 <span class="cite">[2]</span></td></tr>
                      <tr><td>冷启动</td><td>稳定</td><td>依赖交互覆盖</td></tr>
                    </tbody>
                  </table>
                  <p id="ai-note" style="font-size:12px; color:var(--muted); opacity:0">
                    <b>口径提示：</b>两篇均在 Beauty 留一法下报告全库 R@10，但本文负采样温度更低，建议核对消融表再判断纯协同增益。
                  </p>
                  <div class="ref-bar" id="ai-ref-bar" style="opacity:0">
                    <span>参考资料 · 2 篇论文 · 2 处摘录</span>
                    <span class="jump-pill">跳至第 4 页</span>
                  </div>
                </div>
              </div>
              <div class="chip-bar" id="chip-bar">
                <span class="chip-skill" id="chip-skill" style="display:none">✦ 对比论文 ×</span>
                <span class="chip-ref" id="chip-ref" style="display:none">TIGER (2023) ×</span>
              </div>
              <div class="composer-wrap">
                <div class="popover" id="slash-pop" style="display:none">
                  <div class="pop-title">论文阅读技能（输入 / 选择）</div>
                  <div class="pop-item"><b>快速了解</b><span class="pop-key">/速览</span><small>了解核心问题、方法与贡献</small></div>
                  <div class="pop-item"><b>深度精读</b><span class="pop-key">/精读</span><small>拆解公式、模型与实验</small></div>
                  <div class="pop-item"><b>论文评审</b><span class="pop-key">/审稿</span><small>核对证据、局限与验证实验</small></div>
                  <div class="pop-item is-active" id="slash-compare"><b>对比论文</b><span class="pop-key">/对比</span><small>比较方法、实验设置与局限</small></div>
                  <div class="pop-item"><b>完善笔记</b><span class="pop-key">/完善</span><small>根据资料生成可审阅的笔记修改</small></div>
                </div>
                <div class="popover" id="at-pop" style="display:none">
                  <div class="pop-title">引用库内论文 / 方向（输入 @ 搜索）</div>
                  <div class="pop-item is-active" id="at-tiger"><b>TIGER: Recommender Systems…</b><span class="pop-key">NeurIPS 2023</span><small>LLM4Rec / 生成式推荐</small></div>
                  <div class="pop-item"><b>LC-Rec: Aligning LLM for Rec</b><span class="pop-key">ICDE 2024</span><small>LLM4Rec / 生成式推荐</small></div>
                </div>
                <div class="composer">
                  <div class="composer-input" id="composer-input"><span class="placeholder">提问，输入 / 选技能，@ 引用论文…</span></div>
                  <div class="composer-foot">
                    <div class="composer-opts">
                      <span>✦</span>
                      <span class="model-pill">Codex / OpenAI API ▾</span>
                    </div>
                    <span class="send-btn" id="btn-send">↑</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- SCENE 4: AI EDIT DIFF REVIEW -->
        <div class="scene" id="scene-4">
          <div class="edit-view">
            <div class="edit-header">
              <div>
                <h2>审阅笔记修改建议</h2>
                <div class="edit-sub">
                  <span>Learning Semantic Tokens for Generative Recommendation</span>
                  <span class="safety-badge">写入前自动备份 · 支持撤销</span>
                </div>
              </div>
              <div style="display:flex; gap:10px;">
                <span class="btn">放弃修改</span>
                <span class="btn btn-primary" id="btn-apply-edit">应用修改</span>
              </div>
            </div>
            <div class="diff-card">
              <div class="diff-sec-head">
                <span>论文细节 · 实验与消融</span>
                <span class="op-tag">追加内容</span>
              </div>
              <div class="diff-pair">
                <div class="diff-col">
                  <h4>原内容</h4>
                  <p style="color:var(--muted)">现有章节已记录 RQ-VAE 编码与 Prefix-Trie 解码流程，尚未补充与 TIGER 的评测口径对比及协同损失消融结果。</p>
                </div>
                <div class="diff-col">
                  <h4>修改建议（待你确认）</h4>
                  <ul>
                    <li><b>与 TIGER 对比：</b>在 Amazon Beauty 留一法协议下，Recall@10 由 0.104 提升至 0.121（+16.3%），NDCG@10 由 0.056 提升至 0.068 <span class="cite">[1]</span>。</li>
                    <li><b>协同损失消融：</b>去除协同对比项后，Recall@10 下降 0.009，表明行为共现信号在热门物品上贡献显著 <span class="cite">[2]</span>。</li>
                    <li><b>适用边界：</b>纯冷启动新品缺乏协同交互，需核对与内容侧对齐策略的组合效果。</li>
                  </ul>
                </div>
              </div>
              <div class="diff-sources">
                <b>依据来源：</b>
                <span>[1] PDF 第 4 页 · Table 2（主实验对比）</span>
                <span>·</span>
                <span>[2] PDF 第 6 页 · Table 4（协同对比损失消融）</span>
              </div>
            </div>
            <div class="protected-row">
              <span>🛡 <b>个人分区已保护：</b>「阅读随记」、阅读状态（精读）、重要度（5★）与论文关系均未改动。</span>
              <span>Markdown 原文安全校验通过</span>
            </div>
            <div class="applied-banner" id="applied-banner" style="opacity:0">
              <span>✓ 已安全写入笔记（已保留本地备份，可随时一键撤销）</span>
              <span style="font-weight:500; font-size:12.5px">papers/生成式推荐/【2026】semantic-tokens.md</span>
            </div>
          </div>
        </div>

        <!-- SCENE 5: RELATION GRAPH -->
        <div class="scene" id="scene-5">
          <div class="graph-wrap">
            <div class="graph-top">
              <div class="graph-crumbs"><span>研究总览</span><span>›</span><span>LLM4Rec</span><span>›</span><b>生成式推荐</b></div>
              <div class="seg-ctrl">
                <span>知识结构</span>
                <span class="is-on">论文关系</span>
                <span>研究演进</span>
              </div>
              <div style="display:flex; gap:8px;">
                <span class="btn btn-sm">适配视图</span>
                <span class="btn btn-sm">编辑关系</span>
              </div>
            </div>
            <div class="graph-stage">
              <svg class="graph-svg" viewBox="0 0 1438 774" id="graph-svg">
                <defs>
                  <marker id="arr-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1 L9,5 L0,9 z" fill="#0072B2"/></marker>
                  <marker id="arr-green" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1 L9,5 L0,9 z" fill="#009E73"/></marker>
                  <marker id="arr-orange" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1 L9,5 L0,9 z" fill="#D55E00"/></marker>
                  <marker id="arr-purple" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,1 L9,5 L0,9 z" fill="#CC79A7"/></marker>
                </defs>
                <g id="graph-edges"></g>
                <g id="graph-nodes"></g>
              </svg>
              <div class="graph-legend">
                <div class="lg-row"><span class="lg-line" style="background:#0072B2"></span>extends（继承）</div>
                <div class="lg-row"><span class="lg-line" style="background:#009E73"></span>uses（复用）</div>
                <div class="lg-row"><span class="lg-line" style="background:#D55E00"></span>competes（竞争）</div>
                <div class="lg-row"><span class="lg-line" style="background:#CC79A7"></span>contradicts（分歧）</div>
                <div class="lg-row"><span class="lg-line" style="border-top:2px dashed #9aa0a6; background:none; height:0"></span>plain link</div>
              </div>
              <span class="btn btn-soft graph-ask-btn">✦ 问 AI</span>
              <div class="graph-card" id="graph-card">
                <div class="gc-title" id="gc-title">Semantic Tokens (2026)</div>
                <div class="gc-meta" id="gc-meta">SIGIR 2026 · 精读 · 5★</div>
                <div class="gc-sum" id="gc-sum">融合内容语义与协同对比损失学习离散 Semantic ID，在长交互序列下实现生成式检索。</div>
                <div class="gc-acts">
                  <span class="btn btn-sm">聚焦</span>
                  <span class="btn btn-sm btn-primary">打开卡片</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- SCENE 6: CLOSING -->
        <div class="scene" id="scene-6">
          <div class="closing">
            <div class="closing-logo">__LOGO_SVG__</div>
            <h1>Pinakes</h1>
            <div class="closing-tagline">在 Obsidian 里整理研究方向，一次读一篇论文。</div>
            <div class="closing-cards">
              <div class="c-card">
                <span class="c-card-icon">▤</span>
                <b>本地 Markdown 存储</b>
                <span>笔记、关系与阅读状态都保存在纯文本中，停用插件仍可自由访问。</span>
              </div>
              <div class="c-card">
                <span class="c-card-icon">✦</span>
                <b>AI 可选接入</b>
                <span>支持本机 Codex CLI 与 OpenAI 兼容 API，按需启用 / 技能与 @ 引用。</span>
              </div>
              <div class="c-card">
                <span class="c-card-icon">⇪</span>
                <b>备份与脱敏分享</b>
                <span>导出 .pinakes.zip 迁移全库，或仅分享题录与综述、排除私人随记。</span>
              </div>
            </div>
            <div class="closing-foot">Obsidian Desktop 1.7.0+ · macOS / Windows / Linux · github.com/iWuji/Pinakes</div>
          </div>
        </div>

      </div>
    </div>
  </div>
</div>

<!-- Animated Cursor & Floating Caption -->
<div class="ripple" id="ripple"></div>
<div class="cursor" id="cursor">
  <svg width="26" height="26" viewBox="0 0 24 24">
    <path d="M4 2 L4 19 L8.6 15.2 L12.2 21.8 L14.8 20.5 L11.2 13.8 L16.8 13.5 Z" fill="#1d1b18" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/>
  </svg>
</div>
<div class="caption" id="caption">
  <span class="cap-tag" id="cap-tag">首页 · 刷一刷</span>
  <span class="cap-text" id="cap-text">按研究方向浏览，一次只推荐一篇未读论文</span>
</div>

<script>
// Build deterministic activity heatmap
(function() {
  const grid = document.getElementById("heatmap-grid");
  for (let i = 0; i < 210; i++) {
    const cell = document.createElement("div");
    const v = ((i * 17 + (i % 7) * 5) % 13);
    const lvl = v > 10 ? 4 : v > 7 ? 3 : v > 4 ? 2 : v > 2 ? 1 : 0;
    cell.className = "hm-cell" + (lvl ? " hm-" + lvl : "");
    grid.appendChild(cell);
  }
  // Mirror Home into Scene 2 blurred backdrop
  const clone = document.getElementById("scene-1").innerHTML;
  document.getElementById("card-backdrop").innerHTML = clone;
})();

// Build relation graph SVG
const GRAPH_NODES = [
  { id: "sem", label: "Semantic Tokens", year: "SIGIR 2026", x: 670, y: 365, r: 28, color: "#456b55", meta: "SIGIR 2026 · 精读 · 5★", sum: "融合内容语义与协同对比损失学习离散 Semantic ID，在长交互序列下实现生成式检索。" },
  { id: "tiger", label: "TIGER", year: "NeurIPS 2023", x: 460, y: 265, r: 26, color: "#0072B2", meta: "NeurIPS 2023 · 精读 · 5★", sum: "首次将 RQ-VAE 语义 ID 引入生成式推荐，用序列到序列模型直接生成目标物品。" },
  { id: "lcrec", label: "LC-Rec", year: "ICDE 2024", x: 880, y: 245, r: 22, color: "#009E73", meta: "ICDE 2024 · 已读 · 4★", sum: "通过多任务语言对齐微调大语言模型，增强离散索引与自然语言的语义耦合。" },
  { id: "rqvae", label: "RQ-VAE", year: "CVPR 2022", x: 280, y: 390, r: 20, color: "#8c6239", meta: "CVPR 2022 · 已读 · 4★", sum: "残差矢量量化编码器，为层级 Semantic ID 提供紧凑离散表示。" },
  { id: "sasrec", label: "SASRec", year: "ICDM 2018", x: 430, y: 505, r: 21, color: "#705A92", meta: "ICDM 2018 · 已读 · 4★", sum: "经典自注意力序列推荐基线，常用于与生成式检索方法对比。" },
  { id: "cobra", label: "COBRA", year: "arXiv 2025", x: 890, y: 475, r: 20, color: "#D55E00", meta: "arXiv 2025 · 在读 · 4★", sum: "联合稀疏语义 ID 与稠密向量表征，平衡检索多样性与表达精度。" },
  { id: "onel", label: "OneRec", year: "arXiv 2025", x: 685, y: 175, r: 21, color: "#CC79A7", meta: "arXiv 2025 · 在读 · 5★", sum: "端到端统一召回与排序的生成式推荐架构，探索会话级奖励对齐。" },
  { id: "hstu", label: "HSTU", year: "ICML 2024", x: 1090, y: 350, r: 19, color: "#456b55", meta: "ICML 2024 · 已读 · 4★", sum: "面向十亿级用户行为序列的高效分层顺序转导器架构。" },
];
const GRAPH_EDGES = [
  { s: "sem", t: "tiger", color: "#0072B2", marker: "arr-blue", dash: "" },
  { s: "lcrec", t: "tiger", color: "#0072B2", marker: "arr-blue", dash: "" },
  { s: "tiger", t: "rqvae", color: "#009E73", marker: "arr-green", dash: "" },
  { s: "sem", t: "rqvae", color: "#009E73", marker: "arr-green", dash: "" },
  { s: "sem", t: "sasrec", color: "#D55E00", marker: "arr-orange", dash: "" },
  { s: "tiger", t: "sasrec", color: "#D55E00", marker: "arr-orange", dash: "" },
  { s: "sem", t: "cobra", color: "#CC79A7", marker: "arr-purple", dash: "" },
  { s: "onel", t: "sem", color: "#0072B2", marker: "arr-blue", dash: "" },
  { s: "onel", t: "lcrec", color: "#9aa0a6", marker: "", dash: "5,4" },
  { s: "cobra", t: "hstu", color: "#009E73", marker: "arr-green", dash: "" },
  { s: "lcrec", t: "hstu", color: "#9aa0a6", marker: "", dash: "5,4" },
];
const nodeById = Object.fromEntries(GRAPH_NODES.map(n => [n.id, n]));
const edgesG = document.getElementById("graph-edges");
const nodesG = document.getElementById("graph-nodes");
const SVG_NS = "http://www.w3.org/2000/svg";

const edgeEls = GRAPH_EDGES.map(e => {
  const a = nodeById[e.s], b = nodeById[e.t];
  const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
  const ux = dx / d, uy = dy / d;
  const line = document.createElementNS(SVG_NS, "line");
  line.setAttribute("x1", a.x + ux * (a.r + 3));
  line.setAttribute("y1", a.y + uy * (a.r + 3));
  line.setAttribute("x2", b.x - ux * (b.r + 6));
  line.setAttribute("y2", b.y - uy * (b.r + 6));
  line.setAttribute("stroke", e.color);
  line.setAttribute("stroke-width", "2.4");
  if (e.dash) line.setAttribute("stroke-dasharray", e.dash);
  if (e.marker) line.setAttribute("marker-end", `url(#${e.marker})`);
  edgesG.appendChild(line);
  return { el: line, e };
});

const nodeEls = GRAPH_NODES.map(n => {
  const g = document.createElementNS(SVG_NS, "g");
  g.setAttribute("transform", `translate(${n.x}, ${n.y})`);
  const halo = document.createElementNS(SVG_NS, "circle");
  halo.setAttribute("r", n.r + 8);
  halo.setAttribute("fill", "none");
  halo.setAttribute("stroke", n.color);
  halo.setAttribute("stroke-width", "4");
  halo.setAttribute("opacity", "0");
  const c = document.createElementNS(SVG_NS, "circle");
  c.setAttribute("r", n.r);
  c.setAttribute("fill", n.color);
  c.setAttribute("stroke", "#fdfbf8");
  c.setAttribute("stroke-width", "3");
  const lbl = document.createElementNS(SVG_NS, "text");
  lbl.setAttribute("y", n.r + 22);
  lbl.setAttribute("text-anchor", "middle");
  lbl.setAttribute("font-size", "14");
  lbl.setAttribute("font-weight", "650");
  lbl.setAttribute("fill", "#26221c");
  lbl.textContent = n.label;
  g.appendChild(halo); g.appendChild(c); g.appendChild(lbl);
  nodesG.appendChild(g);
  return { g, halo, c, lbl, n };
});

// Math helpers
const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
const prog = (t, a, b) => clamp((t - a) / (b - a));
const easeOut = x => 1 - Math.pow(1 - x, 3);
const easeInOut = x => x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
const lerp = (a, b, p) => a + (b - a) * p;

function centerOf(id) {
  const el = document.getElementById(id);
  if (!el) return { x: 800, y: 500 };
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function svgNodeScreen(id) {
  const n = nodeById[id];
  const r = document.getElementById("graph-svg").getBoundingClientRect();
  return { x: r.left + (n.x / 1438) * r.width, y: r.top + (n.y / 774) * r.height };
}

const scenes = [1, 2, 3, 4, 5, 6].map(i => document.getElementById("scene-" + i));
const CAPTIONS = [
  { a: 0.0, b: 7.0, tag: "首页 · 刷一刷", text: "按研究方向整理，一次只推荐一篇未读论文，换篇不标已读" },
  { a: 7.0, b: 13.5, tag: "论文卡片", text: "综述与个人随记分区隔离，状态、评分与随记实时写回 Markdown" },
  { a: 13.5, b: 21.5, tag: "AI 对话", text: "输入 / 选阅读技能，输入 @ 引用其他论文，点击引用编号直跳 PDF 原页" },
  { a: 21.5, b: 27.5, tag: "安全写入", text: "先预览前后差异与证据依据，确认后才写入并自动保留本地备份" },
  { a: 27.5, b: 32.5, tag: "关系图谱", text: "知识结构、论文关系与研究演进三种视角，清晰追踪学术脉络" },
  { a: 32.5, b: 36.1, tag: "本地优先", text: "纯 Markdown 长期保存，AI 可选接入 Codex CLI 与 OpenAI 兼容 API" },
];

const NOTE_FULL = "残差量化码本在长尾冷启动物品上容易冲突，可对比层次前缀约束的消融。";
const AI_STREAM_FULL = "已按「对比论文」框架核对两篇论文与第 4 页 Table 2：本文在编码中显式引入协同对比项，较纯文本方案有稳定增益。";

window.__renderAt = function(t) {
  // Determine scene opacities with smooth 0.35s crossfade
  const bounds = [[0, 7.0], [7.0, 13.5], [13.5, 21.5], [21.5, 27.5], [27.5, 32.5], [32.5, 36.5]];
  bounds.forEach(([a, b], idx) => {
    const fadeIn = idx === 0 ? 1 : easeOut(prog(t, a - 0.15, a + 0.30));
    const fadeOut = idx === 5 ? 1 : 1 - easeOut(prog(t, b - 0.20, b + 0.18));
    scenes[idx].style.opacity = String(clamp(fadeIn * fadeOut));
  });

  // Caption update
  const cap = CAPTIONS.find(c => t >= c.a && t < c.b) || CAPTIONS[5];
  document.getElementById("cap-tag").textContent = cap.tag;
  document.getElementById("cap-text").textContent = cap.text;

  // Tab & ribbon active state
  const tabLabel = document.getElementById("tab-label");
  const ribHome = document.getElementById("rib-home");
  const ribChat = document.getElementById("rib-chat");
  ribHome.classList.toggle("is-active", t < 13.5 || t >= 32.5);
  ribChat.classList.toggle("is-active", t >= 13.5 && t < 27.5);
  if (t < 13.5) tabLabel.textContent = "Pinakes 首页";
  else if (t < 21.5) tabLabel.textContent = "Semantic Tokens · AI 对话";
  else if (t < 27.5) tabLabel.textContent = "审阅修改 · semantic-tokens.md";
  else if (t < 32.5) tabLabel.textContent = "关系图谱 · 生成式推荐";
  else tabLabel.textContent = "Pinakes";

  // --- Scene 1 state ---
  const slideP = easeOut(prog(t, 2.75, 3.35));
  const slideA = document.getElementById("slide-a");
  const slideB = document.getElementById("slide-b");
  slideA.style.transform = `translateX(${-slideP * 90}px)`;
  slideA.style.opacity = String(1 - slideP);
  slideB.style.transform = `translateX(${(1 - slideP) * 90}px)`;
  slideB.style.opacity = String(slideP);

  // --- Scene 2 state ---
  const modalP = easeOut(prog(t, 7.0, 7.45));
  document.getElementById("paper-modal").style.transform = `scale(${lerp(0.95, 1, modalP)}) translateY(${lerp(18, 0, modalP)}px)`;
  const isDeep = t >= 8.4;
  document.getElementById("st-unread").classList.toggle("is-on", !isDeep);
  document.getElementById("st-deep").classList.toggle("is-on", isDeep);
  document.getElementById("star-5").classList.toggle("on", t >= 9.3);
  const typeP = prog(t, 9.7, 11.75);
  const charCount = Math.floor(typeP * NOTE_FULL.length);
  document.getElementById("notes-typed").textContent = NOTE_FULL.slice(0, charCount);
  document.getElementById("notes-caret").style.opacity = (t >= 9.6 && t < 12.15 && Math.floor(t * 2.5) % 2 === 0) ? "1" : "0";
  document.getElementById("notes-saved").style.opacity = String(easeOut(prog(t, 11.8, 12.1)));

  // --- Scene 3 state ---
  const slashOpen = t >= 14.35 && t < 15.65;
  const atOpen = t >= 16.25 && t < 17.55;
  document.getElementById("slash-pop").style.display = slashOpen ? "flex" : "none";
  document.getElementById("at-pop").style.display = atOpen ? "flex" : "none";
  document.getElementById("chip-skill").style.display = t >= 15.65 && t < 18.2 ? "inline-flex" : "none";
  document.getElementById("chip-ref").style.display = t >= 17.55 && t < 18.2 ? "inline-flex" : "none";

  const compEl = document.getElementById("composer-input");
  if (t < 14.35) compEl.innerHTML = '<span class="placeholder">提问，输入 / 选技能，@ 引用论文…</span>';
  else if (t < 15.65) compEl.textContent = "/对比";
  else if (t < 16.25) compEl.textContent = "对比这篇论文和 ";
  else if (t < 17.55) compEl.textContent = "对比这篇论文和 @TIGER";
  else if (t < 18.2) compEl.textContent = "对比这篇论文和 TIGER 的评测口径、协同信号利用与局限。";
  else compEl.innerHTML = '<span class="placeholder">继续追问当前论文…</span>';

  document.getElementById("user-msg").style.opacity = String(easeOut(prog(t, 18.2, 18.5)));
  document.getElementById("ai-msg").style.opacity = String(easeOut(prog(t, 18.45, 18.75)));
  const sChars = Math.floor(prog(t, 18.55, 19.65) * AI_STREAM_FULL.length);
  document.getElementById("ai-stream-text").textContent = AI_STREAM_FULL.slice(0, sChars);
  document.getElementById("ai-table").style.opacity = String(easeOut(prog(t, 19.55, 20.05)));
  document.getElementById("ai-note").style.opacity = String(easeOut(prog(t, 20.05, 20.45)));
  document.getElementById("ai-ref-bar").style.opacity = String(easeOut(prog(t, 20.4, 20.75)));

  // --- Scene 4 state ---
  const applied = t >= 25.1;
  document.getElementById("applied-banner").style.opacity = String(easeOut(prog(t, 25.1, 25.5)));
  const applyBtn = document.getElementById("btn-apply-edit");
  applyBtn.textContent = applied ? "✓ 已应用" : "应用修改";
  applyBtn.style.background = applied ? "#2e9e5b" : "";
  applyBtn.style.borderColor = applied ? "#2e9e5b" : "";

  // --- Scene 5 state ---
  const focusId = t >= 29.8 ? "tiger" : "sem";
  const nb = new Set([focusId]);
  if (t >= 29.0) {
    GRAPH_EDGES.forEach(e => {
      if (e.s === focusId) nb.add(e.t);
      if (e.t === focusId) nb.add(e.s);
    });
  }
  edgeEls.forEach(({ el, e }) => {
    const hot = t < 29.0 || e.s === focusId || e.t === focusId;
    el.setAttribute("opacity", hot ? "0.92" : "0.14");
    el.setAttribute("stroke-width", hot && t >= 29.0 ? "3" : "2.2");
  });
  nodeEls.forEach(({ halo, c, lbl, n }) => {
    const isFocus = n.id === focusId;
    const isLit = t < 29.0 || nb.has(n.id);
    halo.setAttribute("opacity", isFocus ? "0.42" : "0");
    c.setAttribute("opacity", isLit ? "1" : "0.22");
    lbl.setAttribute("opacity", isLit ? "1" : "0.25");
  });
  const fn = nodeById[focusId];
  document.getElementById("gc-title").textContent = fn.label + (focusId === "tiger" ? " (2023)" : " (2026)");
  document.getElementById("gc-meta").textContent = fn.meta;
  document.getElementById("gc-sum").textContent = fn.sum;

  // --- Cursor animation & click ripples ---
  const cursorEl = document.getElementById("cursor");
  const rippleEl = document.getElementById("ripple");
  const targets = [
    { t: 0.0,  p: { x: 820, y: 520 } },
    { t: 2.65, p: centerOf("btn-shuffle-next"), click: true },
    { t: 6.25, p: centerOf("btn-shuffle-read"), click: true },
    { t: 8.35, p: centerOf("st-deep"), click: true },
    { t: 9.25, p: centerOf("star-5"), click: true },
    { t: 9.65, p: { x: 560, y: 690 } },
    { t: 12.9, p: centerOf("btn-card-ai"), click: true },
    { t: 15.55, p: centerOf("slash-compare"), click: true },
    { t: 17.45, p: centerOf("at-tiger"), click: true },
    { t: 18.15, p: centerOf("btn-send"), click: true },
    { t: 25.05, p: centerOf("btn-apply-edit"), click: true },
    { t: 29.75, p: svgNodeScreen("tiger"), click: true },
    { t: 31.8, p: { x: 1080, y: 580 } },
  ];

  // Find segment
  let cx = 820, cy = 520;
  if (t >= 32.5) {
    cursorEl.style.opacity = String(1 - easeOut(prog(t, 32.3, 32.7)));
  } else {
    cursorEl.style.opacity = "1";
    for (let i = 0; i < targets.length - 1; i++) {
      const a = targets[i], b = targets[i + 1];
      if (t >= a.t && t <= b.t) {
        const moveStart = Math.max(a.t, b.t - 0.75);
        const mp = easeInOut(prog(t, moveStart, b.t));
        cx = lerp(a.p.x, b.p.x, mp);
        cy = lerp(a.p.y, b.p.y, mp);
        break;
      }
    }
    if (t >= targets[targets.length - 1].t) {
      cx = targets[targets.length - 1].p.x;
      cy = targets[targets.length - 1].p.y;
    }
  }
  cursorEl.style.transform = `translate(${cx - 4}px, ${cy - 2}px)`;

  // Click ripple
  let ripActive = null;
  for (const item of targets) {
    if (item.click && t >= item.t && t <= item.t + 0.42) {
      ripActive = { x: item.p.x, y: item.p.y, p: prog(t, item.t, item.t + 0.42) };
      break;
    }
  }
  if (ripActive) {
    rippleEl.style.opacity = String((1 - ripActive.p) * 0.9);
    rippleEl.style.transform = `translate(${ripActive.x}px, ${ripActive.y}px) translate(-50%, -50%) scale(${lerp(0.35, 1.35, easeOut(ripActive.p))})`;
  } else {
    rippleEl.style.opacity = "0";
  }
};
</script>
</body>
</html>
"""


def build_html() -> str:
    return (
        HTML_TEMPLATE
        .replace("__LOGO_SVG__", LOGO_SVG)
        .replace("__RIBBON_ICON__", RIBBON_ICON)
    )


def render(channel: str) -> None:
    if not shutil.which("ffmpeg"):
        raise RuntimeError("ffmpeg not found in PATH")
    KEYFRAME_DIR.mkdir(parents=True, exist_ok=True)
    DOCS.mkdir(parents=True, exist_ok=True)

    html = build_html()
    with tempfile.NamedTemporaryFile("w", suffix=".html", delete=False, encoding="utf-8") as tmp:
        tmp.write(html)
        html_path = Path(tmp.name)

    keyframe_times = {
        "scene-1": 5.2,
        "scene-2": HERO_TIME,
        "scene-3": 20.9,
        "scene-4": 25.8,
        "scene-5": 30.8,
        "scene-6": 34.4,
    }
    keyframe_frames = {int(round(t * FPS)): name for name, t in keyframe_times.items()}
    hero_frame = int(round(HERO_TIME * FPS))

    ffmpeg_cmd = [
        "ffmpeg", "-y",
        "-f", "image2pipe",
        "-vcodec", "mjpeg",
        "-framerate", str(FPS),
        "-i", "-",
        "-c:v", "libx264",
        "-pix_fmt", "yuv420p",
        "-crf", "20",
        "-preset", "medium",
        "-movflags", "+faststart",
        str(OUT_MP4),
    ]
    ff = subprocess.Popen(ffmpeg_cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    try:
        with sync_playwright() as p:
            launch_kwargs = {"channel": channel} if channel else {}
            browser = p.chromium.launch(**launch_kwargs)
            page = browser.new_page(viewport={"width": 1600, "height": 1000}, device_scale_factor=1)
            page.goto(html_path.as_uri(), wait_until="load")
            page.evaluate("document.fonts?.ready")

            for frame_idx in range(TOTAL_FRAMES):
                t = frame_idx / FPS
                page.evaluate("t => window.__renderAt(t)", t)
                jpg = page.screenshot(type="jpeg", quality=94)
                assert ff.stdin is not None
                ff.stdin.write(jpg)

                if frame_idx == hero_frame:
                    page.screenshot(path=str(OUT_HERO), type="jpeg", quality=92)
                if frame_idx in keyframe_frames:
                    name = keyframe_frames[frame_idx]
                    page.screenshot(path=str(KEYFRAME_DIR / f"{name}.png"), type="png")

                if frame_idx % 180 == 0 or frame_idx == TOTAL_FRAMES - 1:
                    print(f"Rendered frame {frame_idx + 1}/{TOTAL_FRAMES} (t={t:.1f}s)", flush=True)

            browser.close()
    finally:
        if ff.stdin:
            ff.stdin.close()
        stderr = ff.stderr.read().decode("utf-8", "replace") if ff.stderr else ""
        ret = ff.wait()
        html_path.unlink(missing_ok=True)
        if ret != 0:
            raise RuntimeError(f"ffmpeg MP4 encoding failed ({ret}):\n{stderr}")

    # 2-pass palette GIF for crisp GitHub Markdown rendering
    gif_cmd = [
        "ffmpeg", "-y",
        "-i", str(OUT_MP4),
        "-vf", "fps=12,scale=960:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=192:stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=3",
        "-loop", "0",
        str(OUT_GIF),
    ]
    subprocess.run(gif_cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    print(f"Done!\n  MP4:  {OUT_MP4}\n  GIF:  {OUT_GIF}\n  Hero: {OUT_HERO}\n  Keys: {KEYFRAME_DIR}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--channel", default="chrome", help="Playwright browser channel (default: chrome)")
    args = parser.parse_args()
    render(args.channel)
    return 0


if __name__ == "__main__":
    sys.exit(main())
