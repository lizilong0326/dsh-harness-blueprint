import { randomUUID } from 'node:crypto'
import { coerceStageOutput, validate } from './schema.js'

export class BudgetExceeded extends Error {
  constructor(message) {
    super(message)
    this.name = 'BudgetExceeded'
    this.exitCode = 2
  }
}

export class StageOutputInvalid extends Error {
  constructor(message) {
    super(message)
    this.name = 'StageOutputInvalid'
    this.exitCode = 3
  }
}

export class Budget {
  constructor({ maxCalls = 16, maxTokens = 400_000, prior = null, onRecord = null } = {}) {
    this.maxCalls = maxCalls
    this.maxTokens = maxTokens
    this.calls = Number.isFinite(prior?.calls) ? prior.calls : 0
    this.inputTokens = Number.isFinite(prior?.input_tokens) ? prior.input_tokens : 0
    this.outputTokens = Number.isFinite(prior?.output_tokens) ? prior.output_tokens : 0
    this.cacheReadTokens = Number.isFinite(prior?.cache_read_tokens) ? prior.cache_read_tokens : 0
    this.cacheWriteTokens = Number.isFinite(prior?.cache_write_tokens) ? prior.cache_write_tokens : 0
    this.history = Array.isArray(prior?.history) ? prior.history.slice(-100) : []
    this.onRecord = typeof onRecord === 'function' ? onRecord : null
  }

  totalTokens() {
    return this.inputTokens + this.outputTokens
  }

  check() {
    if (this.calls >= this.maxCalls) {
      throw new BudgetExceeded(`已达到调用次数上限 ${this.maxCalls}`)
    }
    if (this.totalTokens() >= this.maxTokens) {
      throw new BudgetExceeded(`已达到 token 上限 ${this.maxTokens}`)
    }
  }

  record(stage, inputTokens, outputTokens, extra = {}) {
    const inp = Number.isFinite(inputTokens) ? inputTokens : 0
    const out = Number.isFinite(outputTokens) ? outputTokens : 0
    const cacheRead = Number.isFinite(extra.cacheReadTokens) ? extra.cacheReadTokens : 0
    const cacheWrite = Number.isFinite(extra.cacheWriteTokens) ? extra.cacheWriteTokens : 0
    this.calls += 1
    this.inputTokens += inp
    this.outputTokens += out
    this.cacheReadTokens += cacheRead
    this.cacheWriteTokens += cacheWrite
    const entry = {
      ts: new Date().toISOString(),
      stage,
      input_tokens: inp,
      output_tokens: out,
      cache_read_tokens: cacheRead,
      cache_write_tokens: cacheWrite,
      ...(extra.model ? { model: extra.model } : {}),
      ...(Number.isFinite(extra.durationMs) ? { duration_ms: extra.durationMs } : {}),
    }
    this.history.push(entry)
    if (this.history.length > 200) this.history.shift()
    if (this.onRecord) {
      try { this.onRecord(entry) } catch { /* isolate observer failure */ }
    }
  }

  summary() {
    return {
      calls: this.calls,
      input_tokens: this.inputTokens,
      output_tokens: this.outputTokens,
      cache_read_tokens: this.cacheReadTokens,
      cache_write_tokens: this.cacheWriteTokens,
      max_calls: this.maxCalls,
      max_tokens: this.maxTokens,
    }
  }
}

/**
 * Normalizes DSH dsh-llm Usage payloads:
 * dsh-llm emits { inputTokens, outputTokens, totalTokens?, cacheReadTokens?, cacheWriteTokens?, reasoningTokens? }.
 * Older adapters may emit cachedInputTokens; handle both without double counting.
 */
export function extractUsageTokens(u = {}) {
  if (!u || typeof u !== 'object') {
    return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  }
  const cacheReadTokens = Number.isFinite(u.cacheReadTokens)
    ? u.cacheReadTokens
    : (Number.isFinite(u.cachedInputTokens) ? u.cachedInputTokens : 0)
  const cacheWriteTokens = Number.isFinite(u.cacheWriteTokens) ? u.cacheWriteTokens : 0
  const baseInput = Number.isFinite(u.inputTokens) ? u.inputTokens : 0
  const baseOutput = Number.isFinite(u.outputTokens) ? u.outputTokens : 0
  const reasoning = Number.isFinite(u.reasoningTokens) ? u.reasoningTokens : 0
  // Note: DSH provider inputTokens is uncached input; add cacheRead + cacheWrite for true prompt accounting.
  const inputTokens = baseInput + cacheReadTokens + cacheWriteTokens
  const outputTokens = baseOutput + reasoning
  return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
}

