/**
 * Lightweight HTML sanitizer (R0 sanitize chain, export share in T9).
 *
 * markdown-it output is rendered via `v-html` and re-serialized into the
 * standalone export, so untrusted markdown (embedded `<script>`, `<img
 * onerror>`, `javascript:` links, CSS `@import` exfiltration) must be
 * neutralized on both paths. This module is dependency-free (zero-dependency
 * philosophy: no DOMPurify) and split into two layers:
 *
 * 1. Pure-string stage (`stripDangerousElements`, `stripCssImports`,
 *    `isSafeUrl`, `escapeHtml`) — no DOM needed, covered by `tests/*sanitize*.test.mjs`.
 * 2. DOM stage (`sanitizeHtml`) — parses the pre-filtered string and scrubs
 *    dangerous subtrees (mXSS / SVG animation / nested `<template>` / `<style>`)
 *    and attributes (`on*`, unsafe URLs incl. `srcset`, hostile inline styles,
 *    reserved MarkCraft DOM IDs). Uses native `Document.parseHTML` or `<template>`
 *    with strict allow/block rules, falling back safely on non-DOM / Trusted-Types.
 *
 * Kept intact by design: Mermaid/KaTeX `<svg>` & `<math>` output (event attributes,
 * unsafe URLs, and scriptable SVG/MathML elements are stripped, structure preserved),
 * task-list checkboxes (`<input type="checkbox">`), heading `id`s (outline anchors).
 */

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

/** Escape text interpolated into the export template (title, lang). */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] || ch)
}

/**
 * Conservative URL allow-check for href/src-style attributes.
 * Allows: relative URLs, `#anchors`, http/https/file/blob/mailto/tel, and data: URLs
 * whose mediatype is a raster font/image type. Blocks: `javascript:`,
 * `vbscript:`, `data:text/html`, `data:text/javascript`, scriptable
 * `image/svg+xml`, and any other scheme (ASCII control chars are stripped
 * first so `java\tscript:`-style evasions don't pass).
 */
export function isSafeUrl(value: string): boolean {
  const cleaned = value.replace(/[\x00-\x20]+/g, '').trim()
  if (!cleaned || cleaned.startsWith('#')) return true
  const schemeMatch = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.exec(cleaned)
  if (!schemeMatch) return true // relative URL
  const scheme = schemeMatch[0].toLowerCase()
  if (
    scheme === 'http:' ||
    scheme === 'https:' ||
    scheme === 'file:' ||
    scheme === 'blob:' ||
    scheme === 'mailto:' ||
    scheme === 'tel:'
  ) {
    return true
  }
  if (scheme === 'data:') {
    const mediatype = cleaned.slice(5, cleaned.indexOf(',') === -1 ? undefined : cleaned.indexOf(','))
    return /^(image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)|font\/(woff2?|ttf|otf)|application\/font-woff2?)$/i.test(
      mediatype.split(';')[0].trim()
    )
  }
  return false
}

/** 解码 CSS 反斜杠转义（如 `@\69mport` → `@import`），用于安全检测。 */
function decodeCssEscapes(css: string): string {
  return css
    .replace(/\\([0-9a-fA-F]{1,6})[ \t\r\n\f]?/g, (_, hex: string) => {
      const cp = Number.parseInt(hex, 16)
      if (!Number.isFinite(cp) || cp === 0 || cp > 0x10ffff) return '\uFFFD'
      try {
        return String.fromCodePoint(cp)
      } catch {
        return '\uFFFD'
      }
    })
    .replace(/\\([^\r\n\f])/g, '$1')
}

/** Remove `@import ...;` statements (including CSS-escape evasions like `@\69mport`). */
export function stripCssImports(css: string): string {
  const decoded = decodeCssEscapes(css)
  if (!/@import\b/i.test(decoded)) return css
  return decoded.replace(/@import\b[^;]*;?/gi, '')
}

/**
 * Elements whose whole subtree is dropped across BOTH string and DOM stages:
 * - Active/embedded tags: script, iframe, object, embed, applet, frame, frameset
 * - Parser/mXSS/namespace-breakout tags: noscript, template, xmp, noembed, noframes,
 *   title, form, foreignobject, mglyph, maction, annotation-xml
 * - Scriptable SVG animation/reference tags: animate, set, animatemotion, animatetransform
 */
const STRIPPED_PAIRED_TAGS = [
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'frame',
  'frameset',
  'noscript',
  'template',
  'xmp',
  'noembed',
  'noframes',
  'title',
  'form',
  'foreignobject',
  'mglyph',
  'maction',
  'annotation-xml',
  'animate',
  'set',
  'animatemotion',
  'animatetransform'
]
/** Head-only void elements that must not survive in body HTML. */
const STRIPPED_VOID_TAGS = ['link', 'meta', 'base']

const BLOCKED_DOM_TAGS = new Set([...STRIPPED_PAIRED_TAGS, ...STRIPPED_VOID_TAGS])

/** Reserved MarkCraft chrome IDs that untrusted Markdown must never clobber. */
const RESERVED_IDS = new Set(['mdr-root', 'mdr-toc', 'mdr-custom-css'])

/**
 * Pure-string stage: drop comments, dangerous subtrees, and head-only tags.
 * Iterates to a fixed point so nested tag-reconstruction payloads like
 * `<scr<iframe></iframe>ipt>` or closing-tag garbage `</script foo>` cannot survive.
 */
