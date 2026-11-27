import MarkdownIt from 'markdown-it'
import hljs from 'highlight.js'
import katexPlugin from '@traptitech/markdown-it-katex'
import { alert as alertPlugin } from '@mdit/plugin-alert'
import taskListsPlugin from 'markdown-it-task-lists'
import multimdTablePlugin from 'markdown-it-multimd-table'
import { full as emojiPlugin } from 'markdown-it-emoji'
import subPlugin from 'markdown-it-sub'
import supPlugin from 'markdown-it-sup'
import insPlugin from 'markdown-it-ins'
import markPlugin from 'markdown-it-mark'
import deflistPlugin from 'markdown-it-deflist'
import { t } from '@/shared/i18n'
import abbrPlugin from 'markdown-it-abbr'
import footnotePlugin from 'markdown-it-footnote'
import mermaid from 'mermaid'
import { isSafeUrl } from './sanitize'
import {
  classifyLinkHref,
  decodeFileUrlPath,
  parseInlineCodeLink,
  splitTextWithLocalPaths,
  splitTrailingCjkLinkPunctuation,
  validateFileLinkify
} from './link_render'

let mdInstance: MarkdownIt | null = null
// 当前实例对应的插件签名；设置变化时按需重建渲染器
let activeSignature = ''
// Mermaid 经 highlight 钩子渲染，需在钩子内感知开关状态
let mermaidEnabled = true

const DARK_THEMES = new Set(['dark', 'nordic', 'dracula'])

// [TOC] 独占段落 → 渲染占位容器（App 随后用大纲数据填充条目；使用 class 支持多个 [TOC] 块）
function tocPlugin(md: MarkdownIt): void {
  md.core.ruler.push('mdr_toc_placeholder', (state) => {
    for (let i = state.tokens.length - 2; i >= 0; i--) {
      const token = state.tokens[i]
      if (
        token.type === 'paragraph_open' &&
        state.tokens[i + 1].type === 'inline' &&
        /^\[toc\]$/i.test(state.tokens[i + 1].content.trim())
      ) {
        const html = new state.Token('html_block', '', 0)
        html.content = `<div class="mdr-toc"><div class="mdr-toc-title">${md.utils.escapeHtml(
          t('ui_toc_title', '目录')
        )}</div></div>`
        state.tokens.splice(i, 3, html)
      }
    }
  })
}

/**
 * 轻量 YAML FrontMatter 插件：在文档首行解析 `--- ... ---` 元数据块，
 * 渲染为转义安全的属性表格（避免 `---` 被误判为 Setext H2 污染正文与大纲）。
 */
function frontMatterPlugin(md: MarkdownIt): void {
  md.block.ruler.before('hr', 'mdr_front_matter', (state, startLine, endLine, silent) => {
    if (startLine !== 0) return false
    const startPos = state.bMarks[startLine] + state.tShift[startLine]
    const firstLine = state.src.slice(startPos, state.eMarks[startLine]).trim()
    if (firstLine !== '---') return false

    let nextLine = startLine + 1
    let foundClose = false
    while (nextLine < endLine) {
      const pos = state.bMarks[nextLine] + state.tShift[nextLine]
      const lineText = state.src.slice(pos, state.eMarks[nextLine]).trim()
      if (lineText === '---' || lineText === '...') {
        foundClose = true
        break
      }
      nextLine += 1
    }
    if (!foundClose || nextLine === startLine + 1) return false
    if (silent) return true

    const rows: Array<[string, string]> = []
    for (let i = startLine + 1; i < nextLine; i += 1) {
      const line = state.src.slice(state.bMarks[i], state.eMarks[i])
      const colonIdx = line.indexOf(':')
      if (colonIdx > 0) {
        const key = line.slice(0, colonIdx).trim()
        const val = line.slice(colonIdx + 1).trim()
        if (key) rows.push([key, val])
      } else if (rows.length > 0 && line.trim()) {
        rows[rows.length - 1][1] = rows[rows.length - 1][1]
          ? `${rows[rows.length - 1][1]}\n${line.trim()}`
          : line.trim()
      }
    }

    const token = state.push('html_block', '', 0)
    if (rows.length > 0) {
      const trs = rows
        .map(
          ([k, v]) =>
            `<tr><th>${md.utils.escapeHtml(k)}</th><td class="mdr-front-matter__scalar">${md.utils.escapeHtml(v)}</td></tr>`
        )
        .join('')
      token.content = `<table class="mdr-front-matter"><tbody>${trs}</tbody></table>\n`
    } else {
      token.content = ''
    }
    state.line = nextLine + 1
    return true
  })
}

