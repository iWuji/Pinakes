# Pinakes for Obsidian

[Pinakes 产品首页](https://github.com/iWuji/Pinakes) · [下载插件](https://github.com/iWuji/Pinakes/releases/tag/0.1.3) · [使用指南](docs/guide.md) · [English](README.en.md)

在 Obsidian 里并排阅读论文和 Markdown，给原文加批注，把选段交给 AI 追问。对照修改前后的内容，确认后再写入笔记。关系图谱把论文、专题和自己的想法连在一起。

## 安装

使用 Obsidian 桌面版 1.7.0 或更新版本。在[插件发布页](https://github.com/iWuji/Pinakes/releases/tag/0.1.3)下载同一版本的 `main.js`、`manifest.json` 和 `styles.css`，放入目标库的 `.obsidian/plugins/pinakes-explorer/`，重启 Obsidian 并在第三方插件设置中启用 Pinakes。

升级时在插件设置中选择「检查更新」。手动升级只替换上述三个文件，保留设置和对话。[隐私与本地数据](docs/privacy.md) · [完整库模板](docs/installation.md)

## 开发

[主分支 `main`](https://github.com/iWuji/Pinakes/tree/main) 是 Pinakes 产品首页，提供演示、安装指南和 Desktop 扩展示例。插件源码、测试、模板和发布工作流都在 `obsidian` 分支。请基于这个分支提交插件改动。

```sh
git clone --branch obsidian --single-branch https://github.com/iWuji/Pinakes.git
cd Pinakes
npm ci
npm run build
npm run check
```

[开发指南](docs/development.md) · [项目文档](docs/README.md) · [贡献指南](CONTRIBUTING.md) · [发布规范](docs/releasing.md)

---

<p align="center">Pinakes——<strong>Where thoughts grow together.</strong></p>
