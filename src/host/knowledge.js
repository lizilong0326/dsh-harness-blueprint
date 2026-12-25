import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const ASSETS_DIR = join(PACKAGE_ROOT, 'assets')
export const PROMPTS_DIR = join(ASSETS_DIR, 'prompts')
export const COMPONENTS_DIR = join(ASSETS_DIR, 'components')

const promptCache = new Map()

export function loadPrompt(name) {
  if (!promptCache.has(name)) {
    const text = readFileSync(join(PROMPTS_DIR, `${name}.md`), 'utf8')
    promptCache.set(name, text)
  }
  return promptCache.get(name)
}

/**
 * Python str.format-compatible single-pass replacement:
 * - `{{` -> `{`, `}}` -> `}`
 * - `{key}` -> vars[key] (never recursively re-scanned, so JSON values containing braces are safe)
 */
export function formatTemplate(template, vars) {
  return template.replace(/\{\{|\}\}|\{([a-zA-Z0-9_]+)\}/g, (match, key) => {
    if (match === '{{') return '{'
    if (match === '}}') return '}'
    return Object.hasOwn(vars, key) ? String(vars[key]) : match
  })
}

export const FIVE_ELEMENTS = {
  tools: '工具：交付物需要什么外部动作（查询、写入、调用、发送）',
  knowledge: '知识：领域专长从哪来（文档、schema、业务规则）',
  observation: '观察：如何确认动作产生了预期效果（日志、diff、状态）',
  action: '行动：动作以什么形式执行（API、CLI、UI、消息）',
  permissions: '权限：哪些动作需要审批，哪些数据不能碰',
}

export const FACT_KEYS = {
  goal: '目标：产品要完成什么？可量化的成功标准是什么？',
  users: '用户：谁在用？人机比？同步还是异步？',
  core_loop: '核心闭环：一次完整的「输入 → Agent 行为 → 交付物」',
  deliverable: '交付物：代码、文档、决策、操作，还是别的？',
  boundaries: '边界：明确不能做什么？',
  constraints: '约束：时延、并发、合规、成本、可用模型',
}

export const EIGHT_QUESTIONS = [
  '要达成什么？一句话说清产品目标，以及怎样算做成。',
  '给谁用？目标用户、使用频率、同步还是异步交互。',
  '一次完整交付长什么样？从用户输入到交付物的完整闭环。',
  '需要什么外部动作？必须调用的系统、API、数据源。',
  '领域知识在哪？模型必须知道的规则、文档、schema。',
  '什么绝对不能做？安全红线、数据边界、合规约束。',
  '失败怎么办？工具失败、模型幻觉、超时、越权时的降级策略。',
  '怎么算成功？可度量的指标（完成率、时延、成本、准确率）。',
]

export const FEATURE_VALUES = ['yes', 'no', 'later', 'unknown']

export const FEATURES = [
  { id: 'destructive_ops', question: '是否涉及破坏性或敏感操作（删除、写入外部系统、支付、发送消息、隐私数据）？', component: 's03' },
  { id: 'audit_needed', question: '是否需要审计、拦截、埋点、合规记录？', component: 's04' },
  { id: 'multi_step', question: '单次交付是否多步骤、需要跟踪进度？', component: 's05' },
  { id: 'context_heavy', question: '是否会出现上下文爆炸的子任务，或可并行的探索型子任务？', component: 's06' },
  { id: 'large_knowledge', question: '领域知识库是否庞大、需要按需加载？', component: 's07' },
  { id: 'long_sessions', question: '会话是否很长、工具输出或日志量是否很大？', component: 's08' },
  { id: 'cross_session_memory', question: '是否需要跨会话记住用户偏好、决策、历史？', component: 's09' },
  { id: 'persistent_goals', question: '目标是否需要持久化、支持断点续跑？', component: 's10' },
  { id: 'slow_operations', question: '是否有耗时几分钟以上的慢操作需要不阻塞主流程？', component: 's11' },
  { id: 'scheduled', question: '是否需要定时自动触发？', component: 's12' },
  { id: 'parallel_isolated', question: '是否需要多任务并行且各自隔离工作区（多 Agent 团队）？', component: 's13' },
  { id: 'external_ecosystem', question: '是否需要接入外部工具生态（MCP、第三方插件）？', component: 's14' },
  { id: 'fixed_orchestration', question: '编排形态是否固定、适合写死成工作流？', component: 's16' },
  { id: 'auto_completion', question: '是否需要自动判断「何时算完成」（独立评估器）？', component: 's17' },
]

