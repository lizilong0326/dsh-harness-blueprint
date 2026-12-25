import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { loadPrompt } from './knowledge.js'
import { StageOutputInvalid } from './llm.js'
import { stageOutput } from './progress.js'
import { coerceStageOutput, validate } from './schema.js'

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`
}

export function digest(value) {
  return createHash('sha256').update(canonicalJson(value)).digest('hex')
}

export async function atomicWrite(filePath, content) {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, `.blueprint-${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}.tmp`)
  try {
    await writeFile(tmp, content, 'utf8')
    await rename(tmp, filePath)
  } finally {
    await unlink(tmp).catch(() => {})
  }
}

export async function readJsonSafe(filePath, fallback = null) {
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : fallback
  } catch {
    return fallback
  }
}

export class StageRunner {
  constructor(runner, outDir, { resume = false, context = {}, signal, onLog, onStageEvent } = {}) {
    this.runner = runner
    this.outDir = outDir
    this.stagesDir = join(outDir, 'stages')
    this.resume = resume
    this.chain = digest(context)
    this.signal = signal
    this.onLog = onLog || (() => {})
    this.onStageEvent = onStageEvent || (() => {})
    this.system = loadPrompt('common_system')
  }

  async init() {
    await mkdir(this.stagesDir, { recursive: true })
  }

  async run(stage, prompt, schema, label = '', { runner: stageRunner = null, traceStage = null } = {}) {
    await this.init()
    this.signal?.throwIfAborted()
    const activeRunner = stageRunner || this.runner
    const eventStage = traceStage || stage
    const path = join(this.stagesDir, `${stage}.json`)
    const metaPath = join(this.stagesDir, `${stage}.meta.json`)
    const signature = digest({
      version: 2,
      chain: this.chain,
      stage,
      system: this.system,
      prompt,
      schema,
      runner: activeRunner.name || '',
      model: activeRunner.model || '',
    })

    if (this.resume) {
      const data = await readJsonSafe(path)
      const meta = await readJsonSafe(metaPath)
      if (data && meta && meta.signature === signature && meta.output === digest(data) && validate(schema, data).length === 0) {
        this.onLog(`  ↻ ${label || stage}：沿用上次结果`)
        this.onStageEvent({ stage: eventStage, type: 'cached', label, output: stageOutput(eventStage, data) })
        this.chain = digest([signature, data])
        return data
      }
      if (data) {
        this.onLog(`  ↻ ${label || stage}：输入、配置或缓存已变化，重新执行`)
      }
    }

    this.onLog(`  ▶ ${label || stage}`)
    const startedAt = Date.now()
    this.onStageEvent({ stage: eventStage, type: 'start', label, startedAt })

    let result
    try {
      result = await activeRunner.complete(stage, this.system, prompt, schema)
    } catch (err) {
      this.onStageEvent({
        stage: eventStage,
        type: err?.name === 'AbortError' ? 'aborted' : 'error',
        label,
        durationMs: Date.now() - startedAt,
        error: err?.message || String(err),
      })
      throw err
    }

    const rawData = result?.data ?? result
    const data = coerceStageOutput(stage, rawData)
    const usage = result?.usage || null
    const errors = validate(schema, data)
    if (errors.length > 0) {
      const err = new StageOutputInvalid(`阶段 ${stage} 输出不合格式：${errors.join('；')}`)
      this.onStageEvent({ stage: eventStage, type: 'error', label, durationMs: Date.now() - startedAt, error: err.message })
      throw err
    }

    await atomicWrite(path, JSON.stringify(data, null, 2))
    await atomicWrite(metaPath, JSON.stringify({ signature, output: digest(data) }))
    this.chain = digest([signature, data])
    const durationMs = Date.now() - startedAt
    this.onStageEvent({ stage: eventStage, type: 'done', label, durationMs, tokens: usage, output: stageOutput(eventStage, data) })
    return data
  }

  async save(relName, content) {
    const filePath = join(this.outDir, relName)
    await atomicWrite(filePath, content)
    return filePath
  }

  async saveJson(relName, data) {
    return this.save(relName, JSON.stringify(data, null, 2))
  }
}