/**
 * 本地文件路径与 URL 渲染增强插件：
 * 1. 为 `file://` 与外链 `http(s)://` 标注语义类名、解码后的本地路径提示及安全打开属性；
 * 2. 当 Linkify 开启时，把行内代码包裹的纯 URL / 本地绝对路径（如 `` `https://...` ``、`` `/Users/...` ``）
 *    以及正文裸写本地绝对路径渲染为可点击链接，同时附加 `data-mdr-inline-code-link` / `data-mdr-auto-path`
 *    标记确保 WYSIWYG 编辑保存时无损还原原 Markdown 语法。
 */
function localPathAndUrlPlugin(md: MarkdownIt, enableAutoLink: boolean): void {
  const addClass = (token: { attrGet(n: string): string | null; attrSet(n: string, v: string): void }, cls: string) => {
    const existing = token.attrGet('class') || ''
    const list = existing ? existing.split(/\s+/) : []
    for (const part of cls.split(/\s+/)) {
      if (part && !list.includes(part)) list.push(part)
    }
    token.attrSet('class', list.join(' '))
  }

  const annotateLinkOpen = (
    token: { attrGet(n: string): string | null; attrSet(n: string, v: string): void },
    href: string,
    overrideDisplayPath?: string
  ) => {
    const kind = classifyLinkHref(href)
    if (kind === 'local') {
      const displayPath = overrideDisplayPath || decodeFileUrlPath(href)
      addClass(token, 'mdr-link mdr-link--local')
      token.attrSet('data-mdr-local-path', displayPath)
      if (!token.attrGet('title')) {
        token.attrSet('title', displayPath)
      }
    } else if (kind === 'external') {
      addClass(token, 'mdr-link mdr-link--external')
      if (/^https?:\/\//i.test(href)) {
        token.attrSet('target', '_blank')
        token.attrSet('rel', 'noopener noreferrer')
      }
    }
  }

  md.core.ruler.push('mdr_local_path_and_url', (state) => {
    for (const blockToken of state.tokens) {
      if (blockToken.type !== 'inline' || !blockToken.children || blockToken.children.length === 0) {
        continue
      }

      const children = blockToken.children
      const nextChildren: typeof blockToken.children = []
      let linkDepth = 0

      for (let i = 0; i < children.length; i += 1) {
        const child = children[i]

        // 修正 linkify-it 对裸 http(s):// URL 误吞中文全角标点（如 `https://.../rust-cuda。`）
        if (
          child.type === 'link_open' &&
          child.markup === 'linkify' &&
          i + 2 < children.length &&
          children[i + 1].type === 'text' &&
          children[i + 2].type === 'link_close'
        ) {
          const textTok = children[i + 1]
          const closeTok = children[i + 2]
          const split = splitTrailingCjkLinkPunctuation(textTok.content)
          if (split) {
            const rawHref = child.attrGet('href') || ''
            // 若 linkify 自动对中文标点做了百分比编码，从 href 尾部对应剥离
            let cleanHref = split.url
            if (/^mailto:/i.test(rawHref) && !/^mailto:/i.test(cleanHref)) {
              cleanHref = `mailto:${cleanHref}`
            }
            if (isSafeUrl(cleanHref)) {
              child.attrSet('href', cleanHref)
              textTok.content = split.url
              annotateLinkOpen(child, cleanHref)
              const tailTok = new state.Token('text', '', 0)
              tailTok.content = split.trailing
              nextChildren.push(child, textTok, closeTok, tailTok)
              i += 2
              continue
            }
          }
        }

        if (child.type === 'link_open') {
          const href = child.attrGet('href') || ''
          annotateLinkOpen(child, href)
          linkDepth += 1
          nextChildren.push(child)
          continue
        }

        if (child.type === 'link_close') {
          linkDepth = Math.max(0, linkDepth - 1)
          nextChildren.push(child)
          continue
        }

        // 仅在不在已有 <a> 内时自动转换行内代码 URL/路径与裸本地路径，防止嵌套 <a>
        if (enableAutoLink && linkDepth === 0 && child.type === 'code_inline') {
          const match = parseInlineCodeLink(child.content)
          if (match) {
            const open = new state.Token('link_open', 'a', 1)
            open.attrSet('href', match.href)
            open.attrSet('data-mdr-inline-code-link', '1')
            addClass(open, 'mdr-link--from-code')
            annotateLinkOpen(open, match.href, match.displayPath)

            const close = new state.Token('link_close', 'a', -1)
            nextChildren.push(open, child, close)
            continue
          }
        }

        if (enableAutoLink && linkDepth === 0 && child.type === 'text') {
          const segments = splitTextWithLocalPaths(child.content)
          if (segments) {
            for (const seg of segments) {
              if (seg.type === 'text') {
                const textTok = new state.Token('text', '', 0)
                textTok.content = seg.text
                nextChildren.push(textTok)
              } else {
                const open = new state.Token('link_open', 'a', 1)
                open.attrSet('href', seg.href)
                open.attrSet('data-mdr-auto-path', '1')
                addClass(open, 'mdr-link--bare-path')
                annotateLinkOpen(open, seg.href, seg.displayPath)

                const label = new state.Token('text', '', 0)
                label.content = seg.text

                const close = new state.Token('link_close', 'a', -1)
                nextChildren.push(open, label, close)
              }
            }
            continue
          }
        }

        nextChildren.push(child)
      }

      blockToken.children = nextChildren
    }
  })
}

