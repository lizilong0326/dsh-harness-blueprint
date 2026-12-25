import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DIST = join(ROOT, 'dist')
const PKG = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'))

const cssText = (await Promise.all(['styles.css', 'home.css', 'task.css', 'history.css', 'decisions.css', 'process.css', 'studio.css', 'studio-v2.css'].map(name =>
  readFile(join(ROOT, 'src', 'client', name), 'utf8')
))).join('\n')

await mkdir(DIST, { recursive: true })

const result = await build({
  entryPoints: [join(ROOT, 'src', 'client', 'index.jsx')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: ['chrome120', 'safari17'],
  jsx: 'transform',
  jsxFactory: 'React.createElement',
  jsxFragment: 'React.Fragment',
  external: ['react'],
  loader: { '.webp': 'dataurl' },
  minify: process.argv.includes('--minify'),
  define: {
    __HB_STYLES__: JSON.stringify(cssText),
    __HB_VERSION__: JSON.stringify(PKG.version),
  },
  logLevel: 'info',
})

const code = result.outputFiles[0].text
const wrapped = `"use strict";
window.__ModuleLoader__.load({
  id: ${JSON.stringify(PKG.name)},
  factory(require) {
    const module = { exports: {} };
    const exports = module.exports;
${code}
    return module.exports && module.exports.__esModule && module.exports.default
      ? module.exports.default
      : module.exports;
  },
});
`

await writeFile(join(DIST, 'client.js'), wrapped, 'utf8')
console.log(`Built dist/client.js (${(Buffer.byteLength(wrapped) / 1024).toFixed(1)} KiB)`)
