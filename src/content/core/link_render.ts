/**
 * 本地文件路径与 URL 自动识别及规范化渲染辅助模块（纯逻辑，零 DOM 依赖，便于单测）。
 *
 * 覆盖四类真实 Markdown 写作场景：
 * 1. Markdown 显式本地链接：`[`reference/rust-cuda`](file:///Users/...)`、`<file:///...>`
 * 2. 正文裸 `file://` URL：`file:///Users/zfj/work/doc.md`
 * 3. 行内代码包裹的纯 URL 或本地绝对路径：`` `https://github.com/Rust-GPU/rust-cuda` ``、`` `/Users/zfj/work/foo.rs` ``
 * 4. 正文裸本地绝对路径：`/Users/zfj/work/foo.rs`、`C:\Users\alice\notes.md`
 */

export type LinkKind = 'local' | 'external'

export interface InlineCodeLinkMatch {
  href: string
  kind: LinkKind
  /** 仅本地路径提供：解码后的本机可读路径（用于 title 提示与剪贴板回退） */
  displayPath?: string
}

export type TextPathSegment =
  | { type: 'text'; text: string }
  | { type: 'path'; text: string; href: string; displayPath: string }

/**
 * 常见 Unix/macOS 真实系统根目录白名单（区分大小写）。
 * 用严格根目录前缀过滤，避免把 Web 路由（如 `/api/v1/users`、`/assets/logo.svg`）
 * 或正则字面量（如 `/foo/bar/g`）误判为本机文件路径。
 */
const UNIX_ROOT_DIRS =
  'Users|home|Volumes|Applications|Library|System|private|tmp|var|etc|opt|usr|bin|sbin|mnt|media|srv|root|proc|dev'

const UNIX_ABS_PATH_RE = new RegExp(`^\\/(?:${UNIX_ROOT_DIRS})(?:\\/[^\\r\\n]*)?$`)
const WIN_ABS_PATH_RE = /^[A-Za-z]:[\\/][^\r\n]*$/

