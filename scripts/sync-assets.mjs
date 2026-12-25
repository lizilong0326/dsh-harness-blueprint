import { cp, mkdir, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = process.env.BLUEPRINT_SOURCE ? resolve(process.env.BLUEPRINT_SOURCE) : ''
const ASSETS = join(ROOT, 'assets')

if (!SOURCE) {
  console.error('请通过环境变量 BLUEPRINT_SOURCE 指定上游 agent-workshop 仓库路径，例如：')
  console.error('  BLUEPRINT_SOURCE=/path/to/agent-workshop npm run sync')
  process.exit(1)
}

const promptSrc = join(SOURCE, 'blueprint', 'knowledge', 'prompts')
const promptDst = join(ASSETS, 'prompts')
await mkdir(promptDst, { recursive: true })
const promptFiles = (await readdir(promptSrc)).filter((f) => f.endsWith('.md')).sort()
for (const file of promptFiles) {
  await cp(join(promptSrc, file), join(promptDst, file))
}

const compDst = join(ASSETS, 'components')
await mkdir(compDst, { recursive: true })
const entries = (await readdir(SOURCE)).filter((d) => /^s\d{2}_/.test(d)).sort()
let compCount = 0
for (const dir of entries) {
  const srcDir = join(SOURCE, dir)
  const info = await stat(srcDir).catch(() => null)
  if (!info?.isDirectory()) continue
  const dstDir = join(compDst, dir)
  await mkdir(dstDir, { recursive: true })
  for (const name of ['README.md', 'code.py']) {
    const f = join(srcDir, name)
    if ((await stat(f).catch(() => null))?.isFile()) {
      await cp(f, join(dstDir, name))
    }
  }
  compCount += 1
}

await writeFile(
  join(ASSETS, 'sync-meta.json'),
  JSON.stringify({
    syncedAt: new Date().toISOString(),
    prompts: promptFiles.length,
    components: compCount,
    selfContained: true,
  }, null, 2) + '\n',
  'utf8',
)
console.log(`Synced ${promptFiles.length} prompts and ${compCount} components into assets/`)
