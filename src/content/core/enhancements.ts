// MarkCraft DOM Enhancements: Code Block Copy & Image Actions
import type { OutlineItem } from '@/shared/types'
import { t } from '@/shared/i18n'
import { decodeFileUrlPath } from './link_render'

const SVG_NS = 'http://www.w3.org/2000/svg'

/**
 * 用 DOM API 构建复制按钮内容（图标 + 文案）。
 * 不使用 innerHTML：内容脚本运行于宿主页 CSP 环境，启用 Trusted Types 的
 * 页面（如 github.com）会直接抛 TypeError 中断后续增强。
 */
function setCopyButtonContent(btn: HTMLButtonElement, state: 'idle' | 'copied') {
  btn.textContent = ''
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', state === 'copied' ? '2.2' : '1.8')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('style', 'width: 13px; height: 13px;')

  if (state === 'copied') {
    const polyline = document.createElementNS(SVG_NS, 'polyline')
    polyline.setAttribute('points', '20 6 9 17 4 12')
    svg.appendChild(polyline)
  } else {
    const rect = document.createElementNS(SVG_NS, 'rect')
    rect.setAttribute('x', '9')
    rect.setAttribute('y', '9')
    rect.setAttribute('width', '13')
    rect.setAttribute('height', '13')
    rect.setAttribute('rx', '2')
    rect.setAttribute('ry', '2')
    svg.appendChild(rect)

    const path = document.createElementNS(SVG_NS, 'path')
    path.setAttribute('d', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1')
    svg.appendChild(path)
  }

  const label = document.createElement('span')
  label.textContent = state === 'copied' ? t('ui_copied', '已复制') : t('ui_copy', '复制')

  btn.appendChild(svg)
  btn.appendChild(label)
}

export interface EnhanceOptions {
  baseHref?: string
  onAnchorClick?: (hash: string) => void
  onDocLinkClick?: (href: string, anchor?: string) => void
  onLocalPathCopied?: (localPath: string, copied: boolean) => void
}

/**
 * 可靠复制文本到剪贴板：优先使用 Clipboard API（带超时保护避免受限或无焦点环境下挂起），
 * 不可用（如非 HTTPS 局域网 http:// 页面）时回退至临时 textarea + execCommand('copy')。
 */
async function copyTextReliable(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await Promise.race([
        navigator.clipboard.writeText(text),
        new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error('clipboard timeout')), 250))
      ])
      return true
    } catch {
      // 回退至 execCommand
    }
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.top = '-9999px'
    ta.style.opacity = '0'
    ta.style.pointerEvents = 'none'
    document.body.appendChild(ta)
    ta.focus({ preventScroll: true })
    ta.select()
    const ok = document.execCommand('copy')
    ta.remove()
    return ok
  } catch {
    return false
  }
}

function attachCopyHandler(btn: HTMLButtonElement, getText: () => string) {
  let resetTimer: number | null = null
  btn.addEventListener('click', async (e) => {
    e.stopPropagation()
    const textToCopy = getText()
    try {
      await navigator.clipboard.writeText(textToCopy)
      btn.classList.add('copied')
      setCopyButtonContent(btn, 'copied')
      if (resetTimer !== null) window.clearTimeout(resetTimer)
      resetTimer = window.setTimeout(() => {
        resetTimer = null
        btn.classList.remove('copied')
        setCopyButtonContent(btn, 'idle')
      }, 2000)
    } catch (err) {
      console.error('Failed to copy code text:', err)
    }
  })
}