/** 行内代码中若含 Shell 元字符或命令行参数标记，则视为命令而非纯文件路径 */
const SHELL_META_RE = /[;|&$`<>*"'?]|\s--?[A-Za-z0-9]/

/** 分离末尾的 `#fragment` 或编辑器风格的 `:line` / `:line:col` 行号后缀 */
function splitPathAndFragment(raw: string): { pathPart: string; hash: string } {
  const hashIdx = raw.indexOf('#')
  if (hashIdx !== -1) {
    return { pathPart: raw.slice(0, hashIdx), hash: raw.slice(hashIdx) }
  }
  // 匹配 `/path/to/file.rs:42` 或 `C:\path\file.rs:42:8`（避免误伤 Windows 盘符 `C:`）
  const lineColMatch = /:(\d+)(?::\d+)?$/.exec(raw)
  if (lineColMatch && lineColMatch.index > 2) {
    return {
      pathPart: raw.slice(0, lineColMatch.index),
      hash: `#L${lineColMatch[1]}`
    }
  }
  return { pathPart: raw, hash: '' }
}

/** 对路径单段做安全百分号编码（保留已合法的 `%XX` 转义避免二次编码） */
function encodePathSegment(segment: string): string {
  return segment.replace(/%(?![0-9A-Fa-f]{2})|[^A-Za-z0-9\-._~!$&'()*+,;=:@%]/g, (ch) =>
    encodeURIComponent(ch)
  )
}

/**
 * 将已验证的本地绝对路径（Unix 系统根路径或 Windows 盘符路径）规范化为 `file:///` URL。
 * 不符合本机路径格式返回 null。
 */
export function localPathToFileUrl(rawPath: string): string | null {
  const trimmed = rawPath.trim()
  if (!trimmed || /[\x00-\x1f\r\n]/.test(trimmed)) return null

  const { pathPart, hash } = splitPathAndFragment(trimmed)
  if (!pathPart) return null

  if (WIN_ABS_PATH_RE.test(pathPart)) {
    const normalized = pathPart.replace(/\\/g, '/')
    const drive = normalized.slice(0, 2) // e.g. "C:"
    const rest = normalized.slice(2).replace(/^\/+/, '')
    const encodedRest = rest
      ? rest
          .split('/')
          .map(encodePathSegment)
          .join('/')
      : ''
    return `file:///${drive}/${encodedRest}${hash}`
  }

  if (UNIX_ABS_PATH_RE.test(pathPart)) {
    const segments = pathPart.split('/').map(encodePathSegment)
    return `file://${segments.join('/')}${hash}`
  }

  return null
}

/** 将 `file://` URL 解码为面向用户的本机可读路径（保留 `#anchor` 行号/锚点）。 */
export function decodeFileUrlPath(fileUrl: string): string {
  const trimmed = fileUrl.trim()
  if (trimmed.slice(0, 7).toLowerCase() !== 'file://') return trimmed
  const hashIdx = trimmed.indexOf('#')
  const hash = hashIdx !== -1 ? trimmed.slice(hashIdx) : ''
  const beforeHash = hashIdx !== -1 ? trimmed.slice(0, hashIdx) : trimmed
  let rest = beforeHash.slice(7).split('?')[0]
  if (rest.slice(0, 10).toLowerCase() === 'localhost/') {
    rest = rest.slice(9)
  }
  try {
    rest = decodeURIComponent(rest)
  } catch {
    // 保留原样
  }
  if (/^\/[A-Za-z]:\//.test(rest)) {
    rest = rest.slice(1)
  }
  return `${rest}${hash}`
}

/** 识别 `href` 所属展示类型：`file:` 为本地链接，`http:`/`https:`/`mailto:` 为外链，其余返回 null。 */
export function classifyLinkHref(href: string): LinkKind | null {
  const cleaned = href.replace(/[\x00-\x20]+/g, '').trim()
  if (!cleaned) return null
  const lower = cleaned.toLowerCase()
  if (lower.startsWith('file:')) return 'local'
  if (lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('mailto:')) {
    return 'external'
  }
  return null
}

/**
 * 判断行内代码（`` `...` ``）的完整内容是否为可渲染链接的 URL 或本地绝对路径。
 * 严格要求整段内容本身就是一个合法 URL 或单一路径，避免误伤命令/代码片段。
 */
export function parseInlineCodeLink(rawCode: string): InlineCodeLinkMatch | null {
  const trimmed = rawCode.trim()
  if (!trimmed || /[\x00-\x1f\r\n]/.test(trimmed)) return null

  const lower = trimmed.toLowerCase()

  // 1. 显式 http(s):// URL
  if (lower.startsWith('https://') || lower.startsWith('http://')) {
    if (/\s/.test(trimmed)) return null
    try {
      const parsed = new URL(trimmed)
      if (!parsed.hostname || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) return null
      return { href: trimmed, kind: 'external' }
    } catch {
      return null
    }
  }

  // 2. 显式 file:// URL（仅允许本机绝对路径 file:///... 或 file://localhost/...，拒绝空根与远端 UNC 主机）
  if (lower.startsWith('file://')) {
    if (/\s/.test(trimmed)) return null
    const afterScheme = trimmed.slice(7)
    const isLocalhost = afterScheme.toLowerCase().startsWith('localhost/')
    if (!afterScheme.startsWith('/') && !isLocalhost) {
      return null
    }
    const pathBody = isLocalhost ? afterScheme.slice(10) : afterScheme.slice(1)
    if (!pathBody) return null
    return {
      href: trimmed,
      kind: 'local',
      displayPath: decodeFileUrlPath(trimmed)
    }
  }

  // 3. 显式 mailto: URL
  if (lower.startsWith('mailto:')) {
    if (/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(trimmed)) {
      return { href: trimmed, kind: 'external' }
    }
    return null
  }

  // 4. 本地绝对路径（Unix OS 根路径 / Windows 盘符路径）
  if (SHELL_META_RE.test(trimmed)) return null
  const fileUrl = localPathToFileUrl(trimmed)
  if (fileUrl) {
    return {
      href: fileUrl,
      kind: 'local',
      displayPath: trimmed
    }
  }

  return null
}

/** 裸 URL / 裸本地路径结尾需剥离的自然语言标点 */
const TRAILING_PUNCT_RE = /[)）\]】}」』》>"'”’.,;:。，；：、!！?？]+$/

