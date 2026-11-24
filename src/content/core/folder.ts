import type { TreeNodeItem } from '@/shared/types'
import { loadAnalyzer } from './wasm_analyzer'
import { parseDirectory, type ParsedDirectoryItem } from './wasm_directory'

const MD_EXTENSIONS = ['.md', '.mkd', '.markdown', '.mdx', '.mdc']
const SKIPPED_SCAN_DIRS = new Set(['node_modules', 'target', 'dist', 'build', 'vendor', '__pycache__', '.git'])
const SCAN_CONCURRENCY = 4

function stripQueryHash(url: string): string {
  return url.split('#')[0].split('?')[0]
}

function normalizeDirUrl(url: string): string {
  const clean = stripQueryHash(url)
  return clean.endsWith('/') ? clean : `${clean}/`
}

// 同一目录在筛选、展开和返回上级导航时可能被重复读取；缓存本次页面会话内的响应，避免重复网络往返。
const DIRECTORY_CACHE_TTL_MS = 30_000
const directoryHtmlCache = new Map<string, { expiresAt: number; request: Promise<string> }>()

// 目录读取失败状态：用于区分「空目录」与「读取失败」（如未开启文件访问权限）
let directoryReadFailed = false
let accessGuidanceShown = false
let lastDirectoryError = ''

/** 本会话内是否发生过本地目录读取失败（供 UI 区分空目录与失败状态）。 */
export function hasDirectoryReadFailure(): boolean {
  return directoryReadFailed
}

/** 最近一次目录读取失败的原因（供 UI 展示/重试与日志）。 */
export function getLastDirectoryError(): string {
  return lastDirectoryError
}

/** 清除目录 HTML 缓存（全部或指定 URL），供侧栏重试按钮使用。 */
export function clearDirectoryCache(url?: string): void {
  if (url) {
    const normalizedUrl = url.endsWith('/') ? url : `${url}/`
    directoryHtmlCache.delete(normalizedUrl)
    return
  }
  directoryHtmlCache.clear()
}

function handleDirectoryReadFailure(reason = ''): void {
  directoryReadFailed = true
  if (reason) lastDirectoryError = reason
  if (accessGuidanceShown) return
  accessGuidanceShown = true
  // 最常见原因是扩展未开启「允许访问文件网址」；给出引导而非静默剪掉子目录
  console.warn(
    '[MarkCraft] 本地目录读取失败：请在 chrome://extensions → MarkCraft 详情页开启「允许访问文件网址」。' +
      '未开启时子目录会显示为空。' +
      (reason ? ` 原因：${reason}` : '')
  )
}

function markDirectoryReadSuccess(): void {
  directoryReadFailed = false
  lastDirectoryError = ''
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// file:// 直开冷启动时 background Service Worker 可能尚未唤醒，首条 bg-fetch
// 会因 "Could not establish connection" 被拒；刷新后 SW 已存活所以恢复。
// 这里做有限次重试而非单次失败即判空，避免侧栏随机为空。
const DIRECTORY_FETCH_MAX_ATTEMPTS = 3
const DIRECTORY_FETCH_RETRY_DELAYS_MS = [250, 800]

function sendBgFetch(url: string): Promise<{ ok?: boolean; res?: string; msg?: string }> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'bg-fetch', url }, (res) => {
        // 读取并吞噬 lastError，避免未处理异常；其 message 是重试判据
        const lastErrorMsg = chrome.runtime.lastError?.message || ''
        if (lastErrorMsg) {
          resolve({ ok: false, msg: lastErrorMsg })
          return
        }
        resolve(res || { ok: false, msg: 'empty bg-fetch response' })
      })
    } catch (e) {
      // 扩展上下文失效等同步异常按读取失败处理，不让 Promise 变成 unhandledrejection
      resolve({ ok: false, msg: e instanceof Error ? e.message : String(e) })
    }
  })
}

