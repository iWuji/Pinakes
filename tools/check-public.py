"""Check the tracked publication boundary without opening a personal vault."""
from pathlib import Path
import subprocess
import sys

root = Path(__file__).resolve().parents[1]
files = subprocess.check_output(["git", "ls-files", "-z"], cwd=root).decode().split("\0")[:-1]
skeleton = {
    "papers/【索引】papers.md", "papers/_unfiled/【索引】_unfiled.md",
    "ideas/【索引】Ideas.md", "deep-research/【索引】深度调研专题总览.md",
}
errors = []
for name in files:
    if name.startswith(("wiki/", "raw/", "mobile/")) or name == "log.md":
        errors.append("Local content is tracked")
    if name.startswith("desktop/") and not name.startswith("desktop/extensions/"):
        errors.append("Desktop implementation is tracked")
    if name.startswith(("installer/seed/", "installer/template/")):
        rel = name.split("/", 2)[2]
        if rel.startswith(("papers/", "ideas/", "deep-research/")) and rel not in skeleton:
            errors.append("Unexpected note in distribution")
        if (root / name).is_symlink() or rel.endswith((".pdf", ".bak", ".sqlite")):
            errors.append("Unexpected private file or symlink")
        if rel.startswith(".obsidian/plugins/pinakes-explorer/") and rel.split("/", 3)[-1] not in {
            "data.json", "manifest.json", "main.js", "styles.css"
        }:
            errors.append("Unexpected plugin state")
plugin = root / "installer/template/.obsidian/plugins/pinakes-explorer"
for name in ("main.js", "manifest.json", "styles.css"):
    if (plugin / name).read_bytes() != (root / name).read_bytes():
        errors.append(f"Rebuild the template to update {name}")
if (plugin / "data.json").read_bytes() != (root / "installer/defaults/plugins/pinakes-explorer.json").read_bytes():
    errors.append("Unexpected plugin preferences")
if errors:
    sys.exit("\n".join(sorted(set(errors))))
print("Public file and template checks passed.")
