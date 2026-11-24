// Service Worker for MarkCraft

import { fileUrlToNativePath } from '../content/core/native-save'

// 单次写入内容上限（UTF-8 字节数，预留 JSON 包装余量后严格小于宿主 64 MiB 帧上限）
const NATIVE_SAVE_MAX_CONTENT_BYTES = 60 * 1024 * 1024
// 宿主响应基础超时：按内容长度放大（与内容侧 native-save.ts 口径一致）
const NATIVE_SAVE_BASE_TIMEOUT_MS = 4_000

// bg-fetch 响应上限（字节数）：流式截断，避免 SW 把 GB 级文件整块读入内存
const BG_FETCH_MAX_RESPONSE_BYTES = 16 * 1024 * 1024
// 本地图片转 data: URL 的大小上限（供离线 HTML 导出内联 file:// 图片）
const BG_FETCH_IMAGE_MAX_BYTES = 12 * 1024 * 1024
const BG_FETCH_ALLOWED_PROTOCOLS = ['file:', 'http:', 'https:']
const BG_FETCH_MARKDOWN_EXTS = ['.md', '.markdown', '.mdx', '.mkd', '.mdc']
const SAFE_RASTER_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon'
])

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isAllowedFileFetchTarget(targetUrl: URL): boolean {
  const cleanPath = targetUrl.pathname.toLowerCase()
  if (cleanPath.endsWith('/')) return true
  return BG_FETCH_MARKDOWN_EXTS.some((ext) => cleanPath.endsWith(ext))
}

function isAbsoluteNativePath(p: string): boolean {
  // 支持 POSIX `/...` 与 Windows `C:/...` / `C:\...`
  return p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)
}

/** 校验 native-save 请求的发送方是否确为 file:// 页面（防远程 http(s) 页伪造 sourceUrl 覆写本机文件）。 */
function isAllowedNativeSaveSender(sender: chrome.runtime.MessageSender): boolean {
  const senderUrl = sender.url || sender.tab?.url || ''
  return senderUrl.startsWith('file://')
}

/** 校验 bg-fetch 的协议与发送方来源边界：远程页面不得越权读取 file:// 或跨源读取其他站点。 */
function isAllowedBgFetch(targetUrl: URL, sender: chrome.runtime.MessageSender): boolean {
  if (!BG_FETCH_ALLOWED_PROTOCOLS.includes(targetUrl.protocol)) return false
  const senderUrl = sender.url || sender.tab?.url || ''
  if (!senderUrl) return false
  let parsedSender: URL
  try {
    parsedSender = new URL(senderUrl)
  } catch {
    return false
  }
  if (targetUrl.protocol === 'file:') {
    return parsedSender.protocol === 'file:' && isAllowedFileFetchTarget(targetUrl)
  }
  if (parsedSender.protocol === 'http:' || parsedSender.protocol === 'https:') {
    return targetUrl.origin === parsedSender.origin
  }
  // 扩展页面（如 options/popup）或 file:// 页面不经 bg-fetch 拉取任意远程资源
  return false
}

/** 流式读取 fetch 响应并在超出字节预算时立即取消，避免大文件撑爆 SW 内存。 */
async function readResponseWithByteCap(
  response: Response,
  maxBytes: number
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; msg: string }> {
  const contentLength = Number.parseInt(response.headers.get('content-length') || '', 10)
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    try {
      await response.body?.cancel()
    } catch {
      // ignore cancel error
    }
    return { ok: false, msg: 'response too large' }
  }
  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer())
    if (buf.byteLength > maxBytes) return { ok: false, msg: 'response too large' }
    return { ok: true, bytes: buf }
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel()
          return { ok: false, msg: 'response too large' }
        }
        chunks.push(value)
      }
    }
  } finally {
    reader.releaseLock()
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, bytes: merged }
}

function uint8ToBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)))
  }
  return btoa(parts.join(''))
}

