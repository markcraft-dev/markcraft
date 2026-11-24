// 文件夹全文检索 JS 封装（R7）：Rust WASM 倒排索引优先，WASM 不可用时
// 走下方等价 JS 回退。内容一律经 bg-fetch（`fetchDocContent`）获取，
// 满足 file:// 友好要求；单文件截断 200KB（R7 风险注记），防索引内存爆炸。
import type { TreeNodeItem } from '@/shared/types'
import { loadAnalyzer } from './wasm_analyzer'
import { fetchDocContent } from './doc-url'

export interface FulltextHit {
  href: string
  title: string
  snippet: string
  /** 摘要内的命中区间（字符下标 [start, end)），供转义后包 <mark> */
  highlights: Array<[number, number]>
  score: number
}

export type FulltextState = 'idle' | 'indexing' | 'ready' | 'empty' | 'unsupported'

export interface FulltextStatus {
  state: FulltextState
  /** 工作区文件总数 */
  total: number
  /** 已收录进索引的文档数 */
  indexed: number
}

/** 单文件送入索引前的截断（字符数）：真实文档远小于此值，防超大文件撑爆内存。 */
export const FULLTEXT_MAX_CHARS_PER_DOC = 200_000
/** 全文 tab 默认返回条数（与 Rust DEFAULT_LIMIT 对齐）。 */
export const FULLTEXT_LIMIT = 20
/** 正文拉取并发：太高会冲垮冷启动的 background worker，太低则 200 文件太慢。 */
const FETCH_CONCURRENCY = 6
/** 搜索防抖由调用方（palette）负责；此处仅记录单次检索耗时供验收观察。 */

interface IndexedDoc {
  href: string
  title: string
  body: string
}

const TITLE_WEIGHT = 5
const BODY_WEIGHT = 1
const SNIPPET_RADIUS = 60

/** 排除 CJK 标点/全角空格 0x3000..=0x303F（与 Rust `fulltext.rs` 保持一致）。 */
function isCjk(code: number): boolean {
  return (
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff)
  )
}

function isLatinToken(token: string): boolean {
  return token.length > 0 && /^[a-z0-9]+$/.test(token)
}

function toAsciiLowerChar(ch: string): string | null {
  const code = ch.charCodeAt(0)
  if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) return ch
  if (code >= 65 && code <= 90) return String.fromCharCode(code + 32)
  return null
}

/** 分词（与 Rust `tokenize` 同规则）：按原始码位遍历，仅对 ASCII 做 1:1 小写，杜绝 `İ` 等展开漂移。 */
export function tokenizeFulltext(text: string): string[] {
  const tokens: string[] = []
  let latin = ''
  for (const ch of text) {
    const ascii = ch.length === 1 ? toAsciiLowerChar(ch) : null
    if (ascii !== null) {
      latin += ascii
      continue
    }
    if (latin) {
      tokens.push(latin)
      latin = ''
    }
    const code = ch.codePointAt(0) ?? 0
    if (isCjk(code)) tokens.push(ch)
  }
  if (latin) tokens.push(latin)
  return tokens
}

function tokenizeWithSpans(text: string): Array<[string, number, number]> {
  const spans: Array<[string, number, number]> = []
  let latin = ''
  let latinStart = 0
  let idx = 0
  for (const ch of text) {
    const ascii = ch.length === 1 ? toAsciiLowerChar(ch) : null
    if (ascii !== null) {
      if (!latin) latinStart = idx
      latin += ascii
    } else {
      if (latin) {
        spans.push([latin, latinStart, idx])
        latin = ''
      }
      const code = ch.codePointAt(0) ?? 0
      if (isCjk(code)) spans.push([ch, idx, idx + 1])
    }
    idx += 1
  }
  if (latin) spans.push([latin, latinStart, idx])
  return spans
}

// ---------- JS 回退索引（与 Rust 同算法，WASM 不可用时启用） ----------

interface FallbackPosting {
  doc: number
  title: number
  body: number
}

let fallbackDocs: IndexedDoc[] = []
let fallbackPostings = new Map<string, FallbackPosting[]>()