export function initMarkdownRenderer(activePlugins?: string[]): MarkdownIt {
  // undefined 表示未指定（默认全部启用）；显式传入空数组 `[]` 表示全部关闭
  const enableAll = activePlugins === undefined
  const enabled = new Set(activePlugins ?? [])
  const isEnabled = (name: string) => enableAll || enabled.has(name)
  mermaidEnabled = isEnabled('Mermaid')
  const linkifyEnabled = isEnabled('Linkify')

  const md: MarkdownIt = new MarkdownIt({
    // 安全：内容脚本按设计渲染不可信的远程/本地文档。html:false 使源文档中的
    // 原始 HTML 被转义为纯文本展示，渲染产物只包含渲染器自身生成的标记，
    // 配合 v-html 也不会注入宿主页可执行的脚本（raw HTML 渲染不支持且默认关闭）。
    html: false,
    // Linkify 开关
    linkify: linkifyEnabled,
    typographer: true,
    highlight: (str, lang) => {
      const safeLang = lang ? md.utils.escapeHtml(lang.trim().split(/\s+/)[0]) : ''
      if (lang && hljs.getLanguage(lang)) {
        try {
          return `<pre class="hljs"><code class="hljs language-${safeLang}">${hljs.highlight(str, { language: lang, ignoreIllegals: true }).value}</code></pre>`
        } catch (__) {}
      }
      const clsAttr = safeLang ? ` class="language-${safeLang}"` : ''
      return `<pre class="hljs"><code${clsAttr}>${md.utils.escapeHtml(str)}</code></pre>`
    }
  })

  // 放行安全白名单协议（含 file:/// 本地路径与 mailto:/tel:），仍严格封禁 javascript:/vbscript:/data:text/html
  md.validateLink = (url: string) => isSafeUrl(url)

  // 关闭 fuzzyLink 避免 main.rs / index.md / app.py 等文件名被误转为 http://main.rs，
  // 同时注册 file: 协议使正文中裸写的 file:///... 也可被 linkify 自动识别
  md.linkify.set({ fuzzyLink: false, fuzzyEmail: true, fuzzyIP: false })
  md.linkify.add('file:', {
    validate: validateFileLinkify,
    normalize(match: { url: string; raw: string }) {
      match.url = match.raw
    }
  })

  // Mermaid 围栏直接输出独立块容器 `.mdr-mermaid-block`（不包进 `<pre><code>`），
  // 彻底解决复制按钮复制 SVG 源码、富文本复制嵌套损坏以及导出结构错位问题
  const defaultFence = md.renderer.rules.fence
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx]
    const info = (token.info || '').trim().split(/\s+/)[0].toLowerCase()
    if (mermaidEnabled && info === 'mermaid') {
      const escaped = md.utils.escapeHtml(token.content)
      return `<div class="mdr-mermaid-block"><div class="mermaid" data-mermaid-source="${escaped}">${escaped}</div></div>\n`
    }
    if (defaultFence) {
      return defaultFence(tokens, idx, options, env, self)
    }
    return self.renderToken(tokens, idx, options)
  }

  // 按设置注册扩展插件
  if (isEnabled('FrontMatter')) md.use(frontMatterPlugin)
  if (isEnabled('Emoji')) md.use(emojiPlugin)
  if (isEnabled('Sub')) md.use(subPlugin)
  if (isEnabled('Sup')) md.use(supPlugin)
  if (isEnabled('Ins')) md.use(insPlugin)
  if (isEnabled('Mark')) md.use(markPlugin)
  md.use(deflistPlugin)
  md.use(abbrPlugin)
  md.use(footnotePlugin)
  // 安全关键：禁止 `labelAfter: true`，该选项会把未转义的 raw `token.content` 拼进
  // html_inline（绕过 html:false 并破坏含行内语法的任务项）；关闭 labelAfter 后保持纯安全渲染
  if (isEnabled('TaskLists')) md.use(taskListsPlugin, { enabled: true, label: false })
  if (isEnabled('MultimdTable')) md.use(multimdTablePlugin, { multiline: true, rowspan: true, headerless: true })
  if (isEnabled('Alert')) md.use(alertPlugin)
  if (isEnabled('Katex')) md.use(katexPlugin, { throwOnError: false, errorColor: '#cc0000' })
  if (isEnabled('TOC')) md.use(tocPlugin)
  md.use(localPathAndUrlPlugin, linkifyEnabled)

  mdInstance = md
  return md
}