function inferImageMimeFromPath(pathname: string): string {
  const lower = pathname.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.avif')) return 'image/avif'
  if (lower.endsWith('.bmp')) return 'image/bmp'
  if (lower.endsWith('.ico')) return 'image/x-icon'
  return ''
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || typeof request !== 'object') return false
  const senderId = (sender as { id?: string }).id
  if (senderId !== chrome.runtime.id) return false

  if (request.type === 'bg-fetch' || request.action === 'bg-fetch') {
    const rawUrl = request.url || request.data?.url
    let targetUrl: URL | null = null
    try {
      targetUrl = new URL(String(rawUrl))
    } catch {
      targetUrl = null
    }
    if (!targetUrl || !isAllowedBgFetch(targetUrl, sender)) {
      sendResponse({ ok: false, msg: 'bg-fetch request rejected' })
      return false
    }
    ;(async () => {
      try {
        const response = await fetch(targetUrl.href)
        const isOk = response.ok || response.status === 0
        if (!isOk) {
          sendResponse({ ok: false, msg: `HTTP ${response.status}`, status: response.status })
          return
        }
        const read = await readResponseWithByteCap(response, BG_FETCH_MAX_RESPONSE_BYTES)
        if (!read.ok) {
          sendResponse({ ok: false, msg: read.msg })
          return
        }
        const text = new TextDecoder('utf-8').decode(read.bytes)
        sendResponse({ ok: true, res: text, status: response.status })
      } catch (e) {
        sendResponse({ ok: false, msg: errMsg(e) })
      }
    })()
    return true
  }

  if (request.type === 'bg-fetch-data-url') {
    // 仅供 file:// 文档离线导出内联本地栅格图片使用
    const senderUrl = sender.url || sender.tab?.url || ''
    let targetUrl: URL | null = null
    try {
      targetUrl = new URL(String(request.url || ''))
    } catch {
      targetUrl = null
    }
    if (!senderUrl.startsWith('file://') || !targetUrl || targetUrl.protocol !== 'file:') {
      sendResponse({ ok: false, msg: 'bg-fetch-data-url rejected' })
      return false
    }
    ;(async () => {
      try {
        const response = await fetch(targetUrl.href)
        if (!response.ok && response.status !== 0) {
          sendResponse({ ok: false, msg: `HTTP ${response.status}` })
          return
        }
        const rawMime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
        const mime = SAFE_RASTER_IMAGE_MIMES.has(rawMime)
          ? rawMime
          : inferImageMimeFromPath(targetUrl.pathname)
        if (!SAFE_RASTER_IMAGE_MIMES.has(mime)) {
          sendResponse({ ok: false, msg: 'unsupported image mime' })
          return
        }
        const read = await readResponseWithByteCap(response, BG_FETCH_IMAGE_MAX_BYTES)
        if (!read.ok || read.bytes.byteLength === 0) {
          sendResponse({ ok: false, msg: read.ok ? 'empty image' : read.msg })
          return
        }
        sendResponse({ ok: true, dataUrl: `data:${mime};base64,${uint8ToBase64(read.bytes)}` })
      } catch (e) {
        sendResponse({ ok: false, msg: errMsg(e) })
      }
    })()
    return true
  }

  if (request.type === 'native-save') {
    // 内容脚本不能直连 connectNative，由 SW 中继到本机写入宿主。
    // 纵深防御：验证 Chrome 提供的 sender.url 为 file://、UTF-8 字节上限与绝对路径推导一致性。
    let responded = false
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined
    const respond = (msg: unknown) => {
      if (!responded) {
        responded = true
        if (timeoutTimer !== undefined) clearTimeout(timeoutTimer)
        sendResponse(msg)
      }
    }
    const path = typeof request.path === 'string' ? request.path : ''
    const content = typeof request.content === 'string' ? request.content : null
    const sourceUrl = typeof request.sourceUrl === 'string' ? request.sourceUrl : ''
    const contentBytes = content !== null ? new TextEncoder().encode(content).byteLength : 0

    if (
      !isAllowedNativeSaveSender(sender) ||
      content === null ||
      contentBytes > NATIVE_SAVE_MAX_CONTENT_BYTES ||
      !sourceUrl.startsWith('file://') ||
      !isAbsoluteNativePath(path) ||
      path !== fileUrlToNativePath(sourceUrl)
    ) {
      respond({ ok: false, error: 'native-save request rejected' })
      return false
    }

    try {
      const port = chrome.runtime.connectNative('com.markcraft.filewriter')
      port.onMessage.addListener((msg) => {
        respond(msg)
        port.disconnect()
      })
      port.onDisconnect.addListener(() => {
        const err = chrome.runtime.lastError?.message
        respond({ ok: false, error: err || 'native host disconnected' })
      })
      const timeoutMs = Math.min(
        60_000,
        NATIVE_SAVE_BASE_TIMEOUT_MS + Math.floor(contentBytes / 1_000_000) * 2_000
      )
      timeoutTimer = setTimeout(() => {
        try {
          port.disconnect()
        } catch {
          // 已断开
        }
        respond({ ok: false, error: 'native host timeout' })
      }, timeoutMs)
      port.postMessage({ path, content })
    } catch (e) {
      respond({ ok: false, error: errMsg(e) })
    }
    return true
  }

  if (
    request.type === 'bg-task' ||
    request.action === 'bg-task' ||
    request.action === 'open-options-page' ||
    request.type === 'open-options-page'
  ) {
    ;(async () => {
      try {
        await chrome.runtime.openOptionsPage()
        sendResponse({ ok: true })
      } catch (e) {
        sendResponse({ ok: false, msg: errMsg(e) })
      }
    })()
    return true
  }

  return false
})

// Shortcut command handlers（非 Markdown 标签页无接收方，静默忽略连接异常避免 SW 未捕获 rejection）
chrome.commands.onCommand.addListener(async (command) => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (tab?.id !== undefined) {
      await chrome.tabs.sendMessage(tab.id, { type: 'command', command })
    }
  } catch {
    // 非 MarkCraft 接管页无 content script 接收器，静默忽略
  }
})