function fallbackBuild(docs: IndexedDoc[]): void {
  fallbackDocs = docs
  fallbackPostings = new Map()
  docs.forEach((doc, docIdx) => {
    const titleCounts = new Map<string, number>()
    for (const t of tokenizeFulltext(doc.title)) titleCounts.set(t, (titleCounts.get(t) ?? 0) + 1)
    const bodyCounts = new Map<string, number>()
    for (const t of tokenizeFulltext(doc.body)) bodyCounts.set(t, (bodyCounts.get(t) ?? 0) + 1)
    for (const [token, count] of titleCounts) {
      let list = fallbackPostings.get(token)
      if (!list) {
        list = []
        fallbackPostings.set(token, list)
      }
      list.push({ doc: docIdx, title: count, body: 0 })
    }
    for (const [token, count] of bodyCounts) {
      let list = fallbackPostings.get(token)
      const last = list && list.length > 0 ? list[list.length - 1] : undefined
      if (last && last.doc === docIdx) {
        last.body = count
      } else if (list) {
        list.push({ doc: docIdx, title: 0, body: count })
      } else {
        fallbackPostings.set(token, [{ doc: docIdx, title: 0, body: count }])
      }
    }
  })
}

function fallbackMatchSpans(docIdx: number, queryTokens: string[]): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  for (const [token, s, e] of tokenizeWithSpans(fallbackDocs[docIdx].body)) {
    for (const q of queryTokens) {
      if (token === q || (isLatinToken(q) && token.startsWith(q))) {
        spans.push([s, e])
        break
      }
    }
  }
  return spans.sort((a, b) => a[0] - b[0] || a[1] - b[1])
}

function fallbackSnippet(docIdx: number, queryTokens: string[]): { snippet: string; highlights: Array<[number, number]> } {
  const chars = Array.from(fallbackDocs[docIdx].body)
  if (chars.length === 0) return { snippet: '', highlights: [] }
  const spans = fallbackMatchSpans(docIdx, queryTokens)
  if (spans.length === 0) {
    return { snippet: chars.slice(0, SNIPPET_RADIUS).join(''), highlights: [] }
  }
  const firstStart = Math.min(spans[0][0], chars.length)
  const winStart = Math.max(0, firstStart - SNIPPET_RADIUS)
  const winEnd = Math.min(chars.length, firstStart + SNIPPET_RADIUS)
  const highlights: Array<[number, number]> = []
  for (const [s, e] of spans) {
    if (e <= winStart || s >= winEnd) continue
    highlights.push([Math.max(s, winStart) - winStart, Math.min(e, winEnd) - winStart])
  }
  return { snippet: chars.slice(winStart, winEnd).join(''), highlights }
}

function fallbackSearch(query: string, limit: number): FulltextHit[] {
  const tokens = tokenizeFulltext(query)
  if (tokens.length === 0) return []
  const unique = [...new Set(tokens)]
  const scores = new Map<number, number>()
  const scoredKeys = new Set<string>()
  const scoreList = (key: string, list: FallbackPosting[]) => {
    if (scoredKeys.has(key)) return
    scoredKeys.add(key)
    for (const p of list) {
      scores.set(p.doc, (scores.get(p.doc) ?? 0) + p.title * TITLE_WEIGHT + p.body * BODY_WEIGHT)
    }
  }
  for (const q of unique) {
    const exactList = fallbackPostings.get(q)
    if (exactList) scoreList(q, exactList)
    if (isLatinToken(q)) {
      for (const [token, list] of fallbackPostings) {
        if (token.length > q.length && token.startsWith(q)) {
          scoreList(token, list)
        }
      }
    }
  }
  const safeLimit = Math.min(Math.max(1, Math.trunc(limit) || FULLTEXT_LIMIT), 50)
  return [...scores.entries()]
    .filter(([, s]) => s > 0)
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1]
      const ha = fallbackDocs[a[0]].href
      const hb = fallbackDocs[b[0]].href
      return ha < hb ? -1 : ha > hb ? 1 : 0
    })
    .slice(0, safeLimit)
    .map(([docIdx, score]) => {
      const { snippet, highlights } = fallbackSnippet(docIdx, tokens)
      return { href: fallbackDocs[docIdx].href, title: fallbackDocs[docIdx].title, snippet, highlights, score }
    })
}