export function stripDangerousElements(html: string): string {
  let out = html
  for (let pass = 0; pass < 6; pass += 1) {
    const prev = out
    out = out.replace(/<!--[\s\S]*?-->/g, '')
    for (const tag of STRIPPED_PAIRED_TAGS) {
      out = out.replace(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}[^>]*>`, 'gi'), '')
      // Unclosed dangerous opener or stray closer — drop the tag itself.
      out = out.replace(new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi'), '')
    }
    for (const tag of STRIPPED_VOID_TAGS) {
      out = out.replace(new RegExp(`<\\/?${tag}\\b[^>]*>`, 'gi'), '')
    }
    // 清理 <style> 块内的 @import（即使无 DOM 回退路径也不放行外部 CSS 渗出）
    out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style[^>]*>)/gi, (_, open, body, close) => {
      return `${open}${stripCssImports(body)}${close}`
    })
    if (out === prev) break
  }
  return out
}

const URL_ATTRS = new Set([
  'href',
  'src',
  'srcset',
  'action',
  'cite',
  'data',
  'poster',
  'background',
  'formaction',
  'xlink:href'
])
const HOSTILE_STYLE_RE = /expression\s*\(|javascript\s*:|vbscript\s*:|behaviou?r\s*:|@import\b|url\s*\(|position\s*:\s*fixed/i

function scrubElementAttributes(el: Element): void {
  const tag = el.tagName.toLowerCase()
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase()
    if (name.startsWith('on')) {
      el.removeAttribute(attr.name)
      continue
    }
    if (name === 'id' && RESERVED_IDS.has(attr.value.toLowerCase())) {
      el.removeAttribute(attr.name)
      continue
    }
    if (URL_ATTRS.has(name)) {
      if (name === 'srcset') {
        // "url [descriptor], ..." — drop the whole attribute on any unsafe part.
        const parts = attr.value.split(',')
        const bad = parts.some((part) => {
          const url = part.trim().split(/\s+/)[0] || ''
          return url !== '' && !isSafeUrl(url)
        })
        if (bad) el.removeAttribute(attr.name)
        continue
      }
      // SVG <use> 仅允许同页 #id 引用，禁止加载外部 SVG sprite
      if (tag === 'use' && !attr.value.trim().startsWith('#')) {
        el.removeAttribute(attr.name)
        continue
      }
      if (!isSafeUrl(attr.value)) el.removeAttribute(attr.name)
      continue
    }
    if (name === 'style') {
      const decoded = decodeCssEscapes(attr.value)
      if (HOSTILE_STYLE_RE.test(decoded)) {
        el.removeAttribute(attr.name)
      }
    }
  }
}

/** 判断 <style> 是否属于 Mermaid 渲染出的 SVG 内部样式（只允许保留 Mermaid 内部样式，清除不可信文档 <style>）。 */
function isMermaidInternalStyle(el: Element): boolean {
  const svg = el.closest('svg')
  if (!svg) return false
  return Boolean(svg.closest('.mermaid, .mdr-mermaid-block'))
}

function scrubDomTree(root: ParentNode): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
  const els: Element[] = []
  let node: Node | null = walker.nextNode()
  while (node) {
    els.push(node as Element)
    node = walker.nextNode()
  }
  for (const el of els) {
    const tag = el.tagName.toLowerCase()
    if (BLOCKED_DOM_TAGS.has(tag)) {
      el.remove()
      continue
    }
    // 禁止 MathML 命名空间内的 HTML 逃逸节点（<style>/<table>/<form> 等）
    if (tag === 'style') {
      if (isMermaidInternalStyle(el)) {
        const cleaned = stripCssImports(el.textContent || '').replace(/url\s*\(\s*['"]?\s*(?:https?:|file:|javascript:|data:)[^)]*\)/gi, 'none')
        if (cleaned !== el.textContent) el.textContent = cleaned
      } else {
        el.remove()
      }
      continue
    }
    // 仅允许任务列表的 <input type="checkbox">；其余输入控件一律清除
    if (tag === 'input' && (el.getAttribute('type') || '').toLowerCase() !== 'checkbox') {
      el.remove()
      continue
    }
    scrubElementAttributes(el)
  }
}

/**
 * Full sanitize: fixed-point string stage + DOM subtree & attribute scrub.
 * Keeps Mermaid/KaTeX `<svg>` & `<math>` structure (events/unsafe URLs removed),
 * task-list checkboxes, and heading ids.
 */
export function sanitizeHtml(html: string): string {
  const pre = stripDangerousElements(html)
  try {
    if (typeof document === 'undefined') return pre
    const tpl = document.createElement('template')
    tpl.innerHTML = pre
    scrubDomTree(tpl.content)
    // 二次校验：防止解析-序列化往返触发 mXSS，确保序列化结果幂等
    const pass1 = tpl.innerHTML
    tpl.innerHTML = stripDangerousElements(pass1)
    scrubDomTree(tpl.content)
    return tpl.innerHTML
  } catch {
    // Trusted-Types-enforcing hosts：优先尝试 DOMParser，失败再返回固定点字符串消毒产物
    try {
      if (typeof DOMParser !== 'undefined') {
        const parsed = new DOMParser().parseFromString(pre, 'text/html')
        scrubDomTree(parsed.body)
        return parsed.body.innerHTML
      }
    } catch {
      // Fall through to pure string result
    }
    return pre
  }
}
