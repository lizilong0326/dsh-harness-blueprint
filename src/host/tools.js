import { deploymentMode, isLocalPathAllowed, resolveToolScope } from './scope.js'

function summarizeTask(task) {
  const base = {
    id: task.id,
    title: task.title,
    kind: task.kind,
    status: task.status,
    revision: task.revision,
    mock: Boolean(task.mock),
    model: task.model,
    path: task.path,
    files: task.files,
    error: task.error || '',
  }
  if (task.summary) base.summary = task.summary
  if (task.questions?.length) {
    base.questionsCount = task.questions.length
    base.topQuestions = task.questions.slice(0, 5).map((q) => q.text)
  }
  if (task.trace) {
    base.stages = task.trace
      .filter((n) => n.included)
      .map((n) => ({ id: n.id, label: n.label, status: n.status, cached: n.cached, durationMs: n.durationMs }))
  }
  return base
}

function renderTaskText(value) {
  const lines = [
    `蓝图任务：${value.title} (${value.id})`,
    `类型：${value.kind === 'audit' ? '代码审计' : '产品方案'} · 版本：第 ${value.revision || 1} 版 · 状态：${value.status}`,
    `模型：${value.model || '—'}${value.path ? ` · 产物目录：${value.path}` : ''}`,
  ]
  if (value.files?.length) lines.push(`文件：${value.files.join('、')}`)
  if (value.summary) {
    if (value.kind === 'plan') {
      const revText = value.mock
        ? '离线演示（未做真实评审）'
        : value.summary.reviewSkipped
          ? (value.summary.designCheckOk === false ? '快速初稿（跳过独立审稿，本地自检有风险）' : '快速初稿（跳过独立审稿，本地自检通过）')
          : value.summary.reviewOk
            ? (value.summary.designCheckOk === false ? '审稿通过但机械自检有风险' : '审稿通过')
            : '审稿有待核实意见'
      lines.push(`摘要：必选组件 ${value.summary.mvpCount} 项 · 业务待确认 ${value.summary.questionCount} 条 · ${revText}`)
    } else {
      const revText = value.mock ? '离线演示' : value.summary.reviewOk ? '复核通过' : '复核有异议'
      lines.push(`摘要：必选组件覆盖率 ${Math.round((value.summary.completion || 0) * 100)}% · P0/P1 差距 ${value.summary.p0p1Count} 项 · ${revText}`)
    }
  }
  if (value.error) lines.push(`错误：${value.error}`)
  if (value.topQuestions?.length) {
    lines.push('主要待确认问题：', ...value.topQuestions.map((q, i) => `${i + 1}. ${q}`))
  }
  return lines.join('\n')
}