// ---------- 摘要转义 + 高亮（R0 兼容的安全构造） ----------

/**
 * 摘要 HTML 渲染：按字符区间逐段转义后再包 `<mark>`。
 * 输出只含转义文本与 `<mark>` 标签，不含任何原文 HTML——
 * R0 `sanitize.ts` 落地后可再包一层，当前已是安全构造。
 */
export function renderSnippetHtml(snippet: string, highlights: Array<[number, number]>): string {
  const chars = Array.from(snippet)
  const escape = (s: string): string =>
    s.replace(/[&<>"']/g, (ch) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] || ch
    ))
  const ranges = [...highlights]
    .filter(([s, e]) => Number.isInteger(s) && Number.isInteger(e) && s < e)
    .map(([s, e]) => [Math.max(0, s), Math.min(chars.length, e)] as [number, number])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1])
  let html = ''
  let cursor = 0
  for (const [s, e] of ranges) {
    if (s < cursor) continue // 重叠区间跳过，避免 <mark> 嵌套
    html += escape(chars.slice(cursor, s).join(''))
    html += `<mark class="mdr-ft-mark">${escape(chars.slice(s, e).join(''))}</mark>`
    cursor = e
  }
  html += escape(chars.slice(cursor).join(''))
  return html
}

// ---------- 索引编排（抓取 → 建索引 → 查询） ----------

let cachedSignature = ''
let inFlightSignature = ''
let cachedDocs: IndexedDoc[] = []
let cachedTotal = 0
let cachedIndexed = 0
let indexState: FulltextState = 'idle'
let indexFlight: Promise<FulltextStatus> | null = null
let wasmAvailable: boolean | null = null
const progressListeners = new Set<(status: FulltextStatus) => void>()

function emitProgress(): void {
  const snap = getFulltextStatus()
  progressListeners.forEach((fn) => {
    try {
      fn(snap)
    } catch {
      // ignore listener error
    }
  })
}

/** 文档内容被保存或外部变更时使当前索引失效，下次检索自动重建以命中最新正文。 */
export function invalidateFulltextIndex(): void {
  cachedSignature = ''
  if (!indexFlight && indexState === 'ready') {
    indexState = 'idle'
  }
}

export function isFulltextSupported(): boolean {
  return window.location.protocol === 'file:'
}

export function getFulltextStatus(): FulltextStatus {
  return { state: indexState, total: cachedTotal, indexed: cachedIndexed }
}

