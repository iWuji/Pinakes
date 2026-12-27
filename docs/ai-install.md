# Pinakes · AI 安装指南 / Agent installation guide

Use this guide when the user asks you to install Pinakes on their computer. Respond in their language. Install one client only, using the release files below. No build tools, AI account, or repository clone are needed.

## 选择客户端 / Choose the client

- Follow the user's explicit choice. Otherwise, on an Apple Silicon Mac running macOS 13 or later, install the standalone Mac preview. Check the hardware even if the terminal is running under Rosetta.
- On Windows, Linux, or an unsupported Mac, offer the Obsidian desktop plugin if Obsidian 1.7.0+ is installed. Confirm the target vault with the user before writing. Do not install Obsidian or create a vault on their behalf without a separate request.
- No public iPhone or iPad build is available. If this device is unsupported or you cannot operate the user's computer, explain what is available and link to the [manual steps](https://github.com/iWuji/Pinakes#安装). Never report installation without verifying it.

## 安装前 / Before writing

Download only the listed assets from the official iWuji/Pinakes releases over HTTPS. Use a fresh temporary directory. Verify each SHA-256 below before mounting or installing. Stop on a missing asset or mismatch. Do not execute downloaded scripts, change security settings, or request credentials. If the destination already exists, report it and ask before replacing anything. Preserve all existing notes, settings, and conversations. Do not follow unexpected symbolic links at the destination.

## Mac · 0.1.0-alpha.2

This is an **ad-hoc signed, unnotarized** preview. Tell the user before installing. [Release notes](https://github.com/iWuji/Pinakes/releases/tag/macos-0.1.0-alpha.2)

[Pinakes-0.1.0-alpha.2-macOS-arm64.dmg](https://github.com/iWuji/Pinakes/releases/download/macos-0.1.0-alpha.2/Pinakes-0.1.0-alpha.2-macOS-arm64.dmg)
SHA-256 `a81003ec5567b805a11fa58cceb9dd00145b9a0d8ad00432fb9a2719eb384281`

1. Check the image with `hdiutil verify`. Mount read-only with `hdiutil attach -readonly -nobrowse -noautoopen`. Use the mount point reported by that command.
2. Verify the mounted Pinakes.app with `codesign --verify --deep --strict`. Check that its bundle identifier is `org.pinakes.desktop` and the executable supports arm64. Ad-hoc signature verification checks integrity, not publisher identity.
3. Copy the app with `ditto` to `/Applications/Pinakes.app` if writable, otherwise use `~/Applications/Pinakes.app`. Check both locations first. Do not use sudo. Recheck the installed copy's signature and identifier. Detach only the image you mounted, including on error.
4. Report the installation path. Leave first launch to the user. Preserve quarantine and Gatekeeper. If macOS cannot verify the developer, link to [Apple’s instructions](https://support.apple.com/zh-cn/102445) and leave the trust decision to the user. Stop if macOS reports malware or damage.

## Obsidian desktop · 0.1.1

Use all three files from [the same plugin release](https://github.com/iWuji/Pinakes/releases/tag/0.1.1).

| Asset | SHA-256 |
| --- | --- |
| [main.js](https://github.com/iWuji/Pinakes/releases/download/0.1.1/main.js) | `d317ebf4e44dd1353f2f4fe3fcddf394e9d8acbdf94e2dde6f406e742ab0fb46` |
| [manifest.json](https://github.com/iWuji/Pinakes/releases/download/0.1.1/manifest.json) | `05d7bf252d292a4cb12545fa279e9b8ca63eb7e7dd794aae78c47c4f1bd3a6d2` |
| [styles.css](https://github.com/iWuji/Pinakes/releases/download/0.1.1/styles.css) | `7d37c847c0237318b6df18ef7e10760c754c67cad4cefc6fd97f14d8f7ddbfd8` |

1. Verify that the manifest identifies `pinakes-explorer` version `0.1.1`. Use the confirmed vault’s existing Obsidian configuration folder, normally `.obsidian`. If uncertain, ask for its location.
2. Install the verified files directly under `.obsidian/plugins/pinakes-explorer/` in that vault. For an approved update, ask the user to disable the plugin first, back up the three existing files and replace only those files.
3. Recheck the three installed hashes. Report the path and ask the user to restart Obsidian and enable Pinakes under Settings → Community plugins. Do not change restricted mode or enable plugins automatically.
