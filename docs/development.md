# 开发指南

Pinakes 使用 JavaScript 和 Obsidian API，esbuild 将本地模块打包成一个 CommonJS `main.js`。保持现有插件 ID `pinakes-explorer`，避免用户更新后丢失设置或出现重复插件。

## 环境与命令

需要 Node.js 22 或以上版本及 npm。Python 3 与 `requirements.txt` 仅用于知识库工具和完整校验。

```bash
npm ci
npm run build
npm run check
npm test
```

`npm run dev` 持续构建；`npm run test:vault` 在本地完整研究库上运行回归。`npm test` 使用公开空库模板并验证发布包只依靠三个标准文件即可加载，覆盖内嵌 locator 模块。

## AI 对话质量回归

`npm test` 中的 `test-research-quality.cjs` 检查跨轮次指代、引用范围与中断恢复。`test-research-bridge.cjs` 覆盖从专题讨论到想法和进展的写入。`test-pdf-translation.cjs` 在回环地址和模拟接口下验证缓存、密钥边界与出错时不调用模型。

常规测试使用模拟模型。需要检查真实回复时，单独运行 `node tools/test-chat-live.cjs`。它使用本机 Codex CLI 和当前模型配置，可能产生费用。只使用内存中的合成论文和想法，不读取本地研究库，不应用修改预览。默认测试和 CI 不调用模型。

六轮检查覆盖分组证据引用、改口后的加权结果、只给建议、笔记预览范围、逐轮追问和停止后的实验设计。自动断言只能定位明显退化。人工复核时还要看引用是否直接支持结论、差异是否来自混杂变量、预览有没有覆盖原有有效内容，以及回复有没有擅自补充约束。

