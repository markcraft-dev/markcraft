import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'
import { resolve, dirname } from 'path'
import { fileURLToPath } from 'url'
import fs from 'fs'
import wasm from 'vite-plugin-wasm'
import topLevelAwait from 'vite-plugin-top-level-await'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const outDir = resolve(rootDir, 'dist')
const isWatch = process.argv.includes('--watch') || process.argv.includes('-w')

/**
 * 将内容脚本样式表按顶层语句拆分为「必须保持顶层的规则（@charset/@font-face/@keyframes）」
 * 与「普通样式/媒体查询规则」，并将后者包裹进 `@scope (:root[mdr-loaded]) { ... }`。
 * 这样即使扩展在 github.com/*.md 或本地 .html 页注入了 content/style.css，只要 MarkCraft
 * 未接管页面（未设置 :root[mdr-loaded]），也不会对宿主页产生任何 CSS 污染。
 */
function scopeContentCss(css) {
  const topLevel = []
  const scoped = []
  const len = css.length
  let i = 0

  while (i < len) {
    // 跳过空白与注释
    while (i < len) {
      const ch = css[i]
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f') {
        i++
      } else if (ch === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2)
        i = end === -1 ? len : end + 2
      } else {
        break
      }
    }
    if (i >= len) break

    const start = i
    let depth = 0
    let quote = ''
    while (i < len) {
      const ch = css[i]
      if (quote) {
        if (ch === '\\') {
          i += 2
          continue
        }
        if (ch === quote) quote = ''
        i++
        continue
      }
      if (ch === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2)
        i = end === -1 ? len : end + 2
        continue
      }
      if (ch === '"' || ch === "'") {
        quote = ch
        i++
        continue
      }
      if (ch === '{') {
        depth++
        i++
        continue
      }
      if (ch === '}') {
        depth--
        i++
        if (depth <= 0) break
        continue
      }
      if (ch === ';' && depth === 0) {
        i++
        break
      }
      i++
    }

    const stmt = css.slice(start, i).trim()
    if (!stmt) continue
    // @charset/@font-face/@keyframes 必须位于顶层；
    // 已显式以 :root[mdr-loaded] 限定的主题变量规则也保持顶层，因为 @scope (:root[mdr-loaded])
    // 内部不带 :scope 的 :root[mdr-loaded] 选择器不会匹配作用域根节点本身。
    if (/^@(charset|font-face|(?:-webkit-)?keyframes)\b/i.test(stmt) || /^:root\[mdr-loaded\]/.test(stmt)) {
      topLevel.push(stmt)
    } else {
      scoped.push(stmt)
    }
  }

  return `${topLevel.join('\n')}\n@scope (:root[mdr-loaded]) {\n${scoped.join('\n')}\n}\n`
}

async function copyDir(src, dest, options = {}) {
  const skipDirs = new Set(options.skipDirs || [])
  await fs.promises.mkdir(dest, { recursive: true })
  const entries = await fs.promises.readdir(src, { withFileTypes: true })
  for (const entry of entries) {
    // 过滤 macOS .DS_Store 等隐藏杂项文件
    if (entry.name.startsWith('.')) continue
    const srcPath = resolve(src, entry.name)
    const destPath = resolve(dest, entry.name)
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name)) continue
      await copyDir(srcPath, destPath, options)
    } else {
      await fs.promises.copyFile(srcPath, destPath)
    }
  }
}

let isBuilding = false
let pendingBuild = false

