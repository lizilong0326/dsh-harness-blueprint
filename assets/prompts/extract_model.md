# 阶段：需求拆解与领域建模（快速初稿合并阶段）

从下面的输入（一个点子、一段描述、或一份不完整的 PRD）里一次性完成：
1. 提取 6 个维度的硬事实，并判断 14 项特征问题；
2. 列出需要向用户确认的问题；
3. 将已提取的需求事实直接映射到 Harness 五要素。

## 一、要提取的六个维度（facts）
{fact_keys}

每个维度输出 {{"value": 结论, "status": "明确" 或 "待确认", "source": 输入原文的引用或空字符串}}。
输入里没有的，value 写最保守推断或空字符串，status 必须是「待确认」。

## 二、特征问题（features，决定选用哪些组件）
{features}

每个特征输出 {{"value": "yes" | "no" | "later" | "unknown", "evidence": 一句话依据}}。
features 的键必须是上面列出的 feature_id（如 destructive_ops），**不要用组件编号（如 s03）作键**，14 个特征一个都不能少。
- yes：输入明确需要，或产品闭环里必然包含
- later：输入里有「未来 / 二期 / 以后再做」等原文依据；没有原文依据不要写 later
- no：输入已写明产品闭环，且该特征明显无关
- unknown：仅在输入信息不足、确实无法判断时使用

## 三、待确认清单（unknowns）
对照下面 8 个问题，输入没有回答的，写成向用户提问的句子放进 unknowns：
{questions}

## 四、Harness 五要素映射（elements）
{elements}

要求：
- 每个要素给 2 到 5 条，每条一句话，具体到「什么系统 / 什么数据 / 什么动作」。
- 事实里没有依据的条目不要写；宁可少写。
- permissions 至少包含一条「默认拒绝」或「需要审批」规则，除非事实明确说没有任何敏感操作。

## 输出 JSON 结构
{{
  "title": "产品名或一句话定位",
  "one_liner": "一句话说清：给谁用、解决什么痛点、得到什么",
  "facts": {{"goal": {{...}}, "users": {{...}}, "core_loop": {{...}}, "deliverable": {{...}}, "boundaries": {{...}}, "constraints": {{...}}}},
  "features": {{"<feature_id>": {{"value": "...", "evidence": "..."}}, ...}},
  "unknowns": ["...", "..."],
  "elements": {{"tools": ["..."], "knowledge": ["..."], "observation": ["..."], "action": ["..."], "permissions": ["..."]}}
}}

## 输入
<input>
{input}
</input>
