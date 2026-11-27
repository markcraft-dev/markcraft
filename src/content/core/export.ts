/**
 * MarkCraft Document Export & Rich-Text Clipboard Utility
 */
import katexCss from 'katex/dist/katex.min.css?raw'
import { escapeHtml, isSafeUrl, sanitizeHtml } from './sanitize'

const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT',
  'FIGCAPTION', 'FIGURE', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION',
  'TABLE', 'TR', 'UL'
])

/** 从脱离文档树的克隆节点提取保留段落换行的纯文本（规避 detached innerText 退化为 textContent）。 */
function extractCleanPlainText(root: Node): string {
  const parts: string[] = []
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent || '')
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const el = node as HTMLElement
    const tag = el.tagName
    if (tag === 'BR') {
      parts.push('\n')
      return
    }
    if (tag === 'HR') {
      parts.push('\n---\n')
      return
    }
    if (tag === 'TH' || tag === 'TD') {
      el.childNodes.forEach(walk)
      parts.push('\t')
      return
    }
    const isBlock = BLOCK_TAGS.has(tag)
    if (isBlock && parts.length > 0 && !parts[parts.length - 1].endsWith('\n')) {
      parts.push('\n')
    }
    el.childNodes.forEach(walk)
    if (isBlock) {
      parts.push('\n')
    }
  }
  walk(root)
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim()
}

/** 同步复选框实时勾选状态到克隆 DOM 的 checked 属性（cloneNode 仅复制初始 HTML attribute）。 */
function syncCheckboxStates(source: HTMLElement, clone: HTMLElement): void {
  const srcInputs = source.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
  const dstInputs = clone.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
  const count = Math.min(srcInputs.length, dstInputs.length)
  for (let i = 0; i < count; i += 1) {
    dstInputs[i].checked = srcInputs[i].checked
    if (srcInputs[i].checked) dstInputs[i].setAttribute('checked', '')
    else dstInputs[i].removeAttribute('checked')
  }
}

/**
 * KaTeX source recovery for rich-text paste: the mathml `<annotation>`
 * carries the original TeX; rendered text is the honest fallback.
 */
function extractKatexSource(el: HTMLElement): string {
  try {
    const tex = (el.querySelector('annotation')?.textContent || '').trim()
    if (tex) return tex
  } catch {
    // Selector engine failure: fall through to rendered text.
  }
  return (el.textContent || '').trim()
}

/**
 * Copy rendered Markdown as inline-styled Rich Text for WeChat Official Accounts, Zhihu, Notion, etc.
 *
 * R3 fidelity pipeline (paste targets can't render our rich output, so we
 * degrade honestly instead of pasting broken widgets):
 *  1. KaTeX → `$source$` / `$$source$$` text (mathml annotation preferred).
 *  2. Rendered Mermaid SVG → visible placeholder (unrendered source text stays).
 *  3. Images stay as thumbnails + a tail note (external images 404 in targets).
 */
