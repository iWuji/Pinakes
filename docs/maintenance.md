# Pinakes：开发与维护约定

本仓库首先是 Obsidian 桌面插件项目。用户入口是 [README.md](../README.md)，开发流程见 [开发指南](development.md)，版本与发行物见 [发布规范](releasing.md)。论文阅读、录入与写作规则见 [知识库约定](wiki-conventions.md)，本文件只规定软件维护。

## 源码与发行物

个人库 `wiki/` 与原始资料 `raw/` 整体忽略。插件和安装模板只从 `installer/seed/`、`installer/defaults/` 和构建产物取材。不要将运行中的库作为模板来源。发布前运行 `python3 tools/check-public.py`。

个人库 `wiki/` 与原始资料 `raw/` 整体忽略。插件和安装模板只从 `installer/seed/`、`installer/defaults/` 和构建产物取材。不要将运行中的库作为模板来源。发布前运行 `python3 tools/check-public.py`。

- 插件 JavaScript 只维护 `src/` 中的源码：`main.js` 为界面入口，`library-service.js` 为共享索引、导入与恢复服务，`adapters.js` 为资源适配器。样式从 `src/styles/index.css` 引入，由构建生成根目录 `styles.css`。
- `manifest.json` 是插件元数据真源；ID 固定为 `pinakes-explorer`。版本与 `package.json`、`versions.json` 同步。
- esbuild 将源码与适配器打包为根目录 `main.js`。Obsidian 只需 `main.js`、`manifest.json`、`styles.css`，不能依赖额外的本地模块。
- `wiki/.obsidian/plugins/pinakes-explorer/` 是本机运行副本；`installer/template/` 是可选完整库模板。不要直接改这些副本再反推源码。
- `tools/make_template.py` 从根目录构建产物复制 Pinakes。其他配套插件仍由完整库模板提供，不属于 Pinakes 的依赖。
- `raw/` 是只读来源。个人笔记、PDF、调研、想法与日志不提交；公开规范、schema、工具与空库骨架纳入版本管理。
- 项目所需的源码、工具、规范与参考文档均放在本仓库内，不依赖上一级工作区。LLM Wiki 参考原文存放于 `docs/llm-wiki.md`，README 注明作者与上游来源；原文与本项目规范分开维护。

## 工具与检查

```bash
npm ci
npm run build
npm run check
npm test
python3 -m pip install -r requirements.txt
python3 tools/lint.py --wiki-dir installer/template/
```

插件变更运行构建、元数据检查、公开模板回归与三文件发行包测试。本地完整内容回归可运行 `npm run test:vault`。lint 的 error 必须为 0，warn 是已有待补内容，不允许通过编造元数据消除。测试库与真实 Obsidian 界面验证分开报告，Node 测试不能证明界面已验证。

`npm test` 还运行 `tools/test-workflows.cjs` 的固定小库故障测试，覆盖关系写入中断与补偿、导入重试、空方向归档、原生首页入口和异步表单。真实库数量断言根据当前笔记字段与目录计算，不更新固定数量去追随内容增长。

跨文件关系翻转与导入先写入插件目录下的 `operations.json`； `.bak` 保留上一份有效记录。未完成操作在首页和命令面板提供恢复入口。补偿只修改相关关系成员；撤销导入只处理本次新建且内容未改变的文件夹，人工改动和未知文件必须保留。整库迁移在写入前记录导入计划和待重建方向，按文件和方向保存进度。恢复时重新选择同一迁移包，保留等待写入期间发生的本地修改。索引写入失败时保留恢复记录。

直接移动论文使用共享操作日志。撤销前验证目标文件身份和归属字段，沿用安全移动流程，把论文移回原方向并恢复归属字段。移动后的正文修改会随文件保留。

PDF 更新和归档也通过共享服务记录操作。PDF 先备份旧文件与笔记，保存后校验内容，失败只恢复关联属性与原文入口；其他正文不整篇覆盖。归档保留原笔记备份，并在文件夹移动后继续同步归属、索引、颜色和阅读历史，失败在首页提供继续完成入口。仅符合独立论文文件夹格式的笔记可整目录归档。