聊天按上下文提供简短目录，模型选中后才返回完整流程。`src/ai/research-methods.js` 中的核查规则也供结构化研究流程复用。设计参考了 [Scientific Critical Thinking](https://github.com/K-Dense-AI/scientific-agent-skills/blob/main/skills/scientific-critical-thinking/SKILL.md)、[Hypothesis Generation](https://github.com/K-Dense-AI/scientific-agent-skills/blob/main/skills/hypothesis-generation/SKILL.md)、[Peer Review](https://github.com/K-Dense-AI/scientific-agent-skills/blob/main/skills/peer-review/SKILL.md)、[Literature Review](https://github.com/K-Dense-AI/scientific-agent-skills/blob/main/skills/literature-review/SKILL.md) 与 [Grilling](https://github.com/mattpocock/skills/blob/main/skills/productivity/grilling/SKILL.md)。流程针对 Pinakes 的资料授权、单轮提问和修改预览重新编写，不下载或执行这些仓库的脚本。

## 目录与唯一来源

| 路径 | 用途 |
| --- | --- |
| `src/main.js` | 插件入口、关系图谱和 Markdown 实体解析 |
| `src/views/` | 首页与原生论文库页面 |
| `src/modals/` | 添加论文、论文卡片、导入导出、Git、AI 与库检查 |
| `src/components/` | 研究方向目录与共用选择器 |
| `src/adapters.js` | locator 资源适配器，构建时内嵌 |
| `src/library-service.js` | 共享索引、论文导入、操作记录与关系恢复；不依赖视图 |
| `src/reading-session.js` | 最近阅读记录、位置保存与路径更新；不修改论文属性 |
| `src/paper-search.js` | 内置模糊匹配、搜索索引缓存及可选 Omnisearch API 合并 |
| `src/activity-log.js` | 本地活跃度记录、保存去重、笔记变更基线与日历计算 |
| `src/test.js` | 数据层与知识库回归 |
| `manifest.json` | 插件标识、版本与兼容要求 |
| `styles.css` | 插件样式 |
| `versions.json` | 插件版本到最低 Obsidian 版本的映射 |
| `main.js` | 构建产物，不提交 Git；发布时作为附件上传 |
| `docs/` | 用户指南、知识库规范、开发维护与参考原文 |
| `AGENTS.md` | agent 自动发现入口，指向 `docs/` 中的规范正文 |
| `installer/seed/_schema/` | 实体类型与字段定义 |
| `installer/` | 可选的完整研究库发行方案 |
| `tools/` | 构建、模板生成与可选 Python 工具 |

只编辑 `src/`、根目录 manifest 和样式。`wiki/.obsidian/plugins/pinakes-explorer/` 是本机安装副本，`installer/template/.obsidian/plugins/pinakes-explorer/` 是完整库模板中的发行副本，都不是源码入口。

原生论文库、阅读队列、专题与想法页面不依赖 Dataview 或模板。首页与图谱通过共享服务完成导入，不能借用另一种视图的原型构建业务对象。

固定数据流程测试可单独运行 `node tools/test-workflows.cjs`。使用 `tools/test-host.cjs` 的隔离虚拟库注入磁盘失败和延迟返回，不访问个人研究库；它不替代 Obsidian 真机验证。 接入已有库的回归覆盖只读预检、确认补建、选择根索引和打开既有 PDF。

`node tools/test-stage2.cjs` 覆盖阅读位置、首页搜索、PDF 更新及备份、批量归档与恢复；完整 `npm test` 包含这组测试。位置恢复的真实效果需在 Obsidian 的 Markdown 与插件阅读弹窗中分别验证，模拟宿主不证明 PDF 页码恢复。

`node tools/test-search.cjs` 覆盖模糊匹配、缓存更新、输入法、异步结果过期、键盘选择与 Omnisearch 不可用时的回退。首页内置搜索索引只保存在内存中，vault 事件使缓存失效；Omnisearch 可选集成调用公开的 `search(query)` API，不复制其插件代码。

`node tools/test-activity.cjs` 验证活跃度的本地日期、初始化不造历史、状态去重、导入成功记录、外部 Markdown 修改、数据持久化及失败处理。日历使用本地日历日期计算，避免按 UTC 或固定毫秒减日产生时区／夏令时错误；首次扫描仅建立变更基线。

`node tools/test-discovery.cjs` 覆盖刷一刷的轮内去重、方向范围、前进后退、重启恢复及关系推荐。

运行 `python3 tools/test-ui.py /tmp/pinakes-ui` 检查 480、760、1100px 下的首页列数、论文列表、窄屏分类管理、搜索和论文卡片，并生成浅色、深色截图。视觉测试需要 Python Playwright 与 Chromium，也可以传入 `--channel chrome` 使用已安装的 Chrome。它用隔离库和真实视图代码生成页面，不读取个人库。

`node tools/benchmark-graph.cjs` 使用 500 篇和 2,000 篇模拟论文测量建索引、生成子图和时间轴聚合的中位耗时。输出同时记录保留的年份和绘制节点数。Obsidian 的画布帧率需要单独实机测量。

## 本地试用

先构建，再将根目录的 `main.js`、`manifest.json`、`styles.css` 复制到测试 vault 的 `.obsidian/plugins/pinakes-explorer/`。重启 Obsidian 并启用插件。仅使用独立测试库，确认导入、移动、关系编辑与卸载行为后再更新日常研究库。

构建产物已包含 locator 适配器，无需额外安装 `adapters.js`、npm 包或 Python。源码仓库自身不直接作为运行中的插件目录。

首页共读插画来自 `docs/pinakes-cover.svg`，esbuild 使用文本 loader 将它内嵌到 `main.js`；首页只裁取原图的插画区域。发行包无需单独复制 SVG，修改主图后重新构建即可。

## 知识库与模板变更

```bash
python3 -m pip install -r requirements.txt
python3 tools/lint.py --wiki-dir installer/template/
```

schema、frontmatter、标签和关系变更遵循 [维护约定](maintenance.md) 与 [知识库约定](wiki-conventions.md)。修改插件后生成完整库模板时，先运行 `npm run build`，再运行 `python3 tools/make_template.py`；该命令从根目录发行文件复制 Pinakes，不从个人 vault 取源码。模板生成会重建 `installer/template/`，提交前检查 diff。发行配置只维护在 `installer/defaults/`。安装 Python 依赖后运行 `npm run test:template`，可在没有个人设置的临时库重建并验证 QuickAdd、Templater 的预设和笔记生成；真实 Obsidian 的命令注册与界面仍需手动验收。

## 贡献

提交修改时说明触发场景、改动后的行为和验证结果。不要提交个人笔记、PDF、插件 `data.json`、Obsidian 工作区状态或依赖目录。接口或数据格式调整需说明兼容行为；涉及移动、删除或批量改名时，先保留可恢复的备份。
