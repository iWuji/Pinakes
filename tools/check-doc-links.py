#!/usr/bin/env python3
"""Check local Markdown destinations in the project documentation."""
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent.parent
MARKDOWN = re.compile(r'\]\(\s*(?:<([^>]+)>|([^\s()]+))')
HTML = re.compile(r'\b(?:href|src)=["\']([^"\']+)["\']')
CODE = re.compile(r'^\s*(?:```|~~~).*?^\s*(?:```|~~~)\s*$', re.MULTILINE | re.DOTALL)


def main() -> int:
    failed = False
    files = sorted({*ROOT.glob("README*.md"), *ROOT.glob("CONTRIBUTING.md"), *(ROOT / "docs").rglob("*.md")})
    for path in files:
        text = CODE.sub("", path.read_text(encoding="utf-8"))
        text = re.sub(r"`[^`\n]*`", "", text)
        destinations = [angle or plain for angle, plain in MARKDOWN.findall(text)]
        destinations.extend(HTML.findall(text))
        for destination in sorted(set(destinations)):
            url = urlsplit(destination)
            if url.scheme or url.netloc or not url.path:
                continue
            target = path.parent / unquote(url.path)
            if not target.exists():
                print(f"{path.relative_to(ROOT)}: missing target {destination}")
                failed = True
    if not failed:
        print(f"Checked local links in {len(files)} documentation files.")
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