export function renderMarkdown(rawText: string, activePlugins?: string[]): string {
  if (activePlugins === undefined) {
    // 未指定插件集合：沿用现有实例（首调用时以全启用初始化）
    if (!mdInstance) {
      initMarkdownRenderer()
    }
    return mdInstance!.render(rawText)
  }

  const signature = `explicit:${[...activePlugins].sort().join(',')}`
  if (!mdInstance || signature !== activeSignature) {
    initMarkdownRenderer(activePlugins)
    activeSignature = signature
  }
  return mdInstance!.render(rawText)
}

export async function renderMermaidDiagrams() {
  if (!mermaidEnabled) return
  try {
    const activeTheme = document.documentElement.dataset.mdrTheme || 'light'
    mermaid.initialize({
      startOnLoad: false,
      theme: DARK_THEMES.has(activeTheme) ? 'dark' : 'default',
      // 安全：strict（默认值）保持 Mermaid 对图标签内 HTML/事件的净化，
      // 防止图表源码中的内嵌标记在宿主页执行。
      securityLevel: 'strict'
    })
    await mermaid.run({
      querySelector: '.mermaid'
    })
  } catch (e) {
    console.warn('Mermaid rendering failed:', e)
  }
}

/**
 * 主题切换后重建图表：mermaid.initialize 的主题在渲染时固定，
 * 已渲染（data-processed）的图表需先从 data-mermaid-source 还原源码再重绘，
 * 使配色立即跟随新主题。
 */
export async function rerenderMermaidDiagrams() {
  if (!mermaidEnabled) return
  document.querySelectorAll<HTMLElement>('.mermaid[data-mermaid-source]').forEach((el) => {
    if (!el.dataset.processed) return
    const source = el.getAttribute('data-mermaid-source') || ''
    el.removeAttribute('data-processed')
    el.textContent = source
  })
  await renderMermaidDiagrams()
}