export async function copyAsRichText(element: HTMLElement): Promise<boolean> {
  let cleanPlainFallback = ''
  try {
    const clone = element.cloneNode(true) as HTMLElement
    syncCheckboxStates(element, clone)

    // 剥离阅读器注入的辅助 UI（代码栏头/复制按钮/标题锚点等），避免污染剪贴板
    clone.querySelectorAll('.mdr-code-header, .mdr-code-copy-btn, .mdr-heading-anchor, .mdr-mermaid-header, .mdr-mermaid-controls').forEach((el) => el.remove())

    // 0. 任务列表复选框降级为 ☑ / ☐（微信/知乎会直接丢弃 <input>）
    clone.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach((cb) => {
      const marker = document.createElement('span')
      marker.textContent = cb.checked ? '☑ ' : '☐ '
      cb.replaceWith(marker)
    })

    // 1. KaTeX → source text（注意 clone 未挂入 document，用 clone.contains 判断而非 el.isConnected！）
    clone.querySelectorAll('.katex-display').forEach((display) => {
      const source = extractKatexSource(display as HTMLElement)
      const fallback = document.createElement('div')
      fallback.setAttribute('style', 'font-family: monospace; font-size: 13px; color: #475569; background-color: #f8fafc; padding: 8px 12px; border-radius: 6px; margin: 12px 0;')
      fallback.textContent = source ? `$$${source}$$` : display.textContent || ''
      display.replaceWith(fallback)
    })
    clone.querySelectorAll('.katex').forEach((node) => {
      const el = node as HTMLElement
      if (!clone.contains(el)) return
      const source = extractKatexSource(el)
      const fallback = document.createElement('span')
      fallback.textContent = source ? `$${source}$` : el.textContent || ''
      el.replaceWith(fallback)
    })

    // 2. Rendered Mermaid SVG → placeholder (targets strip SVG entirely).
    const mermaidPlaceholderStyle = 'border: 1px dashed #94a3b8; border-radius: 8px; padding: 14px; margin: 16px 0; text-align: center; font-size: 13px; color: #64748b; background-color: #f8fafc;'
    const mermaidPlaceholderText = '【Mermaid 图表：粘贴目标不支持 SVG，请截图后插入原图】'
    clone.querySelectorAll('.mdr-mermaid-block').forEach((block) => {
      if (!block.querySelector('svg')) return
      const holder = document.createElement('div')
      holder.setAttribute('style', mermaidPlaceholderStyle)
      holder.textContent = mermaidPlaceholderText
      block.replaceWith(holder)
    })
    clone.querySelectorAll('.mermaid[data-processed="true"] > svg, svg.mermaid').forEach((svg) => {
      const holder = document.createElement('div')
      holder.setAttribute('style', mermaidPlaceholderStyle)
      holder.textContent = mermaidPlaceholderText
      svg.replaceWith(holder)
    })

    // 3. Images stay as thumbnails + an honest tail note (微信/知乎外链图必挂).
    const pastedImages = clone.querySelectorAll('img')
    pastedImages.forEach((img, idx) => {
      img.setAttribute('style', 'max-width: 100%; height: auto; border-radius: 6px; border: 1px solid #e2e8f0;')
      if (!img.getAttribute('alt')) img.setAttribute('alt', `图片${idx + 1}`)
    })
    if (pastedImages.length > 0) {
      const note = document.createElement('p')
      note.setAttribute('style', 'font-size: 12px; color: #64748b; margin: 12px 0 0 0;')
      note.textContent = `注：以上 ${pastedImages.length} 张图片需在目标编辑器中另行上传（微信/知乎外链图片无法直接显示）。`
      clone.appendChild(note)
    }

    // Inline code & code blocks
    clone.querySelectorAll('pre').forEach((pre) => {
      pre.setAttribute('style', 'background-color: #f8fafc; color: #0f172a; padding: 14px; border-radius: 8px; font-family: monospace; font-size: 13px; line-height: 1.6; overflow-x: auto; border: 1px solid #e2e8f0; margin: 16px 0;')
    })
    clone.querySelectorAll('code').forEach((code) => {
      if (code.parentElement?.tagName === 'PRE') return
      code.setAttribute('style', 'font-family: monospace; font-size: 0.9em; background-color: #f1f5f9; color: #0f172a; padding: 2px 5px; border-radius: 4px;')
    })

    // Inline table styling (保留原单元格的 text-align 对齐)
    clone.querySelectorAll('table').forEach((tbl) => {
      tbl.setAttribute('style', 'width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 14px; border: 1px solid #e2e8f0;')
    })
    clone.querySelectorAll('th').forEach((th) => {
      const align = (th as HTMLElement).style.textAlign || 'left'
      th.setAttribute('style', `background-color: #f1f5f9; padding: 8px 12px; font-weight: 600; border: 1px solid #cbd5e1; text-align: ${align};`)
    })
    clone.querySelectorAll('td').forEach((td) => {
      const align = (td as HTMLElement).style.textAlign || 'left'
      td.setAttribute('style', `padding: 8px 12px; border: 1px solid #e2e8f0; text-align: ${align};`)
    })

    // Inline blockquote & alerts
    clone.querySelectorAll('blockquote').forEach((bq) => {
      bq.setAttribute('style', 'margin: 16px 0; padding: 10px 16px; border-left: 4px solid #2563eb; background-color: #f8fafc; color: #475569; border-radius: 0 6px 6px 0;')
    })
    clone.querySelectorAll('.markdown-alert').forEach((alert) => {
      alert.setAttribute('style', 'margin: 16px 0; padding: 12px 16px; border-left: 4px solid #2563eb; background-color: #f8fafc; border-radius: 0 6px 6px 0; color: #1e293b;')
    })

    // Inline headers h1-h6
    clone.querySelectorAll('h1').forEach((h1) => {
      h1.setAttribute('style', 'font-size: 24px; font-weight: 700; color: #0f172a; border-bottom: 1px solid #e2e8f0; padding-bottom: 8px; margin: 24px 0 12px 0;')
    })
    clone.querySelectorAll('h2').forEach((h2) => {
      h2.setAttribute('style', 'font-size: 20px; font-weight: 600; color: #0f172a; border-bottom: 1px solid #f1f5f9; padding-bottom: 6px; margin: 20px 0 10px 0;')
    })
    clone.querySelectorAll('h3').forEach((h3) => {
      h3.setAttribute('style', 'font-size: 16px; font-weight: 600; color: #0f172a; margin: 16px 0 8px 0;')
    })
    clone.querySelectorAll('h4, h5, h6').forEach((h) => {
      h.setAttribute('style', 'font-size: 15px; font-weight: 600; color: #1e293b; margin: 14px 0 6px 0;')
    })

    const htmlContent = sanitizeHtml(clone.innerHTML)
    const plainText = extractCleanPlainText(clone)
    cleanPlainFallback = plainText

    const blobHtml = new Blob([htmlContent], { type: 'text/html' })
    const blobText = new Blob([plainText], { type: 'text/plain' })

    const data = [new ClipboardItem({ 'text/html': blobHtml, 'text/plain': blobText })]
    await navigator.clipboard.write(data)
    return true
  } catch (err) {
    console.warn('Rich text copy fallback:', err)
    try {
      await navigator.clipboard.writeText(cleanPlainFallback || extractCleanPlainText(element))
      return true
    } catch {
      return false
    }
  }
}