/** linkify-it 对 http(s):// 裸链接容易误吞的中文/全角收尾标点 */
const TRAILING_CJK_LINK_PUNCT_RE = /[。，、；：！？）】【》」』”’]+$/

/**
 * 剥离 `linkify-it` 误吞到裸 URL 末尾的中文全角标点（如 `https://a.com/b。` 中的 `。`）。
 * 无尾随全角标点时返回 null。
 */
export function splitTrailingCjkLinkPunctuation(
  text: string
): { url: string; trailing: string } | null {
  const m = TRAILING_CJK_LINK_PUNCT_RE.exec(text)
  if (!m || m.index === 0) return null
  const url = text.slice(0, m.index)
  if (!url) return null
  return { url, trailing: m[0] }
}

/**
 * `markdown-it` linkify-it 自定义 `file:` 协议校验器：
 * 识别正文中裸写的 `file:///...` 与 `file://localhost/...`，并精准止步于中英文标点之前。
 */
export function validateFileLinkify(text: string, pos: number): number {
  const tail = text.slice(pos)
  if (!/^\/\/(?:\/|localhost\/)/i.test(tail)) return 0
  const m = /^\/\/[^\s<>"'`()（）[\]【】{}，。、；：！？]+/.exec(tail)
  if (!m) return 0
  const cleaned = m[0].replace(TRAILING_PUNCT_RE, '')
  if (cleaned.length <= 3) return 0
  return cleaned.length
}

/** 允许出现在裸本地路径左侧的边界字符（避免命中 `https://host/Users/a` 或 `foo/tmp/bar`） */
function isValidPathBoundaryBefore(ch: string | undefined): boolean {
  if (!ch) return true
  if (/[\s([（【{「『《"'“‘:,，；;、：=]/.test(ch)) return true
  // 允许紧跟在中日韩文字之后（如 `位于/Users/zfj/a.md`）
  return /[\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff]/.test(ch)
}

const BARE_LOCAL_PATH_RE = new RegExp(
  `(?:\\/(?:${UNIX_ROOT_DIRS})\\/[^\\s<>"'\`()（）[\\]【】{}，。、；：！？]+|[A-Za-z]:[\\\\/][^\\s<>"'\`()（）[\\]【】{}，。、；：！？]+)`,
  'g'
)

/**
 * 将普通正文文本按其中的裸本地绝对路径切分为普通文本与路径段。
 * 无命中时直接返回 null，便于调用方零分配跳过。
 */
export function splitTextWithLocalPaths(text: string): TextPathSegment[] | null {
  if (!text || (!text.includes('/') && !text.includes('\\'))) return null

  BARE_LOCAL_PATH_RE.lastIndex = 0
  const segments: TextPathSegment[] = []
  let lastIndex = 0
  let matchedAny = false

  let match: RegExpExecArray | null
  while ((match = BARE_LOCAL_PATH_RE.exec(text)) !== null) {
    const start = match.index
    const prevChar = start > 0 ? text[start - 1] : undefined
    if (!isValidPathBoundaryBefore(prevChar)) continue

    const raw = match[0]
    const cleaned = raw.replace(TRAILING_PUNCT_RE, '')
    if (!cleaned || SHELL_META_RE.test(cleaned)) continue

    const fileUrl = localPathToFileUrl(cleaned)
    if (!fileUrl) continue

    matchedAny = true
    if (start > lastIndex) {
      segments.push({ type: 'text', text: text.slice(lastIndex, start) })
    }
    segments.push({
      type: 'path',
      text: cleaned,
      href: fileUrl,
      displayPath: cleaned
    })
    lastIndex = start + cleaned.length
  }

  if (!matchedAny) return null
  if (lastIndex < text.length) {
    segments.push({ type: 'text', text: text.slice(lastIndex) })
  }
  return segments
}
