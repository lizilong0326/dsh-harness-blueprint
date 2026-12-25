import { FEATURES } from './knowledge.js'

const LAYERS = ['①', '②', '③', '④', '⑤', '⑥', '⑦']
const TOOL_NAME = /^[a-z][a-z0-9_]*$/

const DEGRADATION = {
  工具失败: ['失败', '不可用', '报错', '出错', '异常'],
  模型幻觉: ['幻觉', '编造', '瞎编', '胡编', '校验'],
  超时: ['超时', 'timeout'],
  越权: ['越权', '未授权', '无权限', '权限不足', '超出权限', '拒绝'],
}

const TEST_UNIT = ['单元测试', '单测', 'unit']
const TEST_BOUNDARY = ['边界', '权限', '安全', '拦截', '越权', '红线']
const RUN_START = ['启动', '运行命令', '一条命令', 'python ', 'npm ', 'pnpm ', 'node ', 'docker', 'dsh']
const RUN_CONFIG = ['.env', 'config', '配置', '环境变量', '密钥', 'deepseek harness']
const NUMBER_RE = /(\d+(?:\.\d+)?)\s*(?:秒|分钟|小时|天|周|次|岁|%|％|页|条|字|ms|MB|KB|GB|元)/g

const COMPONENT_HINTS = {
  s04: ['钩子', 'hook', '拦截', '审计'],
  s05: ['计划', '进度', 'todo', '待办'],
  s06: ['子 agent', '子agent', 'subagent', '子任务'],
  s07: ['按需加载', '技能', '知识库', '检索'],
  s08: ['压缩', '摘要', '截断'],
  s09: ['记忆', '跨会话', '持久化'],
  s10: ['任务', '断点', '续跑'],
  s11: ['后台', '异步'],
  s12: ['定时', 'cron', '调度'],
  s13: ['团队', '并行', 'worktree'],
  s14: ['mcp', '插件'],
  s16: ['工作流', '流水线', '固定流程', '阶段'],
  s17: ['评估', '验收', '完成判断', '评估器'],
}

export const FEATURE_IDS = FEATURES.map((f) => f.id)

/**
 * Mechanical pre-review check for design consistency (zero LLM calls).
 * Returns { errors: string[], warnings: string[] }.
 */
export function checkDesign(elements = {}, design = {}, extract = {}, decisions = [], inputText = '') {
  const errors = []
  const warnings = []
  const tools = Array.isArray(design.tool_list) ? design.tool_list : []
  const names = tools.map((t) => String(t?.name || ''))

  if (tools.length < 3 || tools.length > 8) {
    errors.push(`tool_list 建议 3 到 8 个工具，现在有 ${tools.length} 个`)
  }
  const counts = new Map()
  for (const n of names) {
    counts.set(n, (counts.get(n) || 0) + 1)
    if (!TOOL_NAME.test(n)) {
      errors.push(`工具名 ${JSON.stringify(n)} 不是英文 snake_case`)
    }
  }
  for (const [n, count] of counts.entries()) {
    if (n && count > 1) errors.push(`工具名 ${n} 重复`)
  }
  for (const t of tools) {
    const layer = String(t?.layer || '')
    if (!LAYERS.some((l) => layer.startsWith(l))) {
      errors.push(`工具 ${t?.name || '(未命名)'} 的归属层应为 ①–⑦ 之一，当前为 ${JSON.stringify(layer)}`)
    }
  }

  const degText = (Array.isArray(design.security_and_degradation) ? design.security_and_degradation : []).join(' ').toLowerCase()
  for (const [scene, words] of Object.entries(DEGRADATION)) {
    if (!words.some((w) => degText.includes(w.toLowerCase()))) {
      errors.push(`security_and_degradation 未覆盖「${scene}」场景`)
    }
  }

  const destructive = extract?.features?.destructive_ops?.value === 'yes'
  if (destructive && !tools.some((t) => t?.permission === 'ask' || t?.permission === 'deny')) {
    errors.push('需求涉及破坏性或敏感操作（destructive_ops=yes），但没有任何工具权限设为 ask 或 deny')
  }
  const permText = (Array.isArray(elements?.permissions) ? elements.permissions : []).join(' ')
  if (destructive && !['默认拒绝', '审批', '确认'].some((w) => permText.includes(w))) {
    errors.push('权限要素里应至少有一条「默认拒绝」或「需要审批 / 确认」的规则')
  }

  const testingText = (Array.isArray(design.testing) ? design.testing : []).join(' ').toLowerCase()
  if (testingText) {
    if (!TEST_UNIT.some((w) => testingText.includes(w))) {
      errors.push('testing 需覆盖核心循环与工具分派的单元测试（验收标准「可测试」）')
    }
    if (!TEST_BOUNDARY.some((w) => testingText.includes(w))) {
      errors.push('testing 需覆盖权限与安全边界的测试（验收标准「可测试」）')
    }
  } else {
    warnings.push('建议补充 testing 测试设计（覆盖核心循环单测与权限边界测试）')
  }

  const deployText = String(design.tech_stack_and_deployment || '').toLowerCase()
  if (!RUN_START.some((w) => deployText.includes(w))) {
    warnings.push('tech_stack_and_deployment 建议写明一条命令如何启动（验收标准「可运行」）')
  }
  if (!RUN_CONFIG.some((w) => deployText.includes(w))) {
    warnings.push('tech_stack_and_deployment 建议写明配置与密钥外置方式（如 .env / config / DSH 模型服务）')
  }

  if (inputText) {
    const serialized = JSON.stringify(design)
    const found = new Set()
    for (const m of serialized.matchAll(NUMBER_RE)) {
      const full = m[0]
      const num = m[1]
      const esc = num.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (!new RegExp(`(?<![\\d.])${esc}(?![\\d.])`).test(inputText)) {
        found.add(full)
      }
    }
    if (found.size > 0) {
      const sample = [...found].sort().slice(0, 8).join('、')
      warnings.push(`以下数值在原始输入中未出现：${sample}。若为假设值，请注明「（假设，待确认）」并写入待确认清单`)
    }
  }

  const prompt = String(design.system_prompt || '')
  if (prompt.length < 100 || prompt.length > 400) {
    warnings.push(`system_prompt 建议 100 到 400 字，当前 ${prompt.length} 字`)
  }
  for (const n of names) {
    if (n && !prompt.includes(n)) {
      warnings.push(`system_prompt 未提及工具 ${n}`)
    }
  }
  for (const t of tools) {
    const effect = String(t?.side_effect || '').trim()
    if (t?.permission === 'allow' && effect && !/^(无|没有|只读|none)/i.test(effect)) {
      warnings.push(`工具 ${t.name} 有副作用（${effect}）但权限为 allow，请确认是否需改为 ask`)
    }
  }

  const combined = JSON.stringify({ elements, design }).toLowerCase()
  for (const d of Array.isArray(decisions) ? decisions : []) {
    const hints = COMPONENT_HINTS[d?.id]
    if (d?.decision === '必选' && hints && !hints.some((h) => combined.includes(h.toLowerCase()))) {
      warnings.push(`选型中 ${d.id} ${d.name} 为必选，但架构设计里未体现对应安排`)
    }
  }

  return { errors, warnings }
}