function flattenFileEntries(nodes: TreeNodeItem[]): Array<{ href: string; title: string }> {
  const out: Array<{ href: string; title: string }> = []
  const seen = new Set<string>()
  const walk = (items: TreeNodeItem[]): void => {
    for (const item of items) {
      if (item.isFolder) {
        if (item.children) walk(item.children)
        continue
      }
      if (item.href && !seen.has(item.href)) {
        seen.add(item.href)
        out.push({ href: item.href, title: item.content || item.href.split('/').pop() || 'Markdown' })
      }
    }
  }
  walk(nodes)
  return out
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T, idx: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const workers = new Array(Math.min(limit, items.length)).fill(0).map(async () => {
    while (cursor < items.length) {
      const idx = cursor
      cursor += 1
      results[idx] = await fn(items[idx], idx)
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * 确保全文索引就绪：工作区签名不变则直接复用；否则经 bg-fetch 拉取正文
 * （WASM 常驻索引优先，不可用则 JS 回退索引）。并发安全：若索引期间工作区变更，
 * 当前 flight 结束后自动衔接重建，且不污染进行中的进度计数。
 */
export function ensureFulltextIndex(
  files: TreeNodeItem[],
  onProgress?: (status: FulltextStatus) => void
): Promise<FulltextStatus> {
  if (onProgress) progressListeners.add(onProgress)
  const cleanup = () => {
    if (onProgress) progressListeners.delete(onProgress)
  }

  if (!isFulltextSupported()) {
    indexState = 'unsupported'
    const st = getFulltextStatus()
    onProgress?.(st)
    cleanup()
    return Promise.resolve(st)
  }
  const entries = flattenFileEntries(files)
  const signature = entries.map((e) => e.href).sort().join('\n')

  if (indexFlight) {
    // 已有建索引在途：不覆写 cachedTotal/indexState；若工作区变化则在结束后串联重建
    const prevFlight = indexFlight
    if (signature !== inFlightSignature) {
      return prevFlight.then(() => {
        cleanup()
        return ensureFulltextIndex(files, onProgress)
      })
    }
    onProgress?.(getFulltextStatus())
    return prevFlight.finally(cleanup)
  }

  cachedTotal = entries.length
  if (entries.length === 0) {
    cachedIndexed = 0
    cachedSignature = ''
    indexState = 'empty'
    const st = getFulltextStatus()
    onProgress?.(st)
    cleanup()
    return Promise.resolve(st)
  }
  if (signature === cachedSignature && indexState === 'ready') {
    const st = getFulltextStatus()
    onProgress?.(st)
    cleanup()
    return Promise.resolve(st)
  }

  indexState = 'indexing'
  cachedIndexed = 0
  inFlightSignature = signature
  emitProgress()

  indexFlight = (async (): Promise<FulltextStatus> => {
    try {
      const bodies = await mapPool(entries, FETCH_CONCURRENCY, async (entry) => {
        const text = await fetchDocContent(entry.href)
        cachedIndexed += 1
        emitProgress()
        return text ?? ''
      })
      const docs: IndexedDoc[] = entries.map((entry, i) => ({
        href: entry.href,
        title: entry.title,
        body: bodies[i].slice(0, FULLTEXT_MAX_CHARS_PER_DOC)
      }))
      let built: number | null = null
      try {
        const analyzer = await loadAnalyzer()
        if (analyzer && typeof analyzer.fulltext_index_build === 'function') {
          const count = analyzer.fulltext_index_build(docs)
          if (typeof count === 'number') {
            built = count
            wasmAvailable = true
          }
        }
      } catch {
        // 掉入 JS 回退
      }
      if (built === null) {
        wasmAvailable = false
        fallbackBuild(docs)
        built = docs.length
      } else {
        // 清理旧 JS 回退表，保留 cachedDocs 供运行期 WASM 意外失败时惰性重建
        fallbackDocs = []
        fallbackPostings = new Map()
      }
      cachedDocs = docs
      cachedSignature = signature
      cachedIndexed = built
      indexState = 'ready'
      emitProgress()
      return getFulltextStatus()
    } catch (e) {
      console.warn('[MarkCraft] fulltext index build failed:', e)
      cachedSignature = ''
      indexState = 'idle'
      emitProgress()
      return getFulltextStatus()
    } finally {
      indexFlight = null
      inFlightSignature = ''
    }
  })()
  return indexFlight.finally(cleanup)
}

export interface FulltextSearchResult {
  hits: FulltextHit[]
  /** 单次检索耗时（ms，索引查询本身，不含抓取建索引） */
  elapsedMs: number
  /** 是否走了 WASM（false = JS 回退） */
  viaWasm: boolean
}

/** 全文检索：索引未就绪时返回空命中（调用方先 `ensureFulltextIndex`）。 */
export async function searchFulltext(query: string, limit = FULLTEXT_LIMIT): Promise<FulltextSearchResult> {
  const started = performance.now()
  if (indexState !== 'ready' || !query.trim()) {
    return { hits: [], elapsedMs: 0, viaWasm: wasmAvailable === true }
  }
  const safeLimit = Math.min(Math.max(1, Math.trunc(limit) || FULLTEXT_LIMIT), 50)
  if (wasmAvailable) {
    try {
      const analyzer = await loadAnalyzer()
      if (analyzer && typeof analyzer.fulltext_search === 'function') {
        const raw = analyzer.fulltext_search(query, safeLimit)
        if (Array.isArray(raw)) {
          return {
            hits: raw as FulltextHit[],
            elapsedMs: performance.now() - started,
            viaWasm: true
          }
        }
      }
    } catch {
      wasmAvailable = false
    }
  }
  // WASM 查询期异常时惰性构建 JS 回退索引，避免对空表检索静默返回 0 命中
  if (fallbackDocs.length === 0 && cachedDocs.length > 0) {
    fallbackBuild(cachedDocs)
  }
  return { hits: fallbackSearch(query, safeLimit), elapsedMs: performance.now() - started, viaWasm: false }
}
