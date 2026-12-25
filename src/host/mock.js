import { exampleSpecs } from './example-specs.js'
import { FEATURES } from './knowledge.js'

const FEATURE_KEYWORDS = {
  destructive_ops: ['删除', '写入', '修改', '发送', '支付', '退款', '部署', '隐私', '照片', '敏感', 'delete', 'deploy', 'refund', 'privacy', 'photo'],
  audit_needed: ['审计', '审核', '拦截', '埋点', '合规', 'audit', 'compliance'],
  multi_step: ['多步', '步骤', '进度', '阶段', '分幕', 'multi-step', '计划'],
  context_heavy: ['并行', '大量文件', '长文档', '论文', '30 页', '30页', '探索', 'parallel', 'explore', '代码库'],
  large_knowledge: ['知识库', '规范', '术语', '文档库', '领域知识', '规则库', '范式', 'glossary'],
  long_sessions: ['长会话', '长时间', '大量日志', '长对话', 'long session'],
  cross_session_memory: ['记住', '偏好', '跨会话', '个性化', '历史记录', '积累', 'remember', 'preference'],
  persistent_goals: ['断点', '续跑', '持久化', '长期目标', 'resume'],
  slow_operations: ['几分钟', '耗时', '异步', '后台', '慢操作', 'background'],
  scheduled: ['定时', '每天', '每周', '每小时', '每晚', 'cron', 'daily', 'weekly', 'nightly'],
  parallel_isolated: ['团队', '多 agent', '多个 agent', '多agent', 'worktree', '多人协作', 'swarm'],
  external_ecosystem: ['mcp', '第三方工具', '插件', 'plugin', '工具生态'],
  fixed_orchestration: ['固定流程', '固定顺序', '固定编排', 'fixed pipeline'],
  auto_completion: ['自动判断', '算不算合格', '验收', '达标', '是否完成', 'quality gate', '评估器'],
}

const LATER_MARKERS = ['二期', '以后', '未来', '后续', 'later', 'phase 2', 'v2']

function guessFeatures(text) {
  const result = {}
  const low = text.toLowerCase()
  for (const feat of FEATURES) {
    const hits = (FEATURE_KEYWORDS[feat.id] || []).filter((w) => low.includes(w.toLowerCase()))
    if (!hits.length) {
      result[feat.id] = { value: 'unknown', evidence: '输入未提及' }
      continue
    }
    let value = 'yes'
    for (const h of hits) {
      const idx = low.indexOf(h.toLowerCase())
      const win = low.slice(Math.max(0, idx - 40), idx + 40)
      if (LATER_MARKERS.some((m) => win.includes(m))) {
        value = 'later'
        break
      }
    }
    result[feat.id] = { value, evidence: `关键词命中：${hits.slice(0, 3).join('、')}` }
  }
  return result
}

// A revision contains the original input followed by one JSON block per round.
// Only use what the user actually typed. Unanswered questions often mention
// every possible feature and must not be counted as requested capabilities.
function readUserText(value) {
  const [original, ...rounds] = value.split(/\r?\n\r?\n## 用户补充确认（第 \d+ 版）\r?\n/)
  const pieces = [original]
  for (const round of rounds) {
    let data
    try { data = JSON.parse(round) } catch { /* ordinary Markdown */ }
    const answers = data?.['逐条回答']
    const notes = data?.['用户统一回复与修改要求']
    if (!Array.isArray(answers) || typeof notes !== 'string') {
      pieces.push(round)
      continue
    }
    for (const item of answers) {
      if (typeof item?.answer === 'string') pieces.push(item.answer)
    }
    if (notes) pieces.push(notes)
  }
  return { original: original.trim(), text: pieces.join('\n') }
}

function firstLine(text) {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^#+/, '').trim()
    if (line) return line.slice(0, 60)
  }
  return '未命名产品'
}