export function extractJson(raw) {
  let text = String(raw ?? '').trim()
  const fence = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/.exec(text)
  if (fence) text = fence[1]
  try {
    const parsed = JSON.parse(text)
    if (parsed !== null && typeof parsed === 'object') return parsed
  } catch {
    // fall through to balanced brace scanner
  }
  const start = text.indexOf('{')
  if (start < 0) throw new StageOutputInvalid('输出里没有 JSON 对象')
  let depth = 0
  let inStr = false
  let escape = false
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (inStr) {
      if (escape) escape = false
      else if (ch === '\\') escape = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return JSON.parse(text.slice(start, i + 1))
    }
  }
  throw new StageOutputInvalid('JSON 对象未闭合')
}

export function defaultSelection(ctx) {
  try {
    const sel = ctx.get?.('agentDefaultModel')?.currentSelection?.()
    if (sel?.provider && sel?.model) return { provider: sel.provider, model: sel.model }
  } catch {
    // ignore unavailable service
  }
  return null
}

export function modelLabel(provider, model, displayName) {
  if (displayName && displayName !== model) return displayName
  if ((provider === 'deepseek-official' || provider === 'deepseek-account') && model === 'deepseek-flash') {
    return 'DeepSeek Flash'
  }
  return model
}

export async function listAvailableModels(ctx) {
  const llm = ctx.get?.('llm')
  const def = defaultSelection(ctx)
  if (!llm) return { providers: [], default: def, available: false }
  let providers = []
  try {
    providers = (await llm.listProviders?.()) || []
  } catch {
    providers = []
  }
  const settled = await Promise.allSettled(
    providers.slice(0, 30).map(async (p) => {
      const models = (await llm.listModels?.(p.id)) || []
      return {
        provider: String(p.id),
        name: String(p.name || p.displayName || p.id),
        models: models.slice(0, 120).map((m) => ({
          id: String(m.id),
          name: modelLabel(String(p.id), String(m.id), m.name),
        })),
      }
    }),
  )
  const list = settled
    .filter((r) => r.status === 'fulfilled' && r.value.models.length > 0)
    .map((r) => r.value)
  return { providers: list, default: def, available: Boolean(llm && (def || list.length > 0)) }
}

export function resolveRoute(ctx, override) {
  if (override?.provider && override?.model) {
    return { provider: String(override.provider), model: String(override.model), isOverride: true }
  }
  const def = defaultSelection(ctx)
  if (def) return { ...def, isOverride: false }
  return null
}

const HEAVY_REASONING_RE = /(?:^|[-_/])(v4-pro|reasoner|r1|thinking|pro|opus|o1|o3|o4)(?:$|[-_/])/i
const FAST_MODEL_RE = /(?:^|[-_/])(flash|chat|mini|haiku|fast|lite)(?:$|[-_/])/i
const NON_TEXT_MODEL_RE = /(embed|rerank|whisper|tts|audio|speech|image|vision-only|moderation|transcribe)/i

export function isHeavyReasoningModel(modelId) {
  const id = String(modelId || '').trim()
  if (!id) return false
  return HEAVY_REASONING_RE.test(id) && !FAST_MODEL_RE.test(id)
}

/**
 * When the primary model is a slow deep-reasoning model (e.g. deepseek-v4-pro / deepseek-reasoner),
 * automatically look up a fast sibling model within the same provider for lightweight structured stages
 * (domain mapping, review, background plain-language question rewriting).
 */
export async function resolveFastRoute(ctx, primaryRoute) {
  if (!primaryRoute?.provider || !primaryRoute?.model) return null
  if (!isHeavyReasoningModel(primaryRoute.model)) return null
  const llm = ctx?.get?.('llm')
  if (!llm || typeof llm.listModels !== 'function') return null
  let models = []
  try {
    models = (await llm.listModels(primaryRoute.provider)) || []
  } catch {
    return null
  }
  const ids = models
    .map((m) => String(m?.id || '').trim())
    .filter((id) => id && id !== primaryRoute.model && !NON_TEXT_MODEL_RE.test(id))
  if (!ids.length) return null
  const preferred = ['deepseek-flash', 'deepseek-chat']
  for (const exact of preferred) {
    const hit = ids.find((id) => id.toLowerCase() === exact)
    if (hit) return { provider: primaryRoute.provider, model: hit, isFastHelper: true }
  }
  const fast = ids.find((id) => FAST_MODEL_RE.test(id) && !HEAVY_REASONING_RE.test(id))
  if (!fast) return null
  return { provider: primaryRoute.provider, model: fast, isFastHelper: true }
}