export function registerBlueprintTools(tools, service, config = {}) {
  const disposers = []
  const add = (def) => {
    const off = tools.register(def)
    if (typeof off === 'function') disposers.push(off)
  }
  const mode = deploymentMode(config)
  const localPathsOk = mode !== 'hosted' && config.allowLocalPaths !== false

  add({
    name: 'blueprint_plan',
    description: 'Run the Harness Blueprint 5-step forward derivation from an idea or PRD to produce 方案.md (requirements, 17-component selection, 7-layer architecture, tool list, prompt draft, review) and plan.json. Shares the exact same state as the Harness Blueprint workbench.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        input: { type: 'string', description: 'Idea description or full PRD text.' },
        title: { type: 'string', description: 'Optional short blueprint title.' },
        speedMode: { type: 'string', enum: ['fast', 'standard', 'deep'], description: 'Generation depth: fast (2 calls, skips review), standard (default 5-step with fast helper routing), deep (full primary model + 3-vote strict check).' },
        mock: { type: 'boolean', description: 'Use offline heuristic placeholder instead of calling DSH LLM (default false).' },
        wait: { type: 'boolean', description: 'Wait for completion before returning (default true).' },
        maxCalls: { type: 'integer', minimum: 1, maximum: 100, description: 'Max LLM calls budget (default 16).' },
        maxTokens: { type: 'integer', minimum: 1000, maximum: 2000000, description: 'Max total token budget (default 400000).' },
      },
      required: ['input'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: renderTaskText(value) }],
    },
    async execute(args, exec) {
      const scope = resolveToolScope(exec, config)
      const created = await service.createTask({
        kind: 'plan',
        input: args.input,
        title: args.title,
        speed_mode: args.speedMode || 'standard',
        mock: Boolean(args.mock),
        max_calls: args.maxCalls,
        max_tokens: args.maxTokens,
      }, { interactiveMockDelay: 0, scope })
      const finalTask = args.wait === false ? created : await service.waitForTask(created.id, exec?.signal, scope)
      return summarizeTask(finalTask)
    },
  })

  if (localPathsOk) {
    add({
      name: 'blueprint_audit',
      description: 'Run the Harness Blueprint 5-step reverse audit against a local project directory (read-only) to produce 差距报告.md, 本该有的PRD.md, and audit.json. Shares state with the Harness Blueprint workbench.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          project: { type: 'string', description: 'Absolute path to the local project directory to inspect read-only.' },
          prd: { type: 'string', description: 'Optional PRD text to compare against instead of inferring intent only.' },
          title: { type: 'string', description: 'Optional short audit title.' },
          mock: { type: 'boolean', description: 'Use offline heuristic placeholder instead of calling DSH LLM (default false).' },
          wait: { type: 'boolean', description: 'Wait for completion before returning (default true).' },
          maxCalls: { type: 'integer', minimum: 1, maximum: 100, description: 'Max LLM calls budget (default 16).' },
          maxTokens: { type: 'integer', minimum: 1000, maximum: 2000000, description: 'Max total token budget (default 400000).' },
        },
        required: ['project'],
      },
      output: {
        schema: { type: 'object', additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: renderTaskText(value) }],
      },
      async execute(args, exec) {
        const scope = resolveToolScope(exec, config)
        if (!isLocalPathAllowed(scope, config)) {
          throw Object.assign(new Error('托管模式下禁止扫描服务器本机路径。'), { status: 403 })
        }
        const created = await service.createTask({
          kind: 'audit',
          project: args.project,
          input: args.prd || '',
          title: args.title,
          mock: Boolean(args.mock),
          max_calls: args.maxCalls,
          max_tokens: args.maxTokens,
        }, { interactiveMockDelay: 0, scope })
        const finalTask = args.wait === false ? created : await service.waitForTask(created.id, exec?.signal, scope)
        return summarizeTask(finalTask)
      },
    })
  }

  add({
    name: 'blueprint_manage',
    description: 'Inspect, refine, resume, or stop Harness Blueprint tasks, or read one of the 17 Harness component references (s01–s17).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'get', 'read', 'refine', 'resume', 'stop', 'component'],
          description: 'Operation to perform. Use "read" to fetch full report/PRD/review/solution markdown by taskId.',
        },
        taskId: { type: 'string', description: 'Required for get, read, refine, resume, stop.' },
        doc: {
          type: 'string',
          enum: ['report', 'prd', 'review', 'solution'],
          description: 'For read action: which document to read (default "report").',
        },
        notes: { type: 'string', description: 'Clarification replies or change requests for refine.' },
        componentId: { type: 'string', description: 'Component id s01–s17 (required for component action).' },
        wait: { type: 'boolean', description: 'For refine/resume: wait for completion (default true).' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (args, value) => {
        if (args.action === 'list') {
          const rows = (value.tasks || []).map((t) => `- ${t.id} | ${t.title} | ${t.kind} | ${t.status} | v${t.revision}`)
          return [{ type: 'text', text: rows.length ? `共 ${value.total} 条蓝图：\n${rows.join('\n')}` : '当前没有蓝图记录。' }]
        }
        if (args.action === 'component') {
          const c = value.component
          return [{ type: 'text', text: `${c.id} ${c.name}（${c.domain}）\nDSH 原生参考：${(c.dshPackages || []).join(', ')}\n\n${value.content}` }]
        }
        if (args.action === 'read') {
          return [{ type: 'text', text: `# ${value.filename}\n\n${value.content}` }]
        }
        return [{ type: 'text', text: renderTaskText(value) }]
      },
    },
    async execute(args, exec) {
      if (args.action === 'component') {
        const doc = await service.getComponentDoc(args.componentId)
        return { component: doc.component, content: doc.content.slice(0, 12000) }
      }
      const scope = resolveToolScope(exec, config)
      switch (args.action) {
        case 'list': {
          const all = await service.listTasks(scope)
          return { total: all.length, tasks: all.slice(0, 30).map(summarizeTask) }
        }
        case 'get': {
          return summarizeTask(await service.readTask(args.taskId, true, scope))
        }
        case 'read': {
          const docKind = args.doc || 'report'
          const task = await service.readTask(args.taskId, true, scope)
          if (docKind === 'prd' || docKind === 'review' || docKind === 'solution') {
            const deliv = await service.getDeliverable(args.taskId, docKind, scope)
            return { taskId: task.id, filename: deliv.filename, content: deliv.content.slice(0, 48000) }
          }
          const reportFile = task.files?.includes('方案.md') ? '方案.md' : task.files?.includes('差距报告.md') ? '差距报告.md' : null
          if (!reportFile) throw Object.assign(new Error('该任务尚无完整报告文档。'), { status: 404 })
          const raw = await service.readArtifact(args.taskId, reportFile, scope)
          return { taskId: task.id, filename: reportFile, content: raw.toString('utf8').slice(0, 48000) }
        }
        case 'refine': {
          const next = await service.refineTask(args.taskId, { notes: args.notes || '' }, { interactiveMockDelay: 0, scope })
          const finalTask = args.wait === false ? next : await service.waitForTask(next.id, exec?.signal, scope)
          return summarizeTask(finalTask)
        }
        case 'resume': {
          const resumed = await service.resumeTask(args.taskId, { interactiveMockDelay: 0, scope })
          const finalTask = args.wait === false ? resumed : await service.waitForTask(resumed.id, exec?.signal, scope)
          return summarizeTask(finalTask)
        }
        case 'stop': {
          return summarizeTask(await service.stopTask(args.taskId, scope))
        }
        default:
          throw new Error(`未知操作：${args.action}`)
      }
    },
  })

  return () => {
    for (const off of disposers.splice(0)) {
      try { off() } catch { /* ignore */ }
    }
  }
}
