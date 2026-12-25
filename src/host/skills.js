import { ASSETS_DIR, COMPONENTS, COMPONENTS_DIR } from './knowledge.js'

const BLUEPRINT_ENGINE_CONTENT = `# Harness Blueprint 引擎（DSH 原生集成）

本插件直接内置在 DeepSeek Harness 中，通过原生工具共享工作台数据与当前 DSH 模型，无需额外 Python 环境或独立 API Key。

## 工具分工
- \`blueprint_plan\`：正向推导（点子 / PRD → \`方案.md\` + \`plan.json\`）。
- \`blueprint_audit\`：反向审计（本机项目目录 → \`差距报告.md\` + \`本该有的PRD.md\` + \`audit.json\`），只读不改代码。
- \`blueprint_manage\`：列举/查看/追问修订/续跑/停止蓝图任务，或读取 \`s01–s17\` 组件文档。

## 使用纪律
1. 先判断用户需求是否真的适合做成 Agent（普通静态表单或纯固定规则脚本无需强上 Agent 架构）。
2. 若用户只是泛聊架构，直接按 \`harness-components\` 回答，无需启动整套管线。
3. 真实运行会消耗当前 DSH 默认模型（或工作台指定模型），首次验证或只想看流程时可先设 \`mock: true\`。
4. 引擎负责 Step 1–4「推导与成文」，Step 5「代码落地」在用户确认 \`方案.md\` 及其待确认清单后，由 DSH 原生工具（\`fs\` / \`bash\` / \`subagent\` 等）执行。
5. 涉及组件选型时，优先复用 DSH 底座原生插件包，不重复造轮子。
`

function buildComponentsIndex() {
  const rows = COMPONENTS.map(
    (c) => `| ${c.id} | ${c.name} | ${c.domain} | ${c.one_liner} | ${c.dshPackages.join(' / ')} |`,
  ).join('\n')
  return `# Harness 17 组件索引（含 DSH 0.3 原生对照）

默认最小集：\`s01 + s02\`（涉及敏感或破坏性操作时必加 \`s03\`）。其余按痛点选用，不为完整而选。
如需查看单个组件详细设计，请调用 \`blueprint_manage(action: "component", componentId: "sNN")\`，不要一次全读。

| ID | 名称 | 域 | 一句话定位 | DSH 0.3 原生包参考 |
|---|---|---|---|---|
${rows}

参考实现目录：\`${COMPONENTS_DIR}\`
`
}

export function registerBlueprintSkills(skills) {
  if (typeof skills?.register !== 'function') return () => {}
  const disposers = []
  const items = [
    {
      name: 'blueprint-engine',
      description: 'Harness Blueprint 推导引擎：把点子/PRD 推导为 7 层 Agent 产品方案（方案.md），或只读审计已有项目生成差距报告（差距报告.md）。',
      whenToUse: '当用户说“从想法出个 Agent 方案”“这份 PRD 怎么落地”“帮我设计这个 AI 产品”“审计这个项目缺哪些 Harness 组件”时使用。',
      source: 'bundled',
      provider: 'dsh-harness-blueprint',
      content: BLUEPRINT_ENGINE_CONTENT,
      invocation: { modelInvocable: true, userInvocable: true },
      resourceBase: { kind: 'directory', path: ASSETS_DIR },
    },
    {
      name: 'harness-components',
      description: '17 个生产级 Agent Harness 组件（s01–s17）索引及 DeepSeek Harness 0.3 原生包对照表。',
      whenToUse: '当用户问“这个 Agent 该怎么搭”“缺哪一层”“要不要上 subagent/记忆/定时/工作流/权限”或评审 Agent 架构时使用。',
      source: 'bundled',
      provider: 'dsh-harness-blueprint',
      content: buildComponentsIndex(),
      invocation: { modelInvocable: true, userInvocable: true },
      resourceBase: { kind: 'directory', path: COMPONENTS_DIR },
    },
  ]

  for (const item of items) {
    try {
      const off = skills.register(item)
      if (typeof off === 'function') disposers.push(off)
    } catch {
      // ignore if another layer already registered the exact same name
    }
  }

  return () => {
    for (const off of disposers.splice(0)) {
      try { off() } catch { /* ignore */ }
    }
  }
}