export function createFallbackRunner(primaryRunner, helperRunner) {
  if (!helperRunner || helperRunner === primaryRunner) return primaryRunner
  return {
    name: helperRunner.name || primaryRunner.name,
    model: helperRunner.model || primaryRunner.model,
    budget: primaryRunner.budget,
    async complete(stage, system, prompt, schema) {
      try {
        return await helperRunner.complete(stage, system, prompt, schema)
      } catch (err) {
        if (err?.name === 'AbortError' || err instanceof BudgetExceeded) throw err
        return primaryRunner.complete(stage, system, prompt, schema)
      }
    },
    async completeText(stage, system, prompt, opts) {
      try {
        return await helperRunner.completeText(stage, system, prompt, opts)
      } catch (err) {
        if (err?.name === 'AbortError' || err instanceof BudgetExceeded) throw err
        return primaryRunner.completeText(stage, system, prompt, opts)
      }
    },
  }
}

function isTransientError(err) {
  if (!err || err.name === 'AbortError') return false
  const msg = String(err.message || err).toLowerCase()
  return /timeout|timed out|429|rate limit|502|503|504|500|econnreset|socket|temporar|overloaded|network/.test(msg)
}

function sleep(ms, signal) {
  return new Promise((resolvePromise, reject) => {
    if (signal?.aborted) return reject(signal.reason || new DOMException('Aborted', 'AbortError'))
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolvePromise()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason || new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function formatMessageForDsh(m) {
  if (Array.isArray(m.content)) {
    return { role: m.role, content: m.content, source: { kind: 'dsh-harness-blueprint' } }
  }
  return {
    role: m.role,
    content: [{ type: 'text', text: String(m.content ?? '') }],
    source: { kind: 'dsh-harness-blueprint' },
  }
}

export class DshLlmRunner {
  constructor(ctx, { route, budget, maxTokens = 16_000, sessionId, signal, onStream } = {}) {
    this.ctx = ctx
    this.route = route
    this.budget = budget || new Budget()
    this.maxTokens = maxTokens
    this.sessionId = sessionId || `dsh-harness-blueprint-${randomUUID()}`
    this.signal = signal
    this.onStream = onStream
    this.name = `dsh:${route.provider}/${route.model}`
    this.model = `${route.provider}/${route.model}`
  }

  async _invokeOnce(messages, system, { tools = null, onTextDelta = null } = {}) {
    const llm = this.ctx.get?.('llm')
    if (!llm) throw new Error('DSH 模型服务（ctx.llm）当前不可用。')
    const startedAt = Date.now()
    const usedTokens = typeof this.budget?.totalTokens === 'function'
      ? this.budget.totalTokens()
      : 0
    const remainingTokens = Number.isFinite(this.budget?.maxTokens)
      ? Math.max(0, this.budget.maxTokens - usedTokens)
      : this.maxTokens
    if (Number.isFinite(this.budget?.maxTokens) && remainingTokens <= 0) {
      this.budget.check()
    }
    const requestedMaxTokens = remainingTokens > 0 && remainingTokens < this.maxTokens
      ? Math.max(64, remainingTokens)
      : this.maxTokens
    const call = await llm.prepareCall(
      { provider: this.route.provider, model: this.route.model, maxTokens: requestedMaxTokens },
      this.signal,
      (controls, info) => {
        const cap = info?.limits?.output ?? info?.maxOutputTokens
        if (typeof cap === 'number' && cap > 0 && controls.maxTokens > cap) {
          return { ...controls, maxTokens: cap }
        }
        return controls
      },
    )

    let text = ''
    let usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
    let refusal = false
    let finishKind = 'stop'
    let lastEmit = 0
    const toolCallMap = new Map()

    const streamArgs = {
      ...call.config,
      system,
      messages: messages.map(formatMessageForDsh),
      sessionId: this.sessionId,
      signal: this.signal,
    }
    if (Array.isArray(tools) && tools.length > 0) {
      streamArgs.tools = tools
    }

    try {
      for await (const chunk of call.stream(streamArgs)) {
        if (chunk.type === 'text-delta') {
          text += chunk.text
          if (onTextDelta) onTextDelta(chunk.text)
          if (this.onStream) {
            const now = Date.now()
            if (now - lastEmit >= 250) {
              lastEmit = now
              this.onStream(text.length)
            }
          }
        } else if (chunk.type === 'tool-call-start' || chunk.type === 'tool-call') {
          const id = chunk.id || chunk.toolCallId || `call_${toolCallMap.size + 1}`
          const existing = toolCallMap.get(id) || { id, name: '', argsRaw: '', args: null }
          if (chunk.name || chunk.toolName) existing.name = chunk.name || chunk.toolName
          if (chunk.input !== undefined) existing.args = chunk.input
          if (typeof chunk.arguments === 'string') existing.argsRaw += chunk.arguments
          toolCallMap.set(id, existing)
        } else if (chunk.type === 'tool-call-delta') {
          const id = chunk.id || chunk.toolCallId || [...toolCallMap.keys()].pop() || 'call_1'
          const existing = toolCallMap.get(id) || { id, name: chunk.name || chunk.toolName || '', argsRaw: '', args: null }
          if (chunk.name || chunk.toolName) existing.name = chunk.name || chunk.toolName
          if (typeof chunk.delta === 'string') existing.argsRaw += chunk.delta
          else if (typeof chunk.argumentsDelta === 'string') existing.argsRaw += chunk.argumentsDelta
          else if (typeof chunk.inputDelta === 'string') existing.argsRaw += chunk.inputDelta
          toolCallMap.set(id, existing)
        } else if (chunk.type === 'usage' && chunk.usage) {
          usage = extractUsageTokens(chunk.usage)
        } else if (chunk.type === 'finish') {
          finishKind = chunk.reason?.kind || 'stop'
          if (finishKind === 'aborted') {
            throw new DOMException(chunk.reason?.failure?.message || '已取消', 'AbortError')
          }
          if (finishKind === 'error') {
            throw new Error(chunk.reason?.failure?.message || 'DSH 模型调用失败')
          }
          if (finishKind === 'refusal' || finishKind === 'content-filter') {
            refusal = true
          }
        }
      }
    } catch (err) {
      // Attach any usage already emitted before failure so callers never drop spent tokens.
      err.partialUsage = usage
      err.durationMs = Date.now() - startedAt
      throw err
    }

    const toolCalls = [...toolCallMap.values()].filter((c) => c.name).map((c) => {
      let args = c.args
      if (args === null || args === undefined) {
        try { args = c.argsRaw ? JSON.parse(c.argsRaw) : {} } catch { args = { input: c.argsRaw } }
      }
      return { id: c.id, name: c.name, args: args && typeof args === 'object' ? args : {} }
    })

    return {
      text,
      toolCalls,
      finishKind,
      refusal,
      durationMs: Date.now() - startedAt,
      ...usage,
    }
  }

  async completeText(stage, system, prompt, { onDelta = null } = {}) {
    this.signal?.throwIfAborted()
    this.budget.check()
    const messages = [{ role: 'user', content: prompt }]
    let resp
    for (let netTry = 0; netTry < 2; netTry += 1) {
      this.signal?.throwIfAborted()
      this.budget.check()
      try {
        resp = await this._invokeOnce(messages, system, { onTextDelta: onDelta })
        break
      } catch (err) {
        if (err?.partialUsage && (err.partialUsage.inputTokens > 0 || err.partialUsage.outputTokens > 0)) {
          this.budget.record(`${stage}:partial`, err.partialUsage.inputTokens, err.partialUsage.outputTokens, {
            cacheReadTokens: err.partialUsage.cacheReadTokens,
            cacheWriteTokens: err.partialUsage.cacheWriteTokens,
            model: this.model,
            durationMs: err.durationMs,
          })
        }
        if (err?.name === 'AbortError' || this.signal?.aborted) throw err
        if (netTry === 0 && isTransientError(err)) {
          await sleep(1200, this.signal)
          continue
        }
        throw err
      }
    }
    this.budget.record(stage, resp.inputTokens, resp.outputTokens, {
      cacheReadTokens: resp.cacheReadTokens,
      cacheWriteTokens: resp.cacheWriteTokens,
      model: this.model,
      durationMs: resp.durationMs,
    })
    return {
      text: resp.text,
      usage: {
        input_tokens: resp.inputTokens,
        output_tokens: resp.outputTokens,
        cache_read_tokens: resp.cacheReadTokens,
        cache_write_tokens: resp.cacheWriteTokens,
      },
    }
  }

  async completeTurnWithTools(stage, system, messages, tools) {
    this.signal?.throwIfAborted()
    this.budget.check()
    let resp
    try {
      resp = await this._invokeOnce(messages, system, { tools })
    } catch (err) {
      if (err?.partialUsage && (err.partialUsage.inputTokens > 0 || err.partialUsage.outputTokens > 0)) {
        this.budget.record(`${stage}:partial`, err.partialUsage.inputTokens, err.partialUsage.outputTokens, {
          cacheReadTokens: err.partialUsage.cacheReadTokens,
          cacheWriteTokens: err.partialUsage.cacheWriteTokens,
          model: this.model,
          durationMs: err.durationMs,
        })
      }
      throw err
    }
    this.budget.record(stage, resp.inputTokens, resp.outputTokens, {
      cacheReadTokens: resp.cacheReadTokens,
      cacheWriteTokens: resp.cacheWriteTokens,
      model: this.model,
      durationMs: resp.durationMs,
    })
    return resp
  }

  async complete(stage, system, prompt, schema) {
    let messages = [{ role: 'user', content: prompt }]
    let lastErrors = []
    let stageInput = 0
    let stageOutput = 0
    let stageCacheRead = 0
    let stageCacheWrite = 0

    for (let attempt = 0; attempt < 2; attempt += 1) {
      this.signal?.throwIfAborted()
      this.budget.check()

      let resp
      for (let netTry = 0; netTry < 2; netTry += 1) {
        this.signal?.throwIfAborted()
        this.budget.check()
        try {
          resp = await this._invokeOnce(messages, system)
          break
        } catch (err) {
          if (err?.partialUsage && (err.partialUsage.inputTokens > 0 || err.partialUsage.outputTokens > 0)) {
            this.budget.record(`${stage}:partial`, err.partialUsage.inputTokens, err.partialUsage.outputTokens, {
              cacheReadTokens: err.partialUsage.cacheReadTokens,
              cacheWriteTokens: err.partialUsage.cacheWriteTokens,
              model: this.model,
              durationMs: err.durationMs,
            })
            stageInput += err.partialUsage.inputTokens
            stageOutput += err.partialUsage.outputTokens
            stageCacheRead += err.partialUsage.cacheReadTokens
            stageCacheWrite += err.partialUsage.cacheWriteTokens
          }
          if (err?.name === 'AbortError' || this.signal?.aborted) throw err
          if (netTry === 0 && isTransientError(err)) {
            await sleep(1200, this.signal)
            continue
          }
          throw err
        }
      }

      this.budget.record(stage, resp.inputTokens, resp.outputTokens, {
        cacheReadTokens: resp.cacheReadTokens,
        cacheWriteTokens: resp.cacheWriteTokens,
        model: this.model,
        durationMs: resp.durationMs,
      })
      stageInput += resp.inputTokens
      stageOutput += resp.outputTokens
      stageCacheRead += resp.cacheReadTokens
      stageCacheWrite += resp.cacheWriteTokens

      if (resp.refusal) {
        throw new StageOutputInvalid(`模型拒绝了阶段 ${stage} 的请求`)
      }

      try {
        const rawData = extractJson(resp.text)
        const data = coerceStageOutput(stage, rawData)
        lastErrors = validate(schema, data)
        if (lastErrors.length === 0) {
          return {
            data,
            usage: {
              input_tokens: stageInput,
              output_tokens: stageOutput,
              cache_read_tokens: stageCacheRead,
              cache_write_tokens: stageCacheWrite,
            },
          }
        }
      } catch (err) {
        lastErrors = [err?.message || String(err)]
      }

      messages = [
        ...messages,
        { role: 'assistant', content: resp.text || '(空)' },
        {
          role: 'user',
          content: `上一次输出不符合要求：\n- ${lastErrors.join('\n- ')}\n请只输出一个符合结构的 JSON 对象，不要任何其他文字。`,
        },
      ]
    }

    throw new StageOutputInvalid(`阶段 ${stage} 两次输出都不合格式：${lastErrors.join('；')}`)
  }
}