// Interactive chrome that must not leak into the exported file.
const EXPORT_CHROME_SELECTORS = [
  '.mdr-code-header',
  '.mdr-code-copy-btn',
  '.mdr-heading-anchor',
  '.mdr-mermaid-header',
  '.mdr-mermaid-controls'
].join(',')

// Oversized images stay remote (mirrors the t5 bg-fetch size cap philosophy):
// a single huge Base64 blob would bloat the single file and risk OOM on save.
const MAX_INLINE_IMAGE_BYTES = 16 * 1024 * 1024

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error || new Error('FileReader failed'))
    reader.readAsDataURL(blob)
  })
}

/** 通过扩展后台读取本地 file:// 栅格图片并转为 data: URL（绕过 file:// 内容脚本 fetch CORS 限制）。 */
function fetchLocalImageDataUrl(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
        resolve(null)
        return
      }
      chrome.runtime.sendMessage({ type: 'bg-fetch-data-url', url }, (resp) => {
        if (chrome.runtime.lastError || !resp?.ok || typeof resp.dataUrl !== 'string') {
          resolve(null)
          return
        }
        resolve(resp.dataUrl)
      })
    } catch {
      resolve(null)
    }
  })
}

/**
 * Inline `<img>` sources as data: URLs so the export opens fully offline.
 * Any failure (CORS, file:// restrictions, oversize, non-raster SVG, network)
 * degrades to keeping the original URL + console warn — export is never blocked (R1-2).
 */
export async function inlineImagesInto(root: HTMLElement, baseHref: string): Promise<void> {
  const imgs = Array.from(root.querySelectorAll('img'))
  await Promise.all(
    imgs.map(async (img) => {
      const src = img.getAttribute('src') || ''
      if (!src || src.startsWith('data:')) return
      let absolute = ''
      try {
        absolute = new URL(src, baseHref).href
      } catch {
        console.warn(`[MarkCraft] export: unresolvable image src, keeping URL: ${src}`)
        return
      }
      if (absolute.startsWith('data:')) return
      try {
        let dataUrl = ''
        if (absolute.startsWith('file:')) {
          dataUrl = (await fetchLocalImageDataUrl(absolute)) || ''
        }
        if (!dataUrl) {
          const res = await fetch(absolute)
          if (!res.ok) throw new Error(`HTTP ${res.status}`)
          const blob = await res.blob()
          if (!blob.size) throw new Error('empty body')
          if (blob.size > MAX_INLINE_IMAGE_BYTES) {
            console.warn(
              `[MarkCraft] export: image over ${(MAX_INLINE_IMAGE_BYTES / 1024 / 1024).toFixed(0)}MB stays remote: ${absolute}`
            )
            return
          }
          dataUrl = await blobToDataUrl(blob)
        }
        // 只内联通过 sanitize 校验的安全栅格 data: URL（防止把 .svg 转为 data:image/svg+xml 后被 sanitize 删掉 src）
        if (!dataUrl || !isSafeUrl(dataUrl)) {
          console.warn(`[MarkCraft] export: non-raster image stays external: ${absolute}`)
          return
        }
        img.setAttribute('src', dataUrl)
        img.removeAttribute('srcset')
      } catch (err) {
        console.warn(`[MarkCraft] export: image inline failed, keeping URL: ${absolute}`, err)
      }
    })
  )
}

