"use strict";

// Shared by automatic chat skills and the structured research writer. These
// checks describe the reasoning task, never a grant or an output format.
const CHECK_NUMBERS = `先辨认原始量、单位、改善方向、统计单位与分母。区分百分点、相对百分比和指标原值。引用贴在报告值后，另起一句标明自行推算，不给假设或推算挂论文引用。只凭舍入后的输入只能给近似结果。
合并切片前检查是否互斥且完备、权重对应的对象是否一致、指标能否线性汇总。比率看分母权重，分位数不能直接平均。不能识别时明确缺哪个量，给条件式或两个能导致相反结论的情形。不要倒推不存在的精确值、方差或显著性。`;

const DESIGN = `先钉住一个可观察现象，提出一个可被推翻的机制解释和一个同样能解释它的简单替代解释。说明在哪个观测上两者预测不同。若当前对照无法区分，给最小追加对照，不硬作因果判断。
把目标人群、干预、对照、测量窗口、分母和主指标说清。保持相同信息、训练与推理预算，标出唯一应改变的因素。区分总方案收益和单组件归因。先做能推翻假设的低成本诊断，再考虑扩大实验。
区分已确认约束和待定参数。未给定的指标、阈值、样本量、容忍损失、显著性水平不得擅自定值。可用符号表示未知阈值，给出如何确定它。区分支持、反驳与精度不足；护栏失败与机制被推翻是两件事。`;

const SYNTHESIS = `围绕能改变判断的问题划定范围，分清独立工作、同一论文的不同版本和复用同一实验的多份报告。按机制、数据和条件组织证据。同一团队或共用数据不自动等于重复实验，也不能充当独立复现。
先逐篇核实最接近主张的原始证据，再看路线之间哪里一致、哪里冲突、哪里没有共同测量。优先解释能逆转结论的差异。检索命中、链接和题录仅作线索。未提供复现信息时说“当前材料无法确认独立复现”，不要宣称复现次数为零。当前库未覆盖不等于领域空白，不能宣称系统穷尽或首创。`;

const METHODS = [
  {
    id: "audit", name: "核查结论", contexts: ["paper", "pdf", "topic", "direction", "idea", "comparison"],
    shortDesc: "核算数字、分母、因果归因、外推、阈值或检验具体结论，包括接着上一轮改条件重算。讲机制用 deep。",
    protocol: `# 检验一条主张
用一句话先判断成立、需条件、证据不足或被反驳。先找能改变答案的那个前提，别复述全篇。把用户提出的数值当作待核对象，回到本轮表格、脚注、定义或原始摘录。只看到笔记时注明依据层级。
${CHECK_NUMBERS}
若改了条件，沿用仍成立的前提，废弃旧条件及其下游结论。给出最短可复算式、符号含义和量纲，用边界值反查方向。阈值只在模型假设内成立，另说明迁移、成本或不确定性为何影响决策。
若涉及因果，逐项拆出一起改变的变量。问“去掉模块反而更好”时，区分该表均值、抽样波动和其他子群的作用。没有方差时只能描述观察。理论主张先核对量词、前提和保证对象，用最小反例检验是否把局部保证扩大到整个系统。
用户只问一个数字时，保留直接影响它的条件和一行计算即可。`,
  },
  {
    id: "experiment", name: "设计验证", contexts: ["idea", "topic", "paper", "pdf", "direction", "comparison"],
    shortDesc: "在聊天里设计对照、复现、消融或诊断，包括从追问收束为实验。无需检索、无需生成研究文档。",
    protocol: `# 为当前争议找一个有判别力的验证
交付最小实验，先回答要区分什么。回看讨论中最后仍有效的目标和硬约束。用户要求停止询问时直接交付，把未定量留空。
${DESIGN}
复现先定位原实验的数据版本、切分、预处理、采样、评价脚本、随机性和计算量。把缺失项与自行建议分开。优先复现一个关键数字再添加变量。消融先查移除组件是否同时节省了预算，必要时给等预算替代。线上测试说明分流单位与串扰风险，离线同样本比较优先做配对差异，相关样本按独立单位汇总。没有实际执行就不能报告结果。
结尾给出会让你放弃原解释的观察。短答优先写对照、预测差异和停止条件。不要自行启动研究或生成文件。`,
  },
  {
    id: "synthesis", name: "梳理证据", contexts: ["topic", "direction", "comparison"],
    shortDesc: "从已给资料整理方向、综合多篇论文、解释矛盾与空白。只做现有证据分析，不启动新调研。",
    protocol: `# 从多篇材料形成判断
先答当前证据允许的最窄结论，交代实际覆盖的范围与关键遗漏。按用户的研究决策选两三个能区分路线的维度。少于两篇有效工作时只回答单篇能支持的部分。
${SYNTHESIS}
每条路线用一个代表性结果说明适用条件，主动找一条会限制它的证据。给每篇自己的引用，不用段末混合引用掩盖来源差异。不能把不同评测下的分数当成同一排行榜。
回到用户关心的条件，说明哪项选择有直接证据，哪项只是工作假设。给一个能改变当前判断的验证或最值得补读的具体证据。无需列出全部文献。`,
  },
];

// Explicit opt-outs constrain the available tools, not just the model's reply.
const optOut = String.raw`(?:不(?:要|用|必|需要)?|别|无需|禁止|停止|取消|暂停)\s*(?:再|去|先|帮我|自动|继续)*\s*(?:启动|开启|进行|发起|做|进入|开始)?\s*(?:深度|新的?|跨论文|本地)?`;
const optOutEn = String.raw`\b(?:do not|don['’]t|no|without|stop|cancel)\s+(?:(?:start|launch|run|starting|a|deep|new|the|local)\s+)*`;
const noSearch = new RegExp(`${optOut}(?:检索|搜|查(?:阅|找)?(?:我的|本地|其他)?(?:库|知识库|论文|文献|资料))|${optOutEn}search(?:ing)?\\b`, "i");
const noResearch = new RegExp(`${optOut}(?:调研|研究任务)|${optOutEn}research\\b`, "i");

function declinesLibrarySearch(question) {
  return /(?:只|仅)(?:想聊聊|在聊天里讨论|用现有资料|看当前笔记)/.test(question) || noSearch.test(question);
}

function declinesResearch(question) {
  return declinesLibrarySearch(question) || noResearch.test(question);
}

module.exports = { METHODS, CHECK_NUMBERS, DESIGN, SYNTHESIS, declinesResearch, declinesLibrarySearch };
