// Fast pre-build check: resolve and parse the whole client import graph with esbuild
// (about 2 s) so a wrong import or syntax error fails before a multi-minute docker build.
// Usage: node tools/precheck.mjs <prepared-source-dir>   (needs node_modules + shared/dist there)
import { createRequire } from 'node:module'
import path from 'node:path'
const src = path.resolve(process.argv[2])
const require = createRequire(path.join(src, 'package.json'))
const esbuild = require('esbuild')
const loaders = Object.fromEntries(['.svg', '.png', '.gif', '.jpg', '.jpeg', '.webp', '.woff', '.woff2', '.ttf', '.mp3', '.mp4'].map(e => [e, 'empty']))
try {
  await esbuild.build({
    entryPoints: [path.join(src, 'client/src/main.tsx')],
    bundle: true, write: false, format: 'esm', logLevel: 'error', loader: { ...loaders, '.css': 'empty' },
    absWorkingDir: path.join(src, 'client'), tsconfig: path.join(src, 'client/tsconfig.json'),
    plugins: [{ name: 'externals', setup(b) {
      b.onResolve({ filter: /\?|^virtual:/ }, a => ({ path: a.path, external: true }))
    } }],
  })
  console.log('precheck: client import graph OK')
} catch { process.exit(1) }
