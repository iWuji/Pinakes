# 发布规范

发布形式遵循 Obsidian 的 [官方示例插件](https://github.com/obsidianmd/obsidian-sample-plugin) 与 [插件提交规范](https://docs.obsidian.md/Plugins/Releasing/Submit+your+plugin)。独立插件是主要发行物，完整库安装器是可选附件。

## 版本与附件

- 根目录 `manifest.json` 是插件元数据入口，ID 固定为 `pinakes-explorer`。
- `manifest.json` 与 `package.json` 的版本一致；`versions.json` 追加该版本对应的最低 Obsidian 版本，保留已有记录。
- Git tag 必须与插件版本完全一致，例如 `0.0.3`，不带 `v`。
- 每次发布提供同次构建的 `main.js`、`manifest.json`、`styles.css` 三个独立附件。不能只上传 ZIP，也不能要求用户另装 `adapters.js`。
- 发布附件不包含个人数据、其他第三方插件或本机配置。可选完整库包单独命名为 `Pinakes-Installer.zip`。

- 核对新增源码和测试已包含在提交范围，并排查个人索引、图谱配置、草稿、回收站和恢复日志。版本说明见 [更新记录](../CHANGELOG.md)，卸载与备份说明见 [隐私与本地数据](privacy.md)。

## 发布流程

1. 更新 manifest、package 版本与版本映射；兼容要求有变化时同时更新 `minAppVersion` 和 README。
2. 执行 `npm ci`、`npm run build`、`npm run check`、`npm test`，以及 `npm run test:template` 和知识库 lint。
3. 在 Obsidian 桌面测试库手工验证：首次启用、已有库启用、从 QuickAdd 预设新建论文笔记、导入 PDF、移动论文、编辑关系、停用与再次启用。Node 测试不能替代实际界面验证。
4. 提交并推送代码，创建与 manifest 相同的 tag。GitHub Actions 从标签检出构建，创建包含三个标准附件的 **草稿 Release**。工作流从草稿下载这三个文件，与标签的干净构建逐件比较并输出 SHA-256。
5. 维护者确认工作流通过、草稿附件核验成功，再发布。用发布页下载的三个文件在一个真实空 vault 中重新安装，验证导入第一篇 PDF、保存阅读随记、导出完整包、在另一座空库恢复。

工作流从仓库中的发行默认配置、静态插件文件和本次构建产物重新生成模板，再打包完整库安装器，不会向 Obsidian 社区自动提交插件，也不会自动公开发布草稿。修改插件或模板后，提交前先重建模板；手动打包使用 `python3 tools/make_installer.py`。

完整库发布前需核对 [分发范围与许可材料](distribution.md)。工作流仍生成候选安装包用于检查，当前草稿仅上传三件标准插件附件。Pinakes 的 `minAppVersion` 只描述其自身兼容性。

## 0.1.0 历史发布说明

`0.1.0` 标签指向 `aa29532`，源码声明 `0.0.2`。[正式版附件](https://github.com/iWuji/Pinakes/releases/tag/0.1.0) 声明 `0.1.0`，最低支持 Obsidian `1.7.0`。历史标签保持不变。

## 0.0.2 历史发布说明

`0.0.2` 标签指向 `85691b7`，该源码的 `manifest.json` 声明 `0.0.0`。GitHub Release 上传的插件附件声明 `0.0.2`。需要安装这一历史版本时，从发布页下载三个独立附件。保留历史标签，并把这段版本说明补到 [0.0.2 Release](https://github.com/iWuji/Pinakes/releases/tag/0.0.2)。

## 社区市场状态

当前尚未提交或通过社区市场审核。根目录元数据与标准附件属于发布基础，不代表审核通过。上架前需完成官方开发者政策与插件规范审查、确定仓库许可证，并确认第三方配套包的再分发许可。许可证由作者确定，发布前需明确授权条款。

审核应覆盖生命周期清理、API 使用、桌面限制、文件写入、外部请求和资源打开行为。通过实际验证并发布首个标准插件版本后，再按官方流程向 `obsidianmd/obsidian-releases` 提交登记；市场收录后才可在 README 提供市场安装入口。