分享包的恢复计划先写文件，再补齐分类链接并重建方向表。补链沿用本地已有的方向归属。

PDF 阅读增强由 `src/views/pdf-reader.js` 挂载到原生 PDF 视图。批注列表、编辑与选文翻译通过 `src/views/pdf-translation-view.js` 在右栏复用原有视图 ID。双语对照由 `src/views/pdf-bilingual.js` 按原生 PDF.js 可见页面渲染，`src/views/pdf-blocks.js` 提取归一化文字块，`src/ai/pdf-cache.js` 管理按翻译服务和原文内容区分的本地译文。测试时核对左右滚动、缩放、切换文档、快速翻页、批注定位和退出后的侧栏恢复。选区相对 PDF.js 文字层归一化，页面回收后重绘，文件与目录改名通过 vault 事件更新路径。`src/pdf-annotations.js` 管理本地批注与备份。`src/ai/pdf-study.js` 只生成翻译或阅读随记追加预览，应用与撤销复用笔记对比视图。修改后应在真实 Obsidian 检查缩放、重开、跨页跳转、取消翻译和应用后撤销。

阅读草稿以论文路径和编辑字段保存，由 `src/paper-drafts.js` 串行合并。保存、取消或恢复当前章节时，其他章节的草稿仍保留。主副本及备份包含笔记原文，只保留在本机。

内置研究流程与适用范围维护在 `src/ai/research-skills.js`。普通问答仅提供适用技能的目录，模型用 `load_skill` 获取本轮协议。研究建议、检索确认和笔记修改授权各自独立。

AI 对话由 `src/ai/sessions.js` 按研究对象维护会话列表，在插件数据目录的 `ai-chats/` 原子保存独立记录。保存范围包含消息、草稿、来源定位和符合条件的待审笔记建议。普通建议在 `src/ai/edit-checkpoint.js` 中筛选，恢复时复核原文和预期结果。临时附件和读取授权只留在内存。该目录不随迁移包和发行模板复制。

AI 定时任务由 `src/ai/scheduled-tasks.js` 按本地日历调度，记录每个任务的执行游标和最近一次结果。原子保存运行游标后才启动 Codex；中断后不自动重放同一次执行。任务使用独立的临时 Codex 会话，每库同一时间执行一个任务。保存文件 `ai-schedules-*.json` 按设备命名，不进入迁移包或发行模板。