async function runBuild() {
  if (isBuilding) {
    pendingBuild = true
    return
  }
  isBuilding = true
  const startTime = Date.now()

  try {
    console.log(`\n📦 [${new Date().toLocaleTimeString()}] Building extension...`)

    // Clean dist
    if (fs.existsSync(outDir)) {
      fs.rmSync(outDir, { recursive: true, force: true })
    }
    fs.mkdirSync(outDir, { recursive: true })

    // 1. Build Popup & Options HTML（关闭 publicDir 自动复制，由步骤 4 精准拷贝所需静态资源）
    await build({
      root: rootDir,
      logLevel: 'warn',
      publicDir: false,
      plugins: [vue(), UnoCSS(), wasm(), topLevelAwait()],
      resolve: {
        alias: { '@': resolve(rootDir, 'src') }
      },
      build: {
        outDir,
        emptyOutDir: false,
        rollupOptions: {
          input: {
            popup: resolve(rootDir, 'src/popup/index.html'),
            options: resolve(rootDir, 'src/options/index.html')
          }
        }
      }
    })

    // Move dist/src/popup/index.html to dist/popup/index.html
    if (fs.existsSync(resolve(outDir, 'src/popup/index.html'))) {
      await fs.promises.mkdir(resolve(outDir, 'popup'), { recursive: true })
      await fs.promises.rename(
        resolve(outDir, 'src/popup/index.html'),
        resolve(outDir, 'popup/index.html')
      )
    }

    // Move dist/src/options/index.html to dist/options/index.html
    if (fs.existsSync(resolve(outDir, 'src/options/index.html'))) {
      await fs.promises.mkdir(resolve(outDir, 'options'), { recursive: true })
      await fs.promises.rename(
        resolve(outDir, 'src/options/index.html'),
        resolve(outDir, 'options/index.html')
      )
    }

    // Remove leftover dist/src folder
    if (fs.existsSync(resolve(outDir, 'src'))) {
      fs.rmSync(resolve(outDir, 'src'), { recursive: true, force: true })
    }

    // 2. Build Content Script (IIFE global bundle)
    // 使用 esbuild.charset='ascii' 安全输出纯 ASCII 转义（不破坏正则/代理对），避免非 UTF-8 文本页解码异常。
    await build({
      root: rootDir,
      logLevel: 'warn',
      publicDir: false,
      plugins: [vue(), UnoCSS(), wasm(), topLevelAwait()],
      resolve: {
        alias: { '@': resolve(rootDir, 'src') }
      },
      esbuild: {
        charset: 'ascii'
      },
      define: {
        'process.env.NODE_ENV': JSON.stringify(isWatch ? 'development' : 'production')
      },
      build: {
        outDir: resolve(outDir, 'content'),
        emptyOutDir: false,
        lib: {
          entry: resolve(rootDir, 'src/content/index.ts'),
          name: 'MdrContent',
          formats: ['iife'],
          fileName: () => 'index.global.js'
        },
        rollupOptions: {
          output: {
            extend: true
          }
        }
      }
    })

    // 3. Build Background Service Worker (ESM)
    await build({
      root: rootDir,
      logLevel: 'warn',
      publicDir: false,
      resolve: {
        alias: { '@': resolve(rootDir, 'src') }
      },
      build: {
        outDir: resolve(outDir, 'background'),
        emptyOutDir: false,
        lib: {
          entry: resolve(rootDir, 'src/background/index.ts'),
          formats: ['es'],
          fileName: () => 'index.mjs'
        }
      }
    })

    // 4. Copy static assets, locales, manifest.json & runtime WASM binaries only
    await fs.promises.copyFile(
      resolve(rootDir, 'public/manifest.json'),
      resolve(outDir, 'manifest.json')
    )
    // 跳过未被引用的 18MB 遗留字体目录，仅拷贝图标与矢量 Logo
    await copyDir(resolve(rootDir, 'public/assets'), resolve(outDir, 'assets'), {
      skipDirs: ['fonts']
    })
    await copyDir(resolve(rootDir, 'public/_locales'), resolve(outDir, '_locales'))
    const wasmSrcDir = resolve(rootDir, 'src/content/wasm')
    const wasmDestDir = resolve(outDir, 'content/wasm')
    await fs.promises.mkdir(wasmDestDir, { recursive: true })
    for (const wasmFile of ['markdown_analyzer.js', 'markdown_analyzer_bg.wasm']) {
      const srcFile = resolve(wasmSrcDir, wasmFile)
      if (fs.existsSync(srcFile)) {
        await fs.promises.copyFile(srcFile, resolve(wasmDestDir, wasmFile))
      }
    }

    // 5. Scope content/style.css into @scope (:root[mdr-loaded]) to eliminate host-page CSS leakage
    const contentCssPath = resolve(outDir, 'content/style.css')
    if (fs.existsSync(contentCssPath)) {
      const rawCss = await fs.promises.readFile(contentCssPath, 'utf8')
      const scopedCss = scopeContentCss(rawCss)
      await fs.promises.writeFile(contentCssPath, scopedCss, 'utf8')
    }

    // 6. Ensure correct permissions
    const chmodRecursive = async (dir) => {
      const entries = await fs.promises.readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        const full = resolve(dir, entry.name)
        await fs.promises.chmod(full, entry.isDirectory() ? 0o755 : 0o644)
        if (entry.isDirectory()) await chmodRecursive(full)
      }
    }
    await chmodRecursive(outDir)

    // 7. Verify every file referenced by manifest.json actually exists in dist/
    verifyManifestReferences(outDir)

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(2)
    console.log(`✨ Build completed in ${elapsed}s! Output ready in dist/`)
  } catch (err) {
    console.error('❌ Build failed:', err)
    if (!isWatch) {
      process.exitCode = 1
      throw err
    }
  } finally {
    isBuilding = false
    if (pendingBuild) {
      pendingBuild = false
      void runBuild().catch((err) => console.error('❌ Rebuild failed:', err))
    }
  }
}

