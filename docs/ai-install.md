# Pinakes · AI 安装指南 / Agent installation guide

Use this guide when the user asks you to install Pinakes on their computer. Respond in their language. Install one client only, using the release files below. No build tools, AI account, or repository clone are needed.

## 选择客户端 / Choose the client

- Follow the user's explicit choice. Otherwise, on an Apple Silicon Mac running macOS 13 or later, install the standalone Mac preview. Check the hardware even if the terminal is running under Rosetta.
- On Windows, Linux, or an unsupported Mac, offer the Obsidian desktop plugin if Obsidian 1.7.0+ is installed. Confirm the target vault with the user before writing. Do not install Obsidian or create a vault on their behalf without a separate request.
- No public iPhone or iPad build is available. If this device is unsupported or you cannot operate the user's computer, explain what is available and link to the [manual steps](https://github.com/iWuji/Pinakes#安装). Never report installation without verifying it.

## 安装前 / Before writing

Download only the listed assets from the official iWuji/Pinakes releases over HTTPS. Use a fresh temporary directory. Verify each SHA-256 below before mounting or installing. Stop on a missing asset or mismatch. Do not execute downloaded scripts, change security settings, or request credentials. If the destination already exists, report it and ask before replacing anything. Preserve all existing notes, settings, and conversations. Do not follow unexpected symbolic links at the destination.

## Mac · 0.1.0-alpha.5

This is an **ad-hoc signed, unnotarized** preview. Tell the user before installing. [Release notes](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.5)

[Pinakes-0.1.0-alpha.5-macOS-arm64.dmg](https://github.com/iWuji/Pinakes/releases/download/macos-0.1.0-alpha.5/Pinakes-0.1.0-alpha.5-macOS-arm64.dmg)
SHA-256 `922c3f7d5552d7dcf482bf27af414e87ae80fc5240f17ea943103669ea630ea3`

1. Check the image with `hdiutil verify`. Mount read-only with `hdiutil attach -readonly -nobrowse -noautoopen`. Use the mount point reported by that command.
2. Verify the mounted Pinakes.app with `codesign --verify --deep --strict`. Check that its bundle identifier is `org.pinakes.desktop` and the executable supports arm64. Ad-hoc signature verification checks integrity, not publisher identity.
3. Copy the app with `ditto` to `/Applications/Pinakes.app` if writable, otherwise use `~/Applications/Pinakes.app`. Check both locations first. Do not use sudo. Recheck the installed copy's signature and identifier. Detach only the image you mounted, including on error.
4. Report the installation path. Leave first launch to the user. Preserve quarantine and Gatekeeper. If macOS cannot verify the developer, link to [Apple’s instructions](https://support.apple.com/zh-cn/102445) and leave the trust decision to the user. Stop if macOS reports malware or damage.

## Obsidian desktop · 0.1.2

Use all three files from [the same plugin release](https://github.com/iWuji/Pinakes/releases/tag/0.1.2).

| Asset | SHA-256 |
| --- | --- |
| [main.js](https://github.com/iWuji/Pinakes/releases/download/0.1.2/main.js) | `b0b1b5553e56bca96aa4311b89df60004414c2ec89397468d7df70b819e8f7dd` |
| [manifest.json](https://github.com/iWuji/Pinakes/releases/download/0.1.2/manifest.json) | `15cb313b96990b02cd3c612615f195441e0c019639a00c8c0b2b9c0e7f185a52` |
| [styles.css](https://github.com/iWuji/Pinakes/releases/download/0.1.2/styles.css) | `569ba7daf8c53357c8740fcd91b4c523f8bd4158870f871faf580fdf0def05db` |

1. Verify that the manifest identifies `pinakes-explorer` version `0.1.2`. Use the confirmed vault’s existing Obsidian configuration folder, normally `.obsidian`. If uncertain, ask for its location.
2. Install the verified files directly under `.obsidian/plugins/pinakes-explorer/` in that vault. For an approved update, ask the user to disable the plugin first, back up the three existing files and replace only those files.
3. Recheck the three installed hashes. Report the path and ask the user to restart Obsidian and enable Pinakes under Settings → Community plugins. Do not change restricted mode or enable plugins automatically.


## Updates

For an existing installation, use its built-in “检查更新” action if available. On Mac it is in the Pinakes menu. In Obsidian it is in Settings → Pinakes. Ask before installing an update or restarting. If no update action exists, use the verified files above after confirming replacement. Leave the original app or plugin backup intact until the new version opens successfully. Never replace a newer installed version with an older release.
