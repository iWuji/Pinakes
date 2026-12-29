# Pinakes 桌面扩展开发指南 · API v1 预览

面向 macOS 桌面的工作库和科研库。开发包里的示例、打包工具和类型声明可以单独使用，不需要 Pinakes 主程序源码。[扩展开发包和示例](https://github.com/iWuji/Pinakes/tree/main/desktop/extensions)位于 `desktop/extensions/`。

在工作库点「我的空间」旁的扩展入口，选择「用 AI 设计」。描述要记录的内容、分组和视图，点「预览扩展」核对配置，再点「安装扩展」。AI 对话支持无代码扩展。含 JavaScript 的应用需从本地导入。

## 共用接口和模板范围

在「文件 → 扩展…」打开当前库的扩展入口。用 `await pinakes.capabilities()` 读取本次会话的模板、授权范围和权限。宿主会逐次检查记录范围和权限。包校验、隔离窗口、通信和状态容量限制由两个模板共用。开发包中的 `api.cjs` 依赖同目录的 `templates.cjs`，请一起保留。

| 模板 | 包声明 | 可读范围 | 可写范围 |
| --- | --- | --- | --- |
| 工作 | 沿用 v1 的 type、area、views | 授权类型与分组，scope 为 group | 可提出新草稿或正文修改，用户保存 |
| 科研 | template 为 research，app.permissions 为 ["read"] | 当前笔记的已保存正文，scope 为 current | 仅临时窗口状态 |

### 科研示例

打开一篇科研笔记，选「文件 → 扩展…」，选择 `outline.pinakes.json`。核对扩展名称和笔记后点「运行一次」。示例在本地提取 Markdown 标题，关闭窗口即结束。每次都要重新选择，适合调试单篇笔记的提纲、术语统计、阅读辅助。仅运行可信的文件，已保存正文可能包含私人小节。

```js
const { template, scope } = await pinakes.capabilities()
if (template === "research" && scope === "current") {
  const [note] = await pinakes.list()
  const { body } = await pinakes.read(note.id)
  document.querySelector("main").textContent = body
}
```

摘要只有相对路径 id、标题 title 和类型 kind。read 增加正文 body，去掉文首属性区。PDF、未保存草稿、其他记录和主程序接口均不开放。open 只接受当前 id 并关闭扩展。getState 和 setState 的数据只在本次运行内保留。科研开发按需引入 `research.d.ts`，工作开发用 `pinakes.d.ts`，两份全局声明请分别使用。两种模板均可使用下方 pack 与 check 命令。

## 工作示例与开发接口

1. 在工作库点侧栏「我的空间」旁的拼图图标，选择示例「服务报价」。核对代码和权限后安装。也可用「导入 JSON」选择开发包中的 `quote.pinakes.json`。
2. 从侧栏打开「服务报价」，点「运行应用」。输入工时、单价和折扣，点「生成报价草稿」。检查并保存，回到应用后会看到历史报价。
3. 修改 `quote.html` 的布局和计算函数。在 `quote.json` 换成自己的名称、分组和 ID，例如 `studio.estimate`。安装 Node.js 22 或更高版本后，在解压目录执行下列命令。无需 npm install。

```sh
node pack.cjs quote.json quote.html studio.pinakes.json
node check.cjs studio.pinakes.json
```

4. 导入新文件。打包命令不会覆盖已有文件，迭代时换输出文件名即可。扩展 ID 相同会提示更新，更新前可先导出旧版本。安装和更新只保存配置，代码在点击「运行应用」后才启动。每个库最多安装 40 个扩展，实际数量还受本机存储空间限制。

## 两种方式可以组合

只用界面配置时，参考 `follow-up.pinakes.json` 和 `collection.pinakes.json`。可直接使用任意语言生成 UTF-8 JSON。最小文件如下。

```json
{
  "apiVersion": 1,
  "id": "studio.orders",
  "name": "订单进度",
  "area": "订单",
  "type": "task",
  "views": ["board", "table"],
  "fields": ["联系人", "规格"],
  "createLabel": "新订单",
  "steps": ["确认规格", "安排发货"]
}
```

| 字段 | 含义 |
| --- | --- |
| apiVersion | 必填，数字 1 |
| id | 必填，点分隔的两段或多段小写英文标识，每段以字母开头，可含数字和连字符。最多 80 字符 |
| name、area | 必填，侧栏名称和分组名，分别最多 32 和 80 字符 |
| type | 必填，note、task、project、review、idea、flow，分别为页面、待办、项目、复盘、想法、工作流 |
| views | 必填，board、table、list 至少选一个。第一项为默认视图。看板列沿用记录类型原有状态 |
| fields | 最多 8 个不含冒号的单行字段名，每个最多 24 字符。表格点击单元格即可修改，值最多 500 字符 |
| body、steps、createLabel | 可选的 Markdown 正文模板、最多 30 个清单步骤、新建按钮名称 |
| app | 可选的独立应用。包含 permissions 数组与 html 单文件源码。pack.cjs 自动填充 html |

记录通过 **分组名和类型同时匹配**。例如两个扩展同用「订单」分组和 task 类型，会显示同一批待办。注意旧分组可能包含敏感资料。看板拖动、日期和台账修改都会保存到工作库。自定义字段以连续的「名称：值」行写在正文开头，遇到首个未识别的行停止。升级时尽量保持字段名称及分组稳定，改名不会迁移旧记录。移除扩展后，数据仍能在「全部页面」找到。

## 编写自己的应用

将 HTML、CSS、JavaScript 及资源打成一个 HTML，脚本和样式直接内嵌。可以自行实现图表、画布、排期算法和自定义表单。用框架时需要提前编译，避免外链、动态加载和依赖 eval 的构建。整个 JSON 包及其规范化格式均不得超过 512 KiB。不能包含未声明的字段。类型定义见 `pinakes.d.ts`。

应用在独立的沙箱窗口中运行，宿主提供 `window.pinakes`。例如给当前分组第一条记录附加核对说明，需要声明 read 和 revise。把下列代码放在自己的 HTML 中。

```html
<button id="check">追加核对说明</button>
<p id="message"></p>
<script>
document.querySelector("#check").onclick = async () => {
  try {
    const [first] = await pinakes.list()
    if (!first) throw Error("请先创建一条记录")
    const record = await pinakes.read(first.id)
    await pinakes.proposeBody(record.id, record.body + "\n\n已人工核对。")
  } catch (error) {
    document.querySelector("#message").textContent = error.message
  }
}
</script>
```

| 方法 | 所需权限 | 行为 |
| --- | --- | --- |
| list(offset = 0) | read | 按启动时的记录顺序返回最多 100 条摘要。继续读取时增加 offset，直到返回空数组 |
| read(id) | read | 读取范围内一条记录的摘要、正文、清单和流程图。将 ID 视为不透明字符串 |
| open(id) | read | 关闭扩展窗口并转到该页 |
| draft({title,body,steps,diagram}) | draft | 标题必填，其他可选。steps 为字符串数组，diagram 使用从 0 起算的节点编号。按扩展声明的类型和分组打开新草稿 |
| proposeBody(id,body) | read、revise | 提交完整新正文，并显示原文对照。保留其他属性，用户确认后才保存 |
| getState()、setState(value) | 无额外权限 | 读写本库本扩展的 JSON 状态，最多 64 KiB，初始为 null。正常关闭扩展窗口后由主窗口持久化 |

接口返回 Promise，失败时抛出异常。open、draft 和 proposeBody 成功后窗口关闭，先保存所需状态。不要依赖这些调用返回后继续执行。单次请求的序列化参数最多 262144 个 UTF-16 代码单元，草稿 JSON 最多 100000 个。API v1 不提供自动覆盖、批量删除、后台服务、网络接口、任意文件访问或修改主窗口 DOM 的能力。

## 发布和信任

只安装可信开发者提供的代码。导入时可查看源码、申请权限和匹配记录数。插件窗口不注入 Node.js 或主应用的 IPC 接口，使用独立临时会话，限制网络请求、弹窗、导航及下载。这些措施不能保证恶意代码无害。用临时工作库调试，避免在来源不明的界面输入机密。模型在对话中可生成无代码扩展，带脚本的包只从本机导入。

扩展和私有状态只在本机按库路径保存，未加密，不参与工作库同步。移除或更新会清空对应扩展的私有状态。导出只包含配置、模板及扩展自身的代码，不会自动包含工作记录或私有状态。分享前检查模板与代码中是否写入样例之外的真实信息。扩展产生的工作记录遵循已有目录同步设置。