export function enhanceContentBlocks(
  container: HTMLElement,
  onOpenImageModal: (src: string, alt: string) => void,
  getSectionUrl?: (slug: string) => string,
  options?: EnhanceOptions
) {
  if (!container) return

  // 1. Enhance Pre / Code Blocks (不再自绘 macOS 假红绿灯圆点)
  const preElements = container.querySelectorAll('pre')
  preElements.forEach((pre) => {
    if (
      pre.parentElement?.classList.contains('mdr-code-wrapper') ||
      pre.closest('.mdr-mermaid-block')
    ) {
      return
    }

    try {
      const codeEl = pre.querySelector('code')
      let lang = ''
      if (codeEl) {
        const match = codeEl.className.match(/language-([^\s]+)/)
        if (match) {
          lang = match[1].toUpperCase()
        }
      }

      const wrapper = document.createElement('div')
      wrapper.className = 'mdr-code-wrapper'

      const header = document.createElement('div')
      header.className = 'mdr-code-header'

      const left = document.createElement('div')
      left.className = 'mdr-code-header-left'

      const langSpan = document.createElement('span')
      langSpan.className = 'mdr-code-lang'
      langSpan.textContent = lang || 'CODE'
      left.appendChild(langSpan)

      header.appendChild(left)

      const copyBtn = document.createElement('button')
      copyBtn.type = 'button'
      copyBtn.className = 'mdr-code-copy-btn'
      setCopyButtonContent(copyBtn, 'idle')
      attachCopyHandler(copyBtn, () => (codeEl || pre).textContent || '')

      header.appendChild(copyBtn)

      pre.parentNode?.insertBefore(wrapper, pre)
      wrapper.appendChild(header)
      wrapper.appendChild(pre)
    } catch (err) {
      console.warn('[MarkCraft] Code block enhancement failed:', err)
    }
  })

  // 1b. Mermaid 独立块增强：复制按钮读取原始 data-mermaid-source（绝不复制渲染后的 SVG CSS）
  const mermaidBlocks = container.querySelectorAll<HTMLElement>('.mdr-mermaid-block')
  mermaidBlocks.forEach((block) => {
    if (block.querySelector('.mdr-mermaid-header')) return
    const mermaidEl = block.querySelector<HTMLElement>('.mermaid[data-mermaid-source]')
    if (!mermaidEl) return
    try {
      const header = document.createElement('div')
      header.className = 'mdr-mermaid-header mdr-code-header'
      const langSpan = document.createElement('span')
      langSpan.className = 'mdr-code-lang'
      langSpan.textContent = 'MERMAID'
      header.appendChild(langSpan)

      const copyBtn = document.createElement('button')
      copyBtn.type = 'button'
      copyBtn.className = 'mdr-code-copy-btn'
      setCopyButtonContent(copyBtn, 'idle')
      attachCopyHandler(copyBtn, () => mermaidEl.getAttribute('data-mermaid-source') || '')
      header.appendChild(copyBtn)

      block.prepend(header)
    } catch (err) {
      console.warn('[MarkCraft] Mermaid block enhancement failed:', err)
    }
  })

  // 2. Enhance Images（补齐基于当前文档 baseHref 的相对路径解析 + 幂等防重复绑定）
  const baseHref = options?.baseHref || ''
  const imgElements = container.querySelectorAll('img')
  imgElements.forEach((img) => {
    const rawSrc = img.getAttribute('src') || ''
    if (!rawSrc || img.classList.contains('no-enhance')) {
      return
    }
    if (
      baseHref &&
      !rawSrc.startsWith('data:') &&
      !rawSrc.startsWith('blob:') &&
      !/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(rawSrc)
    ) {
      try {
        img.src = new URL(rawSrc, baseHref).href
      } catch {
        // Invalid relative URL: leave unchanged
      }
    }
    if (img.dataset.mdrLightbox === '1') return
    img.dataset.mdrLightbox = '1'
    try {
      img.addEventListener('click', () => {
        if (!img.getAttribute('src')) return
        onOpenImageModal(img.src, img.alt || '')
      })
    } catch (err) {
      console.warn('[MarkCraft] Image enhancement failed:', err)
    }
  })

  // 2b. Enhance Links（拦截页内 `#anchor`、本地 `file://` 与相对文档链接，保证路由与安全体验一致）
  const isLocalPage = typeof window !== 'undefined' && window.location.protocol === 'file:'
  const anchors = container.querySelectorAll<HTMLAnchorElement>('a[href]')
  anchors.forEach((a) => {
    if (a.classList.contains('mdr-heading-anchor') || a.classList.contains('mdr-toc-item')) return
    if (a.dataset.mdrLinkBound === '1') return
    a.dataset.mdrLinkBound = '1'
    const rawHref = a.getAttribute('href') || ''
    if (rawHref.startsWith('#')) {
      if (options?.onAnchorClick) {
        a.addEventListener('click', (e) => {
          e.preventDefault()
          options.onAnchorClick?.(rawHref)
        })
      }
      return
    }

    // 显式 file:// 本地路径链接：
    // - 本地 file:// 页内指向 Markdown 文档 → 原地平滑切换
    // - 本地 file:// 页内指向目录或源码文件 → 新标签打开（不离开当前文档）
    // - 远程 http(s):// 页因浏览器安全沙箱禁止直接导航 file:// → 点击自动复制解码后的本地路径并提示
    if (/^file:/i.test(rawHref)) {
      const localPath = a.getAttribute('data-mdr-local-path') || decodeFileUrlPath(rawHref)
      if (!a.getAttribute('title') && localPath) a.title = localPath
      if (isLocalPage) {
        try {
          const parsed = new URL(rawHref)
          if (options?.onDocLinkClick && /\.(md|markdown|mdx|mkd|mdc)$/i.test(parsed.pathname)) {
            a.addEventListener('click', (e) => {
              if (container.isContentEditable) return
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
              e.preventDefault()
              const targetDoc = parsed.href.split('#')[0]
              options.onDocLinkClick?.(targetDoc, parsed.hash || undefined)
            })
          } else {
            a.target = '_blank'
            a.rel = 'noopener'
          }
        } catch {
          a.target = '_blank'
          a.rel = 'noopener'
        }
      } else {
        a.addEventListener('click', async (e) => {
          if (container.isContentEditable) return
          e.preventDefault()
          const copied = await copyTextReliable(localPath)
          options?.onLocalPathCopied?.(localPath, copied)
        })
      }
      return
    }

    // 外链 http(s):// 默认在新标签安全打开
    if (/^https?:\/\//i.test(rawHref)) {
      if (!a.target) a.target = '_blank'
      if (!a.rel) a.rel = 'noopener noreferrer'
      return
    }

    if (baseHref && !/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(rawHref)) {
      try {
        const resolved = new URL(rawHref, baseHref)
        a.href = resolved.href
        if (options?.onDocLinkClick && /\.(md|markdown|mdx|mkd|mdc)$/i.test(resolved.pathname)) {
          a.addEventListener('click', (e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
            e.preventDefault()
            const targetDoc = resolved.href.split('#')[0]
            options.onDocLinkClick?.(targetDoc, resolved.hash || undefined)
          })
        }
      } catch {
        // Ignore unresolvable relative href
      }
    }
  })

  // 3. Heading anchor links (GitHub 式悬停锚点，点击复制标题链接)
  const headings = container.querySelectorAll('h1, h2, h3, h4, h5, h6')
  headings.forEach((heading) => {
    if (heading.querySelector('.mdr-heading-anchor')) return
    try {
      const anchor = document.createElement('a')
      anchor.className = 'mdr-heading-anchor'
      anchor.title = t('ui_copy_heading_link', '复制标题链接')
      let copyTimer: number | null = null
      anchor.addEventListener('click', async (e) => {
        e.preventDefault()
        e.stopPropagation()
        if (!heading.id) return
        const link = getSectionUrl
          ? getSectionUrl(heading.id)
          : `${location.href.split('#')[0]}#${heading.id}`
        try {
          await navigator.clipboard.writeText(link)
          anchor.classList.add('mdr-anchor-copied')
          if (copyTimer !== null) window.clearTimeout(copyTimer)
          copyTimer = window.setTimeout(() => {
            copyTimer = null
            anchor.classList.remove('mdr-anchor-copied')
          }, 1200)
        } catch {
          // 剪贴板不可用时静默
        }
      })
      heading.prepend(anchor)
    } catch (err) {
      console.warn('[MarkCraft] Heading anchor enhancement failed:', err)
    }
  })
}

/**
 * [TOC] 占位容器填充：支持文档中多个 `[TOC]` 块；点击走平滑锚点跳转以保留 `#mdr-doc=` 路由。
 */
export function renderTocContainer(
  list: OutlineItem[],
  container?: HTMLElement | null,
  onAnchorClick?: (hash: string) => void
) {
  const scope: ParentNode = container || document
  const roots = scope.querySelectorAll('.mdr-toc')
  if (roots.length === 0) return
  roots.forEach((root) => {
    root.querySelectorAll('.mdr-toc-item').forEach((n) => n.remove())
    const frag = document.createDocumentFragment()
    for (const item of list) {
      const a = document.createElement('a')
      a.className = 'mdr-toc-item'
      a.href = item.href
      a.textContent = item.content
      a.style.paddingLeft = `${14 + (item.level - 1) * 14}px`
      if (onAnchorClick) {
        a.addEventListener('click', (e) => {
          e.preventDefault()
          onAnchorClick(item.href)
        })
      }
      frag.appendChild(a)
    }
    root.appendChild(frag)
  })
}