AI 笔记修改由模型提交文件内的目标编号和本轮证据，Pinakes 用原文快照生成前后对比。应用时校验磁盘与打开的编辑缓冲区，以 `vault.process` 完成单文件写入，原文备份保存在 `backups/ai-edit-*`。会话内撤销仅在笔记仍与应用结果一致时执行。预览使用 Obsidian 的工作区视图。 [Obsidian 工作区](https://docs.obsidian.md/plugins/ui/workspace)

最近阅读与位置由 `src/reading-session.js` 保存到插件设置；`reading` 和 `importance` 仍只从 Markdown 获取。打开、恢复阅读不会自动改动阅读状态。阅读设置应保持本地个人数据，不写入模板或知识笔记。

`src/paper-discovery.js` 把各方向的浏览进度和近期跳过路径保存到本库插件设置。首页预览和切换不写入阅读记录。仅在可选候选中使用阅读历史与已有的论文关系调整抽样权重，显示的关联对象来自索引中的显式关系。

桌面版和 Obsidian 的本地库共用 `src/footprint.js` 核对论文活动，`src/paper-activity.js` 负责识别状态、正文和元数据变化。文件事件按路径合并，普通保存只核对变动的笔记。启动、手动刷新、路径不明或同步时全量核对。首次扫描只建立基线，之后按本地日期记录两次扫描之间的可见变化。同一篇论文的多次离线修改只能看到最终状态。收录日志用于核实历史日期。插件目录下 `activity.json*` 包括旧账本、备份、增量索引和同步标记，都是个人数据，不提交或复制到发行模板。没有插件目录时桌面版使用本机 study 目录。无本地文件系统的适配器保留事件模式。笔记写入失败不计数，活跃度存储失败不能反过来把成功论文操作报成失败。首页只刷新热力图，不因统计更新重置推荐、搜索或滚动位置。

用户明确要求恢复历史时，可运行 `tools/backfill_activity.cjs`：先预览，使用创建时间及批量格式修改前的备份时间，每篇论文保留创建日和不同日期的最后修改记录；不凭时间推测具体状态修改。应用前备份活跃度文件，稳定 ID 保证重复导入不累计；`activity.json.import` 供插件重载时重新合并，防止旧实例覆盖迁移结果。启动时发现已有文件的 create 事件不能算新添论文。迁移不修改论文、PDF 或文件时间，也不进入发行模板。

`npm run dev` 只持续构建，不自动改写用户 vault。手动安装到独立测试 vault 后启用插件，验证导入、移动、关系编辑与生命周期。

## Schema、索引与关系

实体与字段的唯一真源是 `installer/seed/_schema/kinds.yml` 和 `fields.yml`；插件读取编译结果 `.compiled.json`。修改后运行：

```bash
python3 tools/pinakes.py --wiki-dir installer/seed schema --apply
```

修改论文 frontmatter 的 `title`、`tags`、`table_summary` 或年份后重建方向索引：

```bash
python3 tools/research_wiki.py rebuild-index wiki/ --apply
```

`rebuild-index`、`scaffold`、`resync`、链接修复与批量关系工具默认预览，确认范围后使用 `--apply`。year/slug 改动通过 `resync` 同步文件名与链接。路径与 PDF 引用大小写必须和磁盘一致。

标签取自 `tools/tag_vocabulary.yml`。关系语义来自 `tools/relation_vocabulary.yml`；新增关系需同步 schema 与 `src/core/constants.js` 中的 `REL_KEYS`、`REL_META`，编译并测试。当前四类为 `extends`、`uses`、`competes`、`contradicts`；不能手写派生反向边。

## 模板与发布

修改插件、schema 或模板配置后，可选完整库包按以下顺序生成：

```bash
npm run build
python3 tools/make_template.py
python3 tools/make_installer.py
```

模板生成会重建 `installer/template/`，先备份、检查 diff，避免夹带个人状态或无关第三方更新。完整库安装器不能替代标准插件附件。

标准插件 tag 与 manifest 版本完全相同，不带 `v`。tag 工作流只创建草稿 Release；发布和社区登记按 [发布规范](releasing.md) 执行。没有通过社区审核前，不宣称已上架。许可证尚待作者确定，不擅自新增授权条款。

## 变更边界

个人 vault 的插件 `data.json`、操作日志和 `backups/` 不进入 Git；已跟踪的设置用 `git rm --cached` 退出跟踪，保留本地文件。发行默认配置保存在 `installer/defaults/`；生成器只按清单复制配套插件的三个静态文件，不读取个人插件设置。缺少发行输入时直接报错，不联网获取插件。忽略规则不清除历史提交，也不删除个人数据。

论文库与插件源码是两座仓库。Pinakes 项目仓库只管理代码、规范和公开示例；用户的研究库是独立的 git 仓库，笔记与索引一起提交，PDF 原文由文件同步工具负责。插件只通过 `.pinakes.zip` 导入和导出知识库。维护时验证文件范围、冲突预览、备份与中断恢复。

临时 PDF 提取、界面预览和一次性处理脚本放在系统临时目录；需要保留的个人处理记录与备份放在项目外的 `~/.joycode/backups/pinakes/`。`dist/` 仅存可重新生成的发行产物，不保留过期安装包；`.local/` 不作为源码或知识库入口。清理前检查引用并保留可恢复备份，不能因目录为空删除知识库预留入口，也不清理 `raw/` 原始来源或工具管理的索引。

对插件核心图谱、详情卡或知识库格式的行为调整，先阅读相关测试和实体模型。保持同一节点从树、卡片、面包屑与画布进入时的子图语义一致；frontmatter 是状态与关系的共享真源，避免维护第二份状态。

删除、批量重命名或模板重建前，确认有当前版本的可恢复备份。不要改写 `raw/` 或覆盖用户笔记。完成时说明改动、验证结果和未完成的真实界面验证。