function fact(text, keys) {
  for (const line of text.split(/\r?\n/)) {
    if (keys.some((k) => line.includes(k))) {
      const value = line.replace(/^[\s|#*-]+/, '').trim()
      return { value: value.slice(0, 200), status: '明确', source: value.slice(0, 80) }
    }
  }
  return { value: '', status: '待确认', source: '' }
}

function sleep(ms, signal) {
  return new Promise((res, rej) => {
    if (ms <= 0) return res()
    if (signal?.aborted) return rej(signal.reason || new DOMException('Aborted', 'AbortError'))
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      res()
    }, ms)
    const onAbort = () => {
      clearTimeout(t)
      rej(signal.reason || new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export class MockRunner {
  constructor({ delayMs = 0, signal } = {}) {
    this.name = 'mock'
    this.model = 'mock'
    this.delayMs = delayMs
    this.signal = signal
    this.calls = []
  }

  async complete(stage, _system, prompt) {
    this.signal?.throwIfAborted()
    if (this.delayMs > 0) await sleep(this.delayMs, this.signal)
    this.calls.push(stage)
    const base = stage.replace(/_retry$/, '')
    if (base === 'extract' || base === 'infer') {
      return { data: this._extract(prompt, base), usage: { input_tokens: 0, output_tokens: 0 } }
    }
    if (base === 'extract_model') {
      return {
        data: {
          ...this._extract(prompt, 'extract'),
          elements: {
            tools: ['按输入推断的查询类工具', '按输入推断的写入类工具'],
            knowledge: ['领域规则与术语（待补充来源）'],
            observation: ['工具返回状态', '生成耗时'],
            action: ['API 调用', '结构化文本输出'],
            permissions: ['写入与删除类操作默认需要审批', '越出工作目录的路径一律拒绝'],
          },
        },
        usage: { input_tokens: 0, output_tokens: 0 },
      }
    }
    if (base === 'model') {
      return {
        data: {
          tools: ['按输入推断的查询类工具', '按输入推断的写入类工具'],
          knowledge: ['领域规则与术语（待补充来源）'],
          observation: ['工具返回状态', '生成耗时'],
          action: ['API 调用', '结构化文本输出'],
          permissions: ['写入与删除类操作默认需要审批', '越出工作目录的路径一律拒绝'],
        },
        usage: { input_tokens: 0, output_tokens: 0 },
      }
    }
    if (base === 'design') {
      return {
        data: {
          tool_list: [
            { name: 'fetch_input', input: '用户输入', output: '结构化内容', side_effect: '无', permission: 'allow', layer: '⑤' },
            { name: 'generate_output', input: '结构化内容', output: '交付物', side_effect: '无', permission: 'allow', layer: '③' },
            { name: 'save_result', input: '交付物', output: '存储确认', side_effect: '写存储', permission: 'ask', layer: '⑥' },
          ],
          system_prompt: '你是本产品的 Agent。规则：1. 不越界；2. 不编造；3. 完成后总结。工具：fetch_input、generate_output、save_result。知识目录：领域规则。',
          context_memory_strategy: '会话内保留完整消息；跨会话默认不持久化（mock）。',
          security_and_degradation: [
            '工具失败 → 返回错误文本给模型并重试一次',
            '模型幻觉 → 输出前过独立校验',
            '超时 → 120 秒后中断并提示用户',
            '越权 → 默认拒绝并记录审计日志',
          ],
          observability: {
            logs: ['每次工具调用', '每轮耗时'],
            metrics: ['成功率', '平均时延'],
            trajectory: 'JSONL 记录每一步',
          },
          tech_stack_and_deployment: '第一版单进程 DSH 插件或独立服务（一条命令 npm start 启动，模型与密钥通过 DSH 配置或 .env 外置，mock）。',
          testing: [
            '核心循环与工具分派单元测试：验证工具参数校验、返回格式与错误重试路径',
            '权限与安全边界测试：验证未授权路径拦截（deny）与敏感写操作人工确认（ask）',
          ],
          open_questions: [],
        },
        usage: { input_tokens: 0, output_tokens: 0 },
      }
    }
    if (base === 'review' || base === 'audit_review') {
      return {
        data: { ok: true, score: 80, issues: [], summary: 'mock 审稿：结构完整，未做语义判断。' },
        usage: { input_tokens: 0, output_tokens: 0 },
      }
    }
    throw new Error(`mock 不认识的阶段：${stage}`)
  }

  _extract(prompt, stage) {
    const tag = stage === 'extract' ? 'input' : 'readme'
    const re = new RegExp(`<${tag}>\\n?([\\s\\S]*?)\\n?</${tag}>`)
    const m = re.exec(prompt)
    const raw = m ? m[1] : prompt
    const { original, text } = stage === 'extract' ? readUserText(raw) : { text: raw }
    const example = exampleSpecs.find(item => item.input === original)
    const facts = {
      goal: fact(text, ['目标', '帮', '解决', 'goal']),
      users: fact(text, ['用户', '给谁', '家长', '学生', '工程师', '产品经理', 'user']),
      core_loop: fact(text, ['闭环', '流程', '→', '->', '步骤']),
      deliverable: fact(text, ['交付', '输出', '产出', '生成', '报告', '脚本']),
      boundaries: fact(text, ['不能', '禁止', '红线', '边界', '不得']),
      constraints: fact(text, ['约束', '时延', '成本', '模型', '合规', '秒', '分钟']),
    }
    if (example) {
      // Reuse the curated preview only for an exact example. Label it clearly
      // as sample material instead of inferring facts from a similar title.
      for (const [key, value] of Object.entries({
        goal: example.caption, users: example.user, core_loop: example.steps.join(' → '),
        deliverable: example.output, boundaries: example.boundary,
      })) {
        facts[key] = { value, status: '明确', source: '内置示例' }
      }
    }
    const unknowns = Object.entries(facts).filter(([, v]) => v.status === '待确认').map(([k]) => `请补充：${k}`)
    const data = {
      title: example?.title || firstLine(text),
      one_liner: example?.caption || firstLine(text),
      facts,
      features: guessFeatures(text),
      unknowns,
    }
    if (stage === 'infer') data.product_summary = `mock 推断：${firstLine(text)}`
    return data
  }
}