function fetchDirectoryHtml(url: string): Promise<string> {
  const normalizedUrl = url.endsWith('/') ? url : `${url}/`
  const cached = directoryHtmlCache.get(normalizedUrl)
  if (cached && cached.expiresAt > Date.now()) return cached.request

  const request = (async (): Promise<string> => {
    let lastMsg = ''
    for (let attempt = 1; attempt <= DIRECTORY_FETCH_MAX_ATTEMPTS; attempt += 1) {
      const res = await sendBgFetch(normalizedUrl)
      if (res?.ok) {
        markDirectoryReadSuccess()
        return res.res || ''
      }
      lastMsg = res?.msg || ''
      if (attempt < DIRECTORY_FETCH_MAX_ATTEMPTS) {
        // 中间重试只是 SW 冷启动的预期抖动：debug 即可，最终失败才 warn/error
        console.debug(
          `[MarkCraft] directory fetch failed (attempt ${attempt}/${DIRECTORY_FETCH_MAX_ATTEMPTS}) for ${normalizedUrl}: ${lastMsg || 'unknown error'} — retrying`
        )
        await sleep(DIRECTORY_FETCH_RETRY_DELAYS_MS[attempt - 1] ?? 500)
      }
    }
    handleDirectoryReadFailure(lastMsg)
    console.error(`[MarkCraft] directory fetch gave up after ${DIRECTORY_FETCH_MAX_ATTEMPTS} attempts: ${normalizedUrl} (${lastMsg || 'unknown error'})`)
    return ''
  })()
  directoryHtmlCache.set(normalizedUrl, { expiresAt: Date.now() + DIRECTORY_CACHE_TTL_MS, request })
  request.then((html) => {
    if (!html && directoryHtmlCache.get(normalizedUrl)?.request === request) {
      directoryHtmlCache.delete(normalizedUrl)
    }
  })
  return request
}

export function getParentFolderURL(currentUrl?: string): string {
  const target = stripQueryHash(currentUrl || window.location.href)
  if (target.endsWith('/')) {
    return target
  }
  const lastSlashIndex = target.lastIndexOf('/')
  return lastSlashIndex !== -1 ? `${target.substring(0, lastSlashIndex + 1)}` : `${target}/`
}

/**
 * Get all ancestor folder URLs from a root down to a target file URL
 */
export function getAncestorFolderURLs(rootUrl: string, targetFileUrl: string): string[] {
  const ancestors: string[] = []
  // 先剥离 ?query / #hash 再按尾斜杠规范化根 URL，避免锚点含 '/' 或 /root 误匹配 /root2
  const root = normalizeDirUrl(rootUrl)
  const cleanTarget = stripQueryHash(targetFileUrl)
  if (!cleanTarget.startsWith(root)) return ancestors

  const relative = cleanTarget.substring(root.length)
  const segments = relative.split('/').filter(Boolean)
  // Remove last segment (filename)
  segments.pop()

  let current = root
  for (const seg of segments) {
    current = `${current}${seg}/`
    ancestors.push(current)
  }

  return ancestors
}

/**
 * 祖先目录推导优先走 WASM，失败时回退到上方等价 JS 实现。
 */
export async function resolveAncestorFolderURLs(rootUrl: string, targetFileUrl: string): Promise<string[]> {
  const analyzer = await loadAnalyzer()
  if (analyzer) {
    try {
      const urls = analyzer.ancestor_folder_urls(rootUrl, targetFileUrl)
      if (Array.isArray(urls)) return urls as string[]
    } catch {
      // 回退到 JS 实现
    }
  }
  return getAncestorFolderURLs(rootUrl, targetFileUrl)
}

/**
 * 解析目录 HTML 中的条目：优先走 WASM 过滤（隐藏文件 / 非 Markdown 规则在 Rust 端），
 * 失败时回退到 parseDirectory + 本地过滤。
 */
async function parseDirectoryItems(html: string): Promise<ParsedDirectoryItem[]> {
  const analyzer = await loadAnalyzer()
  if (analyzer) {
    try {
      const filtered = analyzer.filter_directory(html)
      if (Array.isArray(filtered)) return filtered as ParsedDirectoryItem[]
    } catch {
      // 回退到 JS 实现
    }
  }

  return (await parseDirectory(html)).filter((item) => {
    if (item.name.startsWith('.')) return false
    if (item.is_folder) return true
    const lowerName = (item.name || '').toLowerCase()
    return MD_EXTENSIONS.some((ext) => lowerName.endsWith(ext))
  })
}

function extractFolderNameFromUrl(folderUrl: string): string {
  const trimmed = folderUrl.replace(/\/+$/, '')
  const last = trimmed.slice(trimmed.lastIndexOf('/') + 1)
  try {
    return decodeURIComponent(last).toLowerCase()
  } catch {
    return last.toLowerCase()
  }
}

/** 受控并发 + 命中即早停地检查子目录列表，避免在 node_modules/target 等巨型目录引发 SW 请求风暴。 */
async function anySubfolderHasMarkdown(subfolders: string[], depth: number): Promise<boolean> {
  const filtered = subfolders.filter((u) => !SKIPPED_SCAN_DIRS.has(extractFolderNameFromUrl(u)))
  if (filtered.length === 0) return false
  let found = false
  let cursor = 0
  const workers = new Array(Math.min(SCAN_CONCURRENCY, filtered.length)).fill(0).map(async () => {
    while (!found && cursor < filtered.length) {
      const idx = cursor
      cursor += 1
      if (await hasMarkdownContent(filtered[idx], depth + 1)) {
        found = true
      }
    }
  })
  await Promise.all(workers)
  return found
}

/**
 * Check if a folder directly or indirectly contains Markdown files
 */