// Print stylesheet for the exported file (R1-3):
// A4-friendly margins, no clipped tall code blocks/tables, no orphaned headings, forced light palette.
const EXPORT_PRINT_CSS = `
@media print {
  body { background: #fff !important; color: #111827 !important; padding: 0 !important; display: block !important; }
  .container { background: #fff !important; color: #111827 !important; box-shadow: none !important; border: none !important; border-radius: 0 !important; max-width: none !important; padding: 0 4mm !important; }
  blockquote, figure, tr, img, .mdr-mermaid-block { break-inside: avoid; page-break-inside: avoid; }
  thead { display: table-header-group; }
  pre { white-space: pre-wrap !important; overflow-wrap: anywhere !important; overflow: visible !important; }
  img, svg { max-width: 100% !important; }
  h1, h2, h3 { break-after: avoid; page-break-after: avoid; }
  @page { margin: 12mm; }
}`

/** 剥离 katex.min.css 中指向缺失本地 `fonts/KaTeX_*.woff2` 的 @font-face，避免离线打开时产生 20+ 个 404 控制台报错。 */
function cleanExportKatexCss(css: string): string {
  return css.replace(/@font-face\s*\{[^}]*\}/gi, '')
}

/**
 * Assemble the standalone document. The body ALWAYS passes through the R0
 * sanitize chain; KaTeX layout CSS, highlight.js, alert/task-list/TOC styles,
 * and print CSS are embedded inside `<style>` tags.
 */
export function buildStandaloneHtmlDocument(
  title: string,
  bodyHtml: string,
  options?: { dark?: boolean }
): string {
  const safeTitle = escapeHtml(title) || 'MarkCraft Document'
  let docLang = 'zh-CN'
  try {
    docLang = document.documentElement.lang || navigator.language || 'zh-CN'
  } catch {
    // Non-DOM runtimes (unit checks): keep the default.
  }
  const isDark = Boolean(options?.dark)
  const palette = isDark
    ? {
        pageBg: '#0b0f17',
        cardBg: '#131a26',
        text: '#f1f5f9',
        muted: '#94a3b8',
        border: '#273449',
        codeBg: '#0f172a',
        quoteBg: '#172033',
        thBg: '#1e293b',
        primary: '#60a5fa'
      }
    : {
        pageBg: '#fbfbfb',
        cardBg: '#ffffff',
        text: '#111827',
        muted: '#4b5563',
        border: '#e5e7eb',
        codeBg: '#f8fafc',
        quoteBg: '#f8fafc',
        thBg: '#f9fafb',
        primary: '#2563eb'
      }
  const safeBody = sanitizeHtml(bodyHtml)
  const cleanedKatex = cleanExportKatexCss(katexCss)
  return `<!DOCTYPE html>
<html lang="${escapeHtml(docLang)}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="${isDark ? 'dark light' : 'light dark'}">
  <title>${safeTitle}</title>
  <style>
    :root {
      --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    body {
      margin: 0;
      padding: 40px 20px;
      font-family: var(--font-sans);
      color: ${palette.text};
      background-color: ${palette.pageBg};
      line-height: 1.8;
      display: flex;
      justify-content: center;
    }
    .container {
      max-width: 860px;
      width: 100%;
      background: ${palette.cardBg};
      padding: 40px;
      border-radius: 16px;
      box-shadow: 0 1px 3px rgba(0,0,0,0.06);
      border: 1px solid ${palette.border};
      box-sizing: border-box;
    }
    a { color: ${palette.primary}; }
    a.mdr-link--from-code, a:has(> code:only-child) { text-decoration: none; }
    a code { color: ${palette.primary}; border: 1px solid ${palette.border}; }
    a.mdr-link--bare-path { font-family: var(--font-mono); font-size: 0.9em; background: ${palette.codeBg}; padding: 1px 5px; border-radius: 4px; text-decoration: none; }
    h1, h2, h3, h4, h5, h6 { color: ${palette.text}; font-weight: 600; line-height: 1.35; }
    h1 { font-size: 2em; border-bottom: 1px solid ${palette.border}; padding-bottom: 0.4em; }
    h2 { font-size: 1.5em; border-bottom: 1px solid ${palette.border}; padding-bottom: 0.3em; }
    pre { background: ${palette.codeBg}; padding: 16px; border-radius: 8px; border: 1px solid ${palette.border}; overflow-x: auto; font-family: var(--font-mono); font-size: 13px; }
    code { font-family: var(--font-mono); background: ${palette.codeBg}; padding: 2px 6px; border-radius: 4px; font-size: 0.9em; }
    pre code { background: transparent; padding: 0; }
    .hljs-comment, .hljs-quote { color: #6a737d; font-style: italic; }
    .hljs-keyword, .hljs-selector-tag { color: ${isDark ? '#f472b6' : '#d73a49'}; }
    .hljs-string, .hljs-doctag { color: ${isDark ? '#a5d6ff' : '#032f62'}; }
    .hljs-title, .hljs-section { color: ${isDark ? '#d2a8ff' : '#6f42c1'}; }
    .hljs-number, .hljs-literal { color: ${isDark ? '#79c0ff' : '#005cc5'}; }
    table { width: 100%; border-collapse: collapse; margin: 20px 0; border: 1px solid ${palette.border}; }
    th, td { padding: 10px 14px; border: 1px solid ${palette.border}; text-align: left; }
    th { background-color: ${palette.thBg}; font-weight: 600; }
    blockquote { margin: 20px 0; padding: 10px 20px; border-left: 4px solid ${palette.primary}; background: ${palette.quoteBg}; border-radius: 0 8px 8px 0; color: ${palette.muted}; }
    .markdown-alert { margin: 18px 0; padding: 12px 16px; border-left: 4px solid ${palette.primary}; background: ${palette.quoteBg}; border-radius: 0 8px 8px 0; }
    .markdown-alert-title { display: flex; align-items: center; gap: 6px; font-weight: 600; margin: 0 0 6px 0; }
    .task-list-item { list-style: none; margin-left: -1.4em; }
    .task-list-item-checkbox { margin-right: 0.5em; }
    .mdr-toc { border: 1px solid ${palette.border}; background: ${palette.quoteBg}; border-radius: 10px; padding: 14px 16px; margin: 18px 0; }
    .mdr-toc-title { font-weight: 600; margin-bottom: 8px; }
    .mdr-toc-item { display: block; text-decoration: none; padding: 2px 0; font-size: 14px; }
    .mdr-mermaid-block { margin: 20px 0; text-align: center; overflow-x: auto; }
    img { max-width: 100%; height: auto; border-radius: 8px; }
  </style>
  <style>
${cleanedKatex}
  </style>
  <style>${EXPORT_PRINT_CSS}
  </style>
</head>
<body>
  <div class="container">
    <article class="mdr-content">
      ${safeBody}
    </article>
  </div>
</body>
</html>`
}

