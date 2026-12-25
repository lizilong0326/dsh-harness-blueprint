import { readdir, readFile, stat } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const errors = []

async function exists(p) {
  try { await stat(p); return true } catch { return false }
}

// 1. Manifest & metadata
const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'))
if (!pkg.dsh?.bundle?.patch) errors.push('package.json 缺少 dsh.bundle.patch')
if (!pkg.dsh?.client?.platform) errors.push('package.json 缺少 dsh.client.platform')
if (!pkg.engines?.dsh) errors.push('package.json 缺少 engines.dsh')
for (const reqFile of ['cordis.patch.yml', 'icon.svg', 'docs/DETAIL.md', 'locale/zh.json', 'locale/en.json', 'dist/client.js']) {
  if (!(await exists(join(ROOT, reqFile)))) errors.push(`缺少必需文件：${reqFile}`)
}
const iconStat = await stat(join(ROOT, 'icon.svg')).catch(() => null)
if (iconStat && iconStat.size > 256 * 1024) errors.push('icon.svg 超过 256 KiB')

for (const loc of ['zh', 'en']) {
  const data = JSON.parse(await readFile(join(ROOT, 'locale', `${loc}.json`), 'utf8'))
  if (!data?.meta?.title || !data?.meta?.description) errors.push(`locale/${loc}.json 缺少 meta.title/description`)
  if (data?.meta?.detail && !(await exists(join(ROOT, data.meta.detail)))) {
    errors.push(`locale/${loc}.json meta.detail 指向不存在的文件：${data.meta.detail}`)
  }
}

// 2. Ensure host entry does not mix named and default exports
const hostEntry = await readFile(join(ROOT, 'src/host/index.js'), 'utf8')
if (/export\s+default\b/.test(hostEntry)) {
  errors.push('src/host/index.js 不应混用 export default 与命名导出')
}

// 3. Syntax-check all host JS files & dist/client.js
const hostFiles = (await readdir(join(ROOT, 'src/host'))).filter((f) => f.endsWith('.js')).map((f) => join(ROOT, 'src/host', f))
for (const file of [...hostFiles, join(ROOT, 'dist/client.js')]) {
  try {
    await execFileAsync(process.execPath, ['--check', file])
  } catch (err) {
    errors.push(`语法检查失败 ${file}: ${err.stderr || err.message}`)
  }
}

// 4. Ensure client bundle doesn't require forbidden Harness Client packages
const clientCode = await readFile(join(ROOT, 'dist/client.js'), 'utf8')
const reqs = [...clientCode.matchAll(/require\(["']([^"']+)["']\)/g)].map((m) => m[1])
const forbidden = reqs.filter((r) => r !== 'react')
if (forbidden.length > 0) errors.push(`dist/client.js 包含禁止的外部 require：${forbidden.join(', ')}`)
if (!clientCode.includes(`window.__ModuleLoader__.load`)) errors.push('dist/client.js 缺少 __ModuleLoader__.load 包装')

// 5. Ensure ALL bundled CSS stays scoped to .hb-root and NEVER uses position: fixed (prevents DSH host chrome breakout)
const cssFiles = ['styles.css', 'home.css', 'task.css', 'history.css', 'decisions.css', 'process.css', 'studio.css', 'studio-v2.css']
let allCss = ''
for (const file of cssFiles) {
  const text = await readFile(join(ROOT, 'src/client', file), 'utf8')
  allCss += '\n' + text
  if (/position\s*:\s*fixed\b/i.test(text)) {
    errors.push(`src/client/${file} 包含禁止的 position: fixed（会导致嵌套在 DSH 桌面端时盖住宿主侧栏与窗口按钮）`)
  }
}
if (!allCss.includes('--dsw-alias-')) errors.push('CSS 未使用 --dsw-alias-* 主题 token')
if (!allCss.includes('.hb-root')) errors.push('CSS 缺少 .hb-root 作用域')
if (/\.showModal\s*\(/.test(clientCode)) {
  errors.push('dist/client.js 包含 dialog.showModal()（会锁死 DSH 宿主窗口），请改用 PanelDialog')
}
async function collectClientScripts(dir) {
  const out = []
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, ent.name)
    if (ent.isDirectory()) out.push(...await collectClientScripts(full))
    else if (/\.(js|jsx)$/.test(ent.name)) out.push(full)
  }
  return out
}
for (const file of await collectClientScripts(join(ROOT, 'src/client'))) {
  const src = await readFile(file, 'utf8')
  if (/\b(?:window|globalThis)\.(confirm|alert|prompt)\s*\(/.test(src)) {
    errors.push(`${file.slice(ROOT.length + 1)} 包含浏览器原生弹窗（在 DSH WebView 中会被静默拦截），请改用 PanelDialog`)
  }
}

// 6. Assets synced
if (!(await exists(join(ROOT, 'assets/prompts/extract.md')))) errors.push('缺少同步的 prompts')
if (!(await exists(join(ROOT, 'assets/components/s17_goal_loop/README.md')))) errors.push('缺少同步的 s01-s17 组件')

if (errors.length > 0) {
  console.error('检查未通过：\n' + errors.map((e) => `- ${e}`).join('\n'))
  process.exit(1)
}
console.log(`Check OK: ${hostFiles.length} host modules, dist/client.js (${(Buffer.byteLength(clientCode) / 1024).toFixed(1)} KiB), requires=[${[...new Set(reqs)].join(', ')}]`)
