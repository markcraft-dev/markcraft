import { createApp } from 'vue'
import App from './App.vue'
import { t } from '@/shared/i18n'
import 'katex/dist/katex.min.css'
import 'highlight.js/styles/github.css'
import './styles/markdown.css'
import 'uno.css'

const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown', '.mdx', '.mkd', '.mdc'])

function isMarkdownPath(pathname: string): boolean {
  const cleanPath = pathname.split('?')[0].split('#')[0].toLowerCase()
  const lastDotIndex = cleanPath.lastIndexOf('.')
  if (lastDotIndex === -1) return false
  const ext = cleanPath.slice(lastDotIndex)
  return MARKDOWN_EXTENSIONS.has(ext)
}

function isRawMarkdownDocument(isLocal: boolean, contentType: string | undefined, hasPreformattedContent: boolean): boolean {
  if (isLocal) return true

  // 远程站点经常使用 .md 路径提供已经渲染好的 HTML 页面（例如代码托管平台）。
  // 只有明确返回文本，或明确呈现为原始文本的 <pre> 页面，才交给阅读器接管。
  const normalizedType = contentType?.split(';', 1)[0].trim().toLowerCase()
  if (
    normalizedType === 'text/markdown' ||
    normalizedType === 'text/x-markdown' ||
    normalizedType === 'text/plain'
  ) {
    return true
  }
  return normalizedType === 'application/octet-stream' && hasPreformattedContent
}

/**
 * 识别 Chrome 本地目录列表页（`net/base/resources/dir_header.html`）：
 * 要求同时满足 HTML 文档、目录表格 `#tbody`、以及内联脚本包含 `start(` 和 `addRow(`，
 * 防止包含 `function addRow(){}` 的普通本地 `.html` 页面被误接管。
 */
function looksLikeLocalDirectoryListing(cleanPath: string): boolean {
  const lower = cleanPath.toLowerCase()
  if (lower.endsWith('.html') || lower.endsWith('.htm') || lower.endsWith('.xhtml')) {
    return false
  }
  if (document.contentType !== 'text/html') return false
  if (!document.getElementById('tbody')) return false
  if (!document.getElementById('header') && !document.getElementById('parentDirLinkBox')) {
    return false
  }
  return Array.from(document.scripts).some((script) => {
    const code = script.textContent || ''
    return code.includes('addRow(') && code.includes('start(')
  })
}

function init() {
  // 1. Explicitly ignore non-text / PDF content types and media
  if (
    document.contentType === 'application/pdf' ||
    document.contentType?.startsWith('image/') ||
    document.contentType?.startsWith('video/') ||
    document.contentType?.startsWith('audio/')
  ) {
    return
  }

  const isLocal = window.location.protocol === 'file:'
  const rawPath = window.location.pathname
  const cleanPath = rawPath.split('?')[0].split('#')[0]

  const isMd = isMarkdownPath(cleanPath)
  // 目录判定：尾斜杠或确为 Chrome 目录列表页（不再把 Makefile/LICENSE 等无后缀文件误判为目录）
  const isDir = isLocal && (cleanPath.endsWith('/') || looksLikeLocalDirectoryListing(cleanPath))

  const preElements = Array.from(document.querySelectorAll('pre'))

  // 远程 .md HTML 页面可能是平台渲染结果，不能仅凭后缀覆盖原页面。
  if (isMd && !isRawMarkdownDocument(isLocal, document.contentType, preElements.length > 0)) {
    return
  }

  // If not a markdown file and not a local directory, NEVER touch DOM or inject styles
  if (!isMd && !isDir) {
    return
  }

  // Set required attributes for Markdown Reader stylesheet
  document.documentElement.setAttribute('mdr-loaded', '')
  document.body.classList.add('mdr')

  // Extract raw markdown content from <pre> if viewing a file
  let rawContent = ''

  if (preElements.length > 0) {
    // text/plain 页可能含多个 <pre>（分段正文），全部拼接避免内容缺失
    rawContent = preElements.map((pre) => pre.innerText).join('\n\n')
  } else if (!isDir) {
    rawContent = document.body.innerText
  } else {
    rawContent = `# ${t('ui_folder_doc_title', '文件夹目录')}\n\n${t(
      'ui_folder_doc_body',
      '请在左侧侧边栏中选择要阅读的 Markdown 文件。'
    )}`
  }

  // Create and append root container safely without wiping body.innerHTML
  let rootEl = document.getElementById('mdr-root')
  if (!rootEl) {
    rootEl = document.createElement('div')
    rootEl.id = 'mdr-root'
    document.body.appendChild(rootEl)
  }

  const app = createApp(App, { initialContent: rawContent })
  app.mount(rootEl)
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init)
} else {
  init()
}