function downloadHtmlDocument(title: string, fullHtml: string): void {
  const blob = new Blob([fullHtml], { type: 'text/html;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${(title || 'document').replace(/[/\\?%*:|"<>]/g, '_')}.html`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * Export rendered document as a standalone single-file HTML with embedded styles.
 * String-based entry (kept for compat): sanitized + KaTeX/print CSS, no image
 * inlining (no DOM to resolve against) — prefer `exportElementAsStandaloneHtml`.
 */
export function exportAsStandaloneHtml(title: string, renderedHtml: string): void {
  downloadHtmlDocument(title, buildStandaloneHtmlDocument(title, renderedHtml))
}

/**
 * Export the LIVE article element: rendered Mermaid SVGs are serialized inline
 * (the `renderedHtml` string only holds the pre-render code fence), images are
 * inlined with graceful fallback, interactive chrome is stripped, and the
 * result passes through the R0 sanitize chain. Returns false on failure.
 */
export async function exportElementAsStandaloneHtml(
  title: string,
  element: HTMLElement,
  baseHref?: string
): Promise<boolean> {
  try {
    const clone = element.cloneNode(true) as HTMLElement
    syncCheckboxStates(element, clone)
    clone.querySelectorAll(EXPORT_CHROME_SELECTORS).forEach((el) => el.remove())
    clone.removeAttribute('contenteditable')
    let base = baseHref || ''
    if (!base) {
      try {
        base = document.baseURI || window.location.href
      } catch {
        base = window.location.href
      }
    }
    await inlineImagesInto(clone, base)
    const activeTheme = document.documentElement.dataset.mdrTheme || 'light'
    const dark = activeTheme === 'dark' || activeTheme === 'nordic' || activeTheme === 'dracula'
    downloadHtmlDocument(title, buildStandaloneHtmlDocument(title, clone.innerHTML, { dark }))
    return true
  } catch (err) {
    console.warn('[MarkCraft] export failed:', err)
    return false
  }
}