export const FEATURE_BY_ID = Object.fromEntries(FEATURES.map((f) => [f.id, f]))

export const COMPONENTS = [
  {
    id: 's01', name: 'Agent Loop', domain: '行动域', folder: 's01_agent_loop',
    one_liner: '最小可运行闭环', when: '一切基础：循环 + 工具',
    production_points: '重试、超时、token 上限、stop_reason 完整处理',
    readme: 's01_agent_loop/README.md', code: 's01_agent_loop/code.py',
    dshPackages: ['@deepseek-ai/dsh-agent-loop', '@deepseek-ai/dsh-llm-retry'],
    signals: [/tool_use/i, /tool_calls/i, /messages\.create/i, /chat\.completions/i, /function_call/i, /agent_loop/i, /while\s+True/i],
    always: true,
  },
  {
    id: 's02', name: '工具系统', domain: '行动域', folder: 's02_tool_use',
    one_liner: '循环不变，工具可增', when: '需要调用外部系统/API/数据源',
    production_points: 'JSON schema 严格、参数校验、错误回传格式统一',
    readme: 's02_tool_use/README.md', code: 's02_tool_use/code.py',
    dshPackages: ['@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-tool-fs', '@deepseek-ai/dsh-tool-bash'],
    signals: [/input_schema/i, /TOOL_HANDLERS/i, /"parameters"\s*:/i, /def run_\w+\(/i, /@tool/i, /tools\s*=\s*\[/i],
    always: true,
  },
  {
    id: 's03', name: '权限系统', domain: '约束域', folder: 's03_permission',
    one_liner: '先划边界，再给自由', when: '涉及破坏性/敏感操作',
    production_points: '白名单/黑名单、破坏性操作二次确认、审计日志、默认拒绝',
    readme: 's03_permission/README.md', code: 's03_permission/code.py',
    dshPackages: ['@deepseek-ai/dsh-authorization', '@deepseek-ai/dsh-user-approval', '@deepseek-ai/dsh-permission-presets'],
    signals: [/permission/i, /DENY_LIST/i, /allow.?list/i, /deny/i, /check_permission/i, /is_relative_to/i, /safe_path/i],
    always: false,
  },
  {
    id: 's04', name: '钩子系统', domain: '约束域', folder: 's04_hooks',
    one_liner: '挂循环上，不写循环里', when: '需要审计、拦截、埋点',
    production_points: 'PreToolUse 可阻断、PostToolUse 可观察、异常不影响主循环',
    readme: 's04_hooks/README.md', code: 's04_hooks/code.py',
    dshPackages: ['@deepseek-ai/dsh-tools (guard/pre-execute)', '@deepseek-ai/dsh-session-telemetry'],
    signals: [/PreToolUse/i, /PostToolUse/i, /register_hook/i, /trigger_hooks/i, /\bhooks?\b/i, /middleware/i, /interceptor/i],
    always: false,
  },
  {
    id: 's05', name: '任务规划', domain: '认知域', folder: 's05_todo_write',
    one_liner: '先计划后执行', when: '多步骤、需跟踪进度',
    production_points: '计划持久化、状态流转、进度可查询',
    readme: 's05_todo_write/README.md', code: 's05_todo_write/code.py',
    dshPackages: ['@deepseek-ai/dsh-tool-todo', '@deepseek-ai/dsh-plan-mode'],
    signals: [/todo_write/i, /TodoManager/i, /\btodos?\b/i, /plan(?:ning)?_step/i, /checklist/i],
    always: false,
  },
  {
    id: 's06', name: '子 Agent', domain: '上下文域', folder: 's06_subagent',
    one_liner: '全新消息列表，隔离噪声', when: '上下文会爆、任务可并行',
    production_points: '独立消息列表、最终文本回传、超时回收',
    readme: 's06_subagent/README.md', code: 's06_subagent/code.py',
    dshPackages: ['@deepseek-ai/dsh-subagent', '@deepseek-ai/dsh-tool-subagent'],
    signals: [/subagent/i, /sub_agent/i, /spawn_subagent/i, /run_subagent/i, /delegate/i, /child_agent/i],
    always: false,
  },
  {
    id: 's07', name: '技能加载', domain: '认知域', folder: 's07_skill_loading',
    one_liner: '用到时再加载', when: '领域知识库庞大',
    production_points: '目录先行、按需展开、版本管理',
    readme: 's07_skill_loading/README.md', code: 's07_skill_loading/code.py',
    dshPackages: ['@deepseek-ai/dsh-skill', '@deepseek-ai/dsh-tool-skill'],
    signals: [/SKILL\.md/i, /load_skill/i, /SkillLoader/i, /skills_dir/i, /knowledge_base/i, /\brag\b/i, /retriev/i],
    always: false,
  },
  {
    id: 's08', name: '上下文压缩', domain: '上下文域', folder: 's08_context_compact',
    one_liner: '长上下文腾空间', when: '长会话、日志量大',
    production_points: '分层压缩、先裁工具结果再摘要历史、保留权威指令',
    readme: 's08_context_compact/README.md', code: 's08_context_compact/code.py',
    dshPackages: ['@deepseek-ai/dsh-compaction-basic', '@deepseek-ai/dsh-compaction-tool-result-pruner'],
    signals: [/compact/i, /summariz/i, /truncat/i, /context_window/i, /micro_compact/i, /prompt_too_long/i],
    always: false,
  },
  {
    id: 's09', name: '记忆系统', domain: '认知域', folder: 's09_memory',
    one_liner: '记住该记的，忘掉该忘的', when: '需跨会话记住偏好/决策',
    production_points: '筛选→提取→整合三子系统、持久化 + 检索、冲突时用户指令优先',
    readme: 's09_memory/README.md', code: 's09_memory/code.py',
    dshPackages: ['@deepseek-ai/dsh-storage-domain', '@deepseek-ai/dsh-session-query-sqlite'],
    signals: [/MEMORY\.md/i, /\.memory/i, /memor(?:y|ies)/i, /remember/i, /consolidate/i],
    always: false,
  },
  {
    id: 's10', name: '任务系统', domain: '协作域', folder: 's10_task_system',
    one_liner: '大目标拆小任务，持久化', when: '目标需持久化、断点续跑',
    production_points: '文件持久化、依赖图、原子状态变更、并发锁',
    readme: 's10_task_system/README.md', code: 's10_task_system/code.py',
    dshPackages: ['@deepseek-ai/dsh-session-persistence-jsonl', '@deepseek-ai/dsh-storage-domain'],
    signals: [/TaskStore/i, /blockedBy/i, /\.tasks\//i, /claim_task/i, /complete_task/i, /task_graph/i],
    always: false,
  },
  {
    id: 's11', name: '后台任务', domain: '协作域', folder: 's11_background_tasks',
    one_liner: '慢操作丢后台', when: '有慢操作需不阻塞',
    production_points: '线程池、完成通知注入、超时与清理',
    readme: 's11_background_tasks/README.md', code: 's11_background_tasks/code.py',
    dshPackages: ['@deepseek-ai/dsh-jobs', '@deepseek-ai/dsh-tool-jobs'],
    signals: [/run_in_background/i, /BackgroundManager/i, /threading\.Thread/i, /task_notification/i, /asyncio\.create_task/i, /celery/i, /queue/i],
    always: false,
  },
  {
    id: 's12', name: '定时调度', domain: '协作域', folder: 's12_cron_scheduler',
    one_liner: '到点自动触发', when: '需定时自治触发',
    production_points: '持久化调度、幂等、会话级作用域',
    readme: 's12_cron_scheduler/README.md', code: 's12_cron_scheduler/code.py',
    dshPackages: ['@deepseek-ai/dsh-schedule', '@deepseek-ai/dsh-tool-schedule'],
    signals: [/\bcron\b/i, /schedule/i, /scheduled_tasks/i, /apscheduler/i, /every\s+\d+/i, /interval/i],
    always: false,
  },
  {
    id: 's13', name: 'Agent 团队', domain: '协作域', folder: 's13_agent_teams',
    one_liner: '队友分工协作', when: '多任务并行、需隔离工作区',
    production_points: '原子认领、任务绑定 worktree、异步邮箱、类型化协议、关停流程',
    readme: 's13_agent_teams/README.md', code: 's13_agent_teams/code.py',
    dshPackages: ['@deepseek-ai/dsh-agent-team', '@deepseek-ai/dsh-tool-agent-team'],
    signals: [/teammate/i, /worktree/i, /MessageBus/i, /\.mailboxes/i, /spawn_teammate/i, /crew/i, /swarm/i],
    always: false,
  },
  {
    id: 's14', name: 'MCP 插件', domain: '行动域', folder: 's14_mcp_plugin',
    one_liner: '外部工具接入同一工具池', when: '需接入外部工具生态',
    production_points: '工具发现、mcp__server__tool 命名空间、连接失败降级',
    readme: 's14_mcp_plugin/README.md', code: 's14_mcp_plugin/code.py',
    dshPackages: ['@deepseek-ai/dsh-mcp-client', '@deepseek-ai/dsh-mcp-resources'],
    signals: [/\bmcp\b/i, /mcp__/i, /MCPClient/i, /connect_mcp/i, /tools\/list/i, /tools\/call/i, /plugin/i],
    always: false,
  },
  {
    id: 's15', name: '集成 Harness', domain: '编排域', folder: 's15_integrated_harness',
    one_liner: '多机制归一循环', when: '上述机制需协同（选了 3 个以上可选组件）',
    production_points: '单一循环、动态重建系统提示词、共享客户端、跨模块状态协调',
    readme: 's15_integrated_harness/README.md', code: 's15_integrated_harness/code.py',
    dshPackages: ['@deepseek-ai/dsh-agent', '@deepseek-ai/dsh-base'],
    signals: [/assemble_system_prompt/i, /assemble_tool_pool/i, /integrated/i, /harness/i],
    always: false,
  },
  {
    id: 's16', name: '工作流运行时', domain: '编排域', folder: 's16_workflow_runtime',
    one_liner: '编排形状固定就写进代码', when: '编排形态固定',
    production_points: '脚本拥有编排、生命周期事件、journal 断点续跑',
    readme: 's16_workflow_runtime/README.md', code: 's16_workflow_runtime/code.py',
    dshPackages: ['@deepseek-ai/dsh-workflow-ptc', '@deepseek-ai/dsh-tool-workflow'],
    signals: [/workflow/i, /journal/i, /pipeline\(/i, /WorkflowRunner/i, /langgraph/i, /state_machine/i, /\bdag\b/i],
    always: false,
  },
  {
    id: 's17', name: '目标闭环', domain: '认知域', folder: 's17_goal_loop',
    one_liner: '目标决定循环何时停止', when: '需自动判断「何时算完成」',
    production_points: '独立评估器、目标不可能/失败/超限时交还控制权',
    readme: 's17_goal_loop/README.md', code: 's17_goal_loop/code.py',
    dshPackages: ['@deepseek-ai/dsh-goal', '@deepseek-ai/dsh-tool-goal'],
    signals: [/goal/i, /evaluator/i, /judge/i, /acceptance/i, /verify_done/i, /is_complete/i, /stop_hook/i],
    always: false,
  },
]

export const COMPONENT_BY_ID = Object.fromEntries(COMPONENTS.map((c) => [c.id, c]))

export function publicComponents() {
  return COMPONENTS.map(({ signals: _signals, ...rest }) => rest)
}

export const ACCEPTANCE = {
  runnable: ['可运行', '一条命令能起，配置与密钥外置（.env / config）'],
  fault_tolerant: ['可容错', '工具失败、模型幻觉、超时、越权都有明确降级路径'],
  observable: ['可观测', '有日志、有指标、有轨迹数据'],
  testable: ['可测试', '核心循环与工具分派有单测，权限与安全有边界测试'],
  deployable: ['可部署', '有明确的部署形态（单进程 / 服务 / 团队）与启动文档'],
  measurable: ['可度量', '有对齐 PRD 的成功指标，并能采集'],
}

export const LAYERS = [
  ['①', '交互层', '谁在用、怎么用？', 'CLI / Web / App / API；同步或异步；人机比'],
  ['②', '产品层', '产品外壳是什么？', '会话管理、请求路由、业务逻辑'],
  ['③', 'Agent 编排层', 'Harness 如何运转？', 'loop、工具分发、hooks、权限、记忆、任务、技能、压缩、子 agent / 团队、目标闭环'],
  ['④', '模型层', '智能从哪来？', '主模型、辅助模型、路由、fallback、成本'],
  ['⑤', '能力集成层', '如何触达外部世界？', '内部工具、MCP server、知识库、第三方 API'],
  ['⑥', '数据层', '什么需要持久化？', '记忆、任务、会话历史、轨迹数据、日志指标'],
  ['⑦', '基础设施层', '如何部署运行？', '单进程 / 服务 / 团队、沙箱、队列、调度、监控'],
]

/**
 * Full pipeline node catalog for the real-time folder/module progress bar.
 * Maps honestly to synced prompts, engine modules, and output artifacts.
 */
export const PIPELINE_CATALOG = [
  {
    id: 'scanner',
    label: '盘点项目',
    folder: 'scanner',
    sourcePath: 'src/host/scanner.js (只读扫描)',
    artifactPath: 'inventory.json',
    summary: '只读遍历目标项目目录，统计文件与依赖，并用正则扫描 17 个组件信号与 6 条验收线索（不调模型）。',
    skipReason: '仅已有项目体检使用，本次正向蓝图推导跳过。',
    conditional: false,
  },
  {
    id: 'infer',
    label: '反推意图',
    folder: 'infer.md',
    sourcePath: 'assets/prompts/infer.md',
    artifactPath: 'stages/infer.json',
    summary: '结合项目 README、目录树与扫描线索，反推该项目想解决什么问题以及应该具备哪些特征。',
    skipReason: '仅已有项目体检使用，本次正向蓝图推导跳过。',
    conditional: false,
  },
  {
    id: 'extract',
    label: '需求拆解',
    folder: 'extract.md',
    sourcePath: 'assets/prompts/extract.md',
    artifactPath: 'stages/extract.json',
    summary: '从输入的点子或 PRD 中抽取 6 项硬事实、14 项特征判断与待确认问题，绝不脑补。',
    skipReason: '本次项目体检未附带对照 PRD，跳过需求拆解。',
    conditional: false,
  },
  {
    id: 'extract_vote',
    label: '严谨多数决',
    folder: 'vote',
    sourcePath: 'src/host/vote.js (3 票复核)',
    artifactPath: 'stages/extract_vote.json',
    summary: '严谨模式下对关键需求特征追加 2 次独立复核，以多数决减少能力选型波动。',
    skipReason: '仅在开启严谨模式且预算充足时触发。',
    conditional: true,
  },
  {
    id: 'stability',
    label: '选型稳定保护',
    folder: 'stability',
    sourcePath: 'src/host/stability.js',
    artifactPath: 'stages/stability.json',
    summary: '深化升版时对比上一版需求变化，保留未受影响的能力判断，防止改一处把旧选型抖散。',
    skipReason: '仅在基于历史版本升版时按需触发。',
    conditional: true,
  },
  {
    id: 'model',
    label: '领域建模',
    folder: 'model.md',
    sourcePath: 'assets/prompts/model.md',
    artifactPath: 'stages/model.json',
    summary: '将提取出的需求事实映射到五要素：工具、知识、观察、行动与权限边界。',
    skipReason: '仅正向方案推导使用，本次项目体检跳过。',
    conditional: false,
  },
  {
    id: 'rules',
    label: '组件选型',
    folder: 'rules',
    sourcePath: 'src/host/rules.js (确定性规则)',
    artifactPath: 'stages/select.json',
    summary: '按纯代码映射表从 s01–s17 中逐项判定「必选 / 二期 / 待确认 / 放弃」（不调模型，完全可复现）。',
    skipReason: '本次跳过。',
    conditional: false,
  },
  {
    id: 'design',
    label: '架构设计',
    folder: 'design.md',
    sourcePath: 'assets/prompts/design.md',
    artifactPath: 'stages/design.json',
    summary: '基于事实、五要素与已选组件，产出工具清单、系统提示词草案、记忆策略、安全降级与可观测性设计。',
    skipReason: '仅正向方案推导使用，本次项目体检跳过。',
    conditional: false,
  },
  {
    id: 'review',
    label: '独立审稿',
    folder: 'review.md',
    sourcePath: 'assets/prompts/review.md',
    artifactPath: 'stages/review.json',
    summary: '以独立审稿人视角核查无编造、六条验收、工具一致性与安全降级覆盖度并打分。',
    skipReason: '仅正向方案推导使用，本次项目体检跳过。',
    conditional: false,
  },
  {
    id: 'design_retry',
    label: '架构重写',
    folder: 'design v2',
    sourcePath: 'assets/prompts/design.md',
    artifactPath: 'stages/design_retry.json',
    summary: '首轮审稿未通过时触发，携带审稿问题清单逐条修正架构设计。',
    skipReason: '仅在独立审稿未通过时动态触发。',
    conditional: true,
  },
  {
    id: 'review_retry',
    label: '独立复审',
    folder: 'review v2',
    sourcePath: 'assets/prompts/review.md',
    artifactPath: 'stages/review_retry.json',
    summary: '对修订后的第二版架构设计再次进行独立审稿复核。',
    skipReason: '仅在触发架构重写后动态执行。',
    conditional: true,
  },
  {
    id: 'audit_review',
    label: '差距复核',
    folder: 'audit_rev',
    sourcePath: 'assets/prompts/audit_review.md',
    artifactPath: 'stages/audit_review.json',
    summary: '对照代码扫描证据复核每条 P0/P1/P2 差距结论，检查是否存在误判为缺失的情况。',
    skipReason: '仅已有项目体检使用，本次正向蓝图推导跳过。',
    conditional: false,
  },
  {
    id: 'render',
    label: '渲染交付',
    folder: 'out/*.md',
    sourcePath: 'src/host/render.js',
    artifactPath: '方案.md / 差距报告.md',
    summary: '由代码生成 7 层 Mermaid 架构图与最终 Markdown 文档，并写入结构化 JSON 产物。',
    skipReason: '本次跳过。',
    conditional: false,
  },
]

export const STAGE_META_BY_ID = Object.fromEntries(PIPELINE_CATALOG.map((s) => [s.id, s]))

export function createInitialTrace(kind, hasPrd = false, { speedMode = 'standard' } = {}) {
  const isAudit = kind === 'audit'
  const isFastPlan = !isAudit && speedMode === 'fast'
  const includedSet = isAudit
    ? new Set(['scanner', 'infer', ...(hasPrd ? ['extract'] : []), 'rules', 'audit_review', 'render'])
    : isFastPlan
      ? new Set(['extract', 'rules', 'design', 'render'])
      : new Set(['extract', 'model', 'rules', 'design', 'review', 'render'])

  return PIPELINE_CATALOG
    .filter((item) => (!item.conditional || !isAudit))
    .map((item) => {
      const included = includedSet.has(item.id)
      let artifactPath = item.artifactPath
      let summary = item.summary
      let label = item.label
      let folder = item.folder
      let sourcePath = item.sourcePath
      let skipReason = item.skipReason
      if (item.id === 'extract' && isAudit) {
        label = '拆解 PRD'
        summary = '拆解你附带的对照 PRD，以其需求特征作为组件「应有」的判定基准。'
      } else if (item.id === 'extract' && isFastPlan) {
        label = '拆解与建模'
        folder = 'extract_model.md'
        sourcePath = 'assets/prompts/extract_model.md'
        artifactPath = 'stages/extract.json · stages/model.json'
        summary = '快速初稿模式：一次调用完成 6 项硬事实、14 项特征判断与五要素领域建模。'
      } else if (item.id === 'model' && isFastPlan) {
        skipReason = '快速初稿模式已与「需求拆解」合并为一次调用，省去一轮等待。'
      } else if (item.id === 'review' && isFastPlan) {
        skipReason = '快速初稿模式跳过独立审稿与重写，仅执行本地机械自检；需严审可切「标准」或「深度精审」。'
      }
      if (item.id === 'render') {
        artifactPath = isAudit ? '差距报告.md · 本该有的PRD.md · audit.json' : '方案.md · plan.json'
      }
      return {
        id: item.id,
        label,
        folder,
        sourcePath,
        artifactPath,
        summary,
        skipReason,
        conditional: item.conditional,
        included,
        status: item.conditional ? 'conditional' : (included ? 'planned' : 'skipped'),
        cached: false,
        durationMs: null,
        tokens: null,
        detail: '',
        startedAt: null,
        finishedAt: null,
      }
    })
}