async function hasMarkdownContent(folderUrl: string, depth = 0): Promise<boolean> {
  if (depth > 2) return true // safeguard max depth
  const url = normalizeDirUrl(folderUrl)
  if (SKIPPED_SCAN_DIRS.has(extractFolderNameFromUrl(url))) return false

  try {
    const html = await fetchDirectoryHtml(url)
    if (!html) return false

    // 单页扫描（Markdown 判定与子目录收集）优先走 WASM
    const analyzer = await loadAnalyzer()
    if (analyzer) {
      try {
        const scan = analyzer.scan_directory(html, url) as
          | { has_markdown?: boolean; subfolders?: string[] }
          | null
        if (scan && typeof scan.has_markdown === 'boolean' && Array.isArray(scan.subfolders)) {
          if (scan.has_markdown) return true
          if (scan.subfolders.length > 0) {
            return await anySubfolderHasMarkdown(scan.subfolders, depth)
          }
          return false
        }
      } catch {
        // 回退到 JS 实现
      }
    }

    const subfolders: string[] = []

    for (const item of await parseDirectory(html)) {
      const name = item.name
      if (name.startsWith('.')) continue
      const isFolder = item.is_folder
      const lowerName = (name || '').toLowerCase()

      if (!isFolder && MD_EXTENSIONS.some((ext) => lowerName.endsWith(ext))) {
        return true
      }

      if (isFolder) {
        subfolders.push(`${url}${item.path}`)
      }
    }

    if (subfolders.length > 0) {
      return await anySubfolderHasMarkdown(subfolders, depth)
    }

    return false
  } catch {
    return false
  }
}

export async function fetchDirectory(
  dirUrl?: string,
  expandedSet?: Set<string>,
  activeHref?: string
): Promise<TreeNodeItem[]> {
  const url = dirUrl ? normalizeDirUrl(dirUrl) : getParentFolderURL()
  let html = ''

  try {
    html = await fetchDirectoryHtml(url)
  } catch (e) {
    console.error('[MarkCraft] Failed to fetch directory:', e)
    return []
  }

  // 仅当请求的正是当前目录页自身时才回退读取 document.body.outerHTML，
  // 防止子目录拉取失败时把根目录 HTML 错塞进子目录造成无限套娃
  const currentPageClean = stripQueryHash(window.location.href)
  if (!html && window.location.pathname.endsWith('/') && normalizeDirUrl(currentPageClean) === url) {
    html = document.body.outerHTML
  }

  if (!html) {
    return []
  }

  const rawItems: any[] = []
  for (const item of await parseDirectoryItems(html)) {
    const name = item.name
    const isFolder = item.is_folder
    const lowerName = (name || '').toLowerCase()

    if (name.startsWith('.')) {
      continue
    }

    if (!isFolder && !MD_EXTENSIONS.some((ext) => lowerName.endsWith(ext))) {
      continue
    }

    rawItems.push({
      name,
      path: item.path,
      isFolder,
      size: item.size,
      sizeUnit: item.size_unit,
      timestamp: item.timestamp,
      date: new Date(item.date),
      parentPath: url
    })
  }

  const checkedItems = await Promise.all(
    rawItems.map(async (item) => {
      if (item.isFolder) {
        const containsMd = await hasMarkdownContent(`${item.parentPath}${item.path}`)
        return containsMd ? item : null
      }
      return item
    })
  )

  const validItems = checkedItems.filter(Boolean)
  const currentHref = stripQueryHash(activeHref || window.location.href)
  const nodes = mapToTreeNodes(validItems, currentHref)

  // Recursively expand nodes in expandedSet
  if (expandedSet && expandedSet.size > 0) {
    await Promise.all(
      nodes.map(async (node) => {
        const folderUrl = node.href.endsWith('/') ? node.href : `${node.href}/`
        if (node.isFolder && (expandedSet.has(node.href) || expandedSet.has(folderUrl))) {
          node.expanded = true
          node.children = await fetchDirectory(node.href, expandedSet, currentHref)
        }
      })
    )
  }

  return nodes
}

export function mapToTreeNodes(items: any[], activeHref?: string): TreeNodeItem[] {
  const cleanActive = activeHref ? stripQueryHash(activeHref) : ''
  return items.map((item, idx) => {
    const name = String(item.name).trim()
    const href = `${item.parentPath}${item.path}`
    return {
      id: idx,
      content: name,
      isFolder: item.isFolder,
      href,
      size: item.size,
      sizeUnit: item.sizeUnit,
      modifiedDate: item.timestamp,
      date: item.date,
      active: cleanActive ? stripQueryHash(href) === cleanActive : false,
      expanded: false,
      leafExpandable: item.isFolder,
      isHiddenFile: name.startsWith('.'),
      parentPath: item.parentPath
    }
  })
}
