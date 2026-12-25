import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inflateRawSync } from 'node:zlib'

import { apply } from '../src/host/index.js'

const sensitivePlan = '测试配置 password=sample-password-123'
const cleanPlan = '只读查询手册'

async function fixture(t, { title = '客服助手', plan = cleanPlan } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-handoff-'))
  const dir = join(dataDir, 'runs', 'sample')
  const planFile = join(dir, '方案.md')
  const cleanup = []
  const effect = (fn) => cleanup.push(fn())
  let route
  let server
  t.after(async () => {
    if (server?.listening) await new Promise((resolve) => server.close(resolve))
    for (const dispose of cleanup) await dispose?.()
    await rm(dataDir, { recursive: true, force: true })
  })
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'plan.json'), JSON.stringify({ title, components: [] }))
  await writeFile(planFile, plan)
  apply({
    effect,
    inject(deps, init) {
      if (deps.includes('webServer')) {
        init({ effect, webServer: { register(r) { route = r } } })
      }
    },
  }, { dataDir, deploymentMode: 'local' })

  // Exercise the registered prefix handler with actual Node HTTP requests and responses.
  server = createServer((req, res) => route.handler(req, res, { principal: { kind: 'owner' } }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}${route.path}/api/tasks/sample/handoff/`
  return { get: (path) => fetch(base + path), planFile }
}

async function blocked(response) {
  assert.equal(response.status, 409)
  assert.match(response.headers.get('content-type'), /^application\/json\b/)
  assert.equal(response.headers.get('content-disposition'), null)
  const body = await response.json()
  assert.deepEqual(Object.keys(body).sort(), ['error', 'requiresConfirmation', 'warnings'])
  assert.ok(typeof body.error === 'string' && body.error.trim())
  assert.equal(body.requiresConfirmation, true)
  assert.ok(Array.isArray(body.warnings) && body.warnings.length > 0)
  assert.doesNotMatch(JSON.stringify(body), /sample-password-123|sk-testtitle123456/)
  return body.warnings
}

async function readPlan(response) {
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'application/zip')
  assert.match(response.headers.get('content-disposition'), /^attachment;.*\.zip$/)
  const zip = Buffer.from(await response.arrayBuffer())
  assert.equal(zip.length, Number(response.headers.get('content-length')))
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50)
  // Locate the actual plan via the ZIP central directory, then inflate its local entry.
  let offset = zip.readUInt32LE(zip.length - 6)
  while (offset < zip.length - 22) {
    assert.equal(zip.readUInt32LE(offset), 0x02014b50)
    const nameEnd = offset + 46 + zip.readUInt16LE(offset + 28)
    const name = zip.toString('utf8', offset + 46, nameEnd)
    if (name.endsWith('/方案.md')) {
      const local = zip.readUInt32LE(offset + 42)
      assert.equal(zip.readUInt32LE(local), 0x04034b50)
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      return inflateRawSync(zip.subarray(start, start + zip.readUInt32LE(offset + 20))).toString('utf8')
    }
    offset = nameEnd + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32)
  }
  assert.fail('ZIP 中缺少方案.md')
}

test('未预览直接下载时拦截全部五条告警，文件名不回显标题中的密钥', async (t) => {
  const { get } = await fixture(t, { title: 'sk-testtitle123456' })
  const warnings = await blocked(await get('zip'))
  const preview = await (await get('preview')).json()
  assert.equal(warnings.length, 5)
  assert.deepEqual(warnings, preview.safetyWarnings)
})

test('有告警时必须携带与当前预检匹配的 confirmToken 才能放行下载，ZIP 可解压并保留原文', async (t) => {
  const { get } = await fixture(t, { plan: sensitivePlan })
  await blocked(await get('zip?confirmSensitive=1'))
  const preview = await (await get('preview')).json()
  assert.ok(preview.safetyToken)
  assert.equal(await readPlan(await get(`zip?confirmSensitive=1&confirmToken=${encodeURIComponent(preview.safetyToken)}`)), sensitivePlan)
  await blocked(await get('zip'))
})

test('无告警时可直接下载并解压 ZIP', async (t) => {
  const { get } = await fixture(t)
  assert.equal(await readPlan(await get('zip')), cleanPlan)
})

test('confirmSensitive=0、非约定值或重复参数均不能放行', async (t) => {
  const { get } = await fixture(t, { plan: sensitivePlan })
  for (const value of ['0', 'true', '', '1&confirmSensitive=0']) {
    await blocked(await get('zip?confirmSensitive=' + value))
  }
})

test('预览后修改文件会重新检查，忽略客户端告警列表，清除敏感内容后恢复下载', async (t) => {
  const { get, planFile } = await fixture(t)
  assert.deepEqual((await (await get('preview')).json()).safetyWarnings, [])
  await writeFile(planFile, sensitivePlan)
  const warnings = await blocked(await get('zip?warnings=%5B%5D'))
  assert.deepEqual(warnings, [{ file: '方案.md', reason: '疑似明文密码或密钥赋值' }])
  await writeFile(planFile, cleanPlan)
  assert.equal(await readPlan(await get('zip')), cleanPlan)
})