/**
 * 校验 manifest.json 引用的每个本地资源都存在于 dist/：
 * content_scripts 的 js/css、web_accessible_resources、icons、
 * popup/options 页面、_locales（default_locale）。
 * web_accessible_resources 允许 `*` 通配（如 content/wasm/*）。
 */
function verifyManifestReferences(outDir) {
  const manifestPath = resolve(outDir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const distFiles = new Set()
  const walk = (dir, prefix = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(resolve(dir, entry.name), rel)
      else distFiles.add(rel)
    }
  }
  walk(outDir)
  const missing = []
  const check = (ref) => {
    if (typeof ref !== 'string' || ref.startsWith('chrome-extension://') || ref.startsWith('http')) return
    const clean = ref.split('?')[0]
    if (clean.includes('*')) {
      const pattern = new RegExp(`^${clean.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`)
      for (const file of distFiles) {
        if (pattern.test(file)) return
      }
      missing.push(ref)
      return
    }
    if (!distFiles.has(clean)) missing.push(ref)
  }
  for (const cs of manifest.content_scripts ?? []) {
    ;(cs.js ?? []).forEach(check)
    ;(cs.css ?? []).forEach(check)
  }
  for (const war of manifest.web_accessible_resources ?? []) {
    ;(war.resources ?? []).forEach(check)
  }
  Object.values(manifest.icons ?? {}).forEach(check)
  if (typeof manifest.action?.default_icon === 'string') {
    check(manifest.action.default_icon)
  } else if (manifest.action?.default_icon && typeof manifest.action.default_icon === 'object') {
    Object.values(manifest.action.default_icon).forEach(check)
  }
  if (manifest.action?.default_popup) check(manifest.action.default_popup)
  if (manifest.options_page) check(manifest.options_page)
  if (manifest.options_ui?.page) check(manifest.options_ui.page)
  if (manifest.background?.service_worker) check(manifest.background.service_worker)
  if (manifest.default_locale && !distFiles.has(`_locales/${manifest.default_locale}/messages.json`)) {
    missing.push(`_locales/${manifest.default_locale}/messages.json`)
  }
  if (missing.length > 0) {
    throw new Error(`manifest 引用的文件在 dist/ 中缺失: ${missing.join(', ')}`)
  }
}

async function startWatch() {
  await runBuild()
  console.log('\n👀 Watching src/ and public/ for changes... (Press Ctrl+C to stop)')

  let debounceTimer = null
  const triggerRebuild = (eventType, filename) => {
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      console.log(`🔄 Detected ${eventType} in ${filename}, rebuilding...`)
      runBuild()
    }, 200)
  }

  fs.watch(resolve(rootDir, 'src'), { recursive: true }, triggerRebuild)
  fs.watch(resolve(rootDir, 'public'), { recursive: true }, triggerRebuild)
}

if (isWatch) {
  startWatch()
} else {
  runBuild()
}
