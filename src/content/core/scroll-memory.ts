/**
 * Per-document scroll isolation + restore (Bug1 fix).
 *
 * Problem: switching documents via the sidebar / command palette loads the new
 * markdown in place (bg-fetch + history.pushState, no navigation), so the
 * window keeps document A's scroll offset. Opening an unread document B then
 * starts at the bottom instead of the top, and returning to A loses its place.
 *
 * This module stores one vertical scroll offset per document, keyed by the
 * document URL (hash stripped). Positions are kept in an in-memory map for
 * synchronous read/write during fast doc switches, mirrored to
 * chrome.storage.local (survives reloads, shared across tabs) with a
 * localStorage fallback for contexts without the chrome API.
 *
 * Usage contract (see App.vue):
 * - on scroll: scheduleSaveScrollPosition(activeHref) [debounced]
 * - before switching docs: flushScrollPosition(oldHref) [synchronous save]
 * - after rendering the new doc: loadScrollPosition(newHref) +
 *   restoreScrollPosition(saved) on hit, window.scrollTo(0, 0) on miss
 */

const CHROME_STORAGE_KEY = 'markcraft_scroll_positions'
const LOCAL_STORAGE_KEY = 'markcraft:scroll-positions'
const MAX_ENTRIES = 200
const SAVE_DEBOUNCE_MS = 250
const RESTORE_DELAYS_MS = [0, 40, 90, 160, 260, 420, 700, 1100]

/** In-memory cache: normalized doc key -> scrollY. Source of truth within a session. */
const memoryCache = new Map<string, number>()

let debounceTimer: ReturnType<typeof setTimeout> | null = null
let pendingHref = ''
let chromeHydrated = false
let localHydrated = false
/** 调试清空全量状态并 reload 前置位，阻断 pagehide/unmounted 把旧缓存重新写回存储。 */
let savesSuppressed = false
/** 写操作串行队列：确保 chrome.storage.local 读-合并-写不互相覆盖，也不抹除其他标签页或未水合文档。 */
let chromeWriteChain: Promise<void> = Promise.resolve()

function getChromeStorage(): chrome.storage.LocalStorageArea | null {
  try {
    const g = globalThis as unknown as { chrome?: typeof chrome }
    return g.chrome?.storage?.local ?? null
  } catch {
    return null
  }
}

function hydrateFromLocalStorageOnce(): void {
  if (localHydrated) return
  localHydrated = true
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (isValidSavedY(v) && !memoryCache.has(k)) memoryCache.set(k, v)
      }
    }
  } catch {
    // Private mode or corrupt JSON
  }
}

/**
 * Normalize a document href into a stable storage key.
 * The hash fragment never denotes a different document here (it is used for
 * in-page heading anchors), so it is stripped; query strings are kept.
 */
export function normalizeScrollKey(href: string): string {
  try {
    const url = new URL(href, window.location.href)
    url.hash = ''
    return url.href
  } catch {
    return href.split('#')[0]
  }
}

function trimEntries(entries: Array<[string, number]>): Array<[string, number]> {
  return entries.length > MAX_ENTRIES ? entries.slice(entries.length - MAX_ENTRIES) : entries
}

function trimCache(): Array<[string, number]> {
  return trimEntries(Array.from(memoryCache.entries()))
}

function persistToLocalStorage(): void {
  if (savesSuppressed) return
  try {
    window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(Object.fromEntries(trimCache())))
  } catch {
    // Private mode / quota: memory cache still works for the session.
  }
}

function persistKeyToChromeStorage(key: string, y: number): void {
  if (savesSuppressed) return
  const area = getChromeStorage()
  if (!area) return
  // 读-合并-写：绝不因本页未水合或单文档写入而抹除其他文档/标签页的阅读位置
  chromeWriteChain = chromeWriteChain
    .then(async () => {
      if (savesSuppressed) return
      let merged: Record<string, number> = {}
      try {
        const data = await area.get(CHROME_STORAGE_KEY)
        const stored = (data as Record<string, unknown>)[CHROME_STORAGE_KEY]
        if (stored && typeof stored === 'object') {
          for (const [k, v] of Object.entries(stored as Record<string, unknown>)) {
            if (isValidSavedY(v)) merged[k] = v
          }
        }
      } catch {
        // Ignore read error and merge from memoryCache
      }
      for (const [k, v] of memoryCache.entries()) {
        merged[k] = v
      }
      merged[key] = y
      const trimmed = Object.fromEntries(trimEntries(Object.entries(merged)))
      if (savesSuppressed) return
      await area.set({ [CHROME_STORAGE_KEY]: trimmed })
    })
    .catch(() => {
      // Extension context invalidated: ignore, localStorage copy remains.
    })
}

function isValidSavedY(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** 清空内存滚动缓存并抑制当前页面生命周期内的后续写入（供 debug 全量重置调用）。 */
export function resetScrollMemoryAndSuppressSaves(): void {
  savesSuppressed = true
  pendingHref = ''
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  memoryCache.clear()
}

/** Read the live window scroll offset. */
export function readCurrentScrollY(): number {
  try {
    return window.scrollY ?? document.documentElement.scrollTop ?? document.body?.scrollTop ?? 0
  } catch {
    return 0
  }
}

/**
 * Synchronously remember `scrollY` for `href` in memory + localStorage,
 * and merge-mirror it to chrome.storage.local.
 */
export function saveScrollPosition(href: string, scrollY: number): void {
  if (!href || savesSuppressed) return
  hydrateFromLocalStorageOnce()
  const key = normalizeScrollKey(href)
  const y = Math.max(0, Math.round(scrollY))
  memoryCache.delete(key)
  memoryCache.set(key, y)
  while (memoryCache.size > MAX_ENTRIES) {
    const oldest = memoryCache.keys().next()
    if (oldest.done) break
    memoryCache.delete(oldest.value)
  }
  persistToLocalStorage()
  persistKeyToChromeStorage(key, y)
}

/**
 * Debounced wrapper around saveScrollPosition that captures the live window
 * offset. Attach to the window scroll listener; the write lands ~250ms after
 * scrolling settles so rapid scroll events don't thrash storage.
 */
export function scheduleSaveScrollPosition(href: string): void {
  if (!href || savesSuppressed) return
  pendingHref = href
  if (debounceTimer !== null) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    const target = pendingHref
    pendingHref = ''
    saveScrollPosition(target, readCurrentScrollY())
  }, SAVE_DEBOUNCE_MS)
}

/**
 * Immediately persist the live window offset for `href` (default: the pending
 * debounced href, else the current location). Cancels any pending debounced
 * write first so a switch can't be preceded by a stale delayed write.
 */
export function flushScrollPosition(href?: string): void {
  if (savesSuppressed) return
  const target = href || pendingHref || window.location.href
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  if (pendingHref && pendingHref !== target) {
    saveScrollPosition(pendingHref, readCurrentScrollY())
  }
  pendingHref = ''
  saveScrollPosition(target, readCurrentScrollY())
}

/**
 * Load the remembered offset for `href`. Returns null when the document was
 * never read (caller should scroll to top). Resolution order: memory ->
 * chrome.storage.local -> localStorage.
 */
export async function loadScrollPosition(href: string): Promise<number | null> {
  if (!href || savesSuppressed) return null
  hydrateFromLocalStorageOnce()
  const key = normalizeScrollKey(href)
  const mem = memoryCache.get(key)
  if (isValidSavedY(mem)) return mem

  const area = getChromeStorage()
  if (area && !chromeHydrated) {
    chromeHydrated = true
    try {
      const data = await area.get(CHROME_STORAGE_KEY)
      const stored = (data as Record<string, unknown>)[CHROME_STORAGE_KEY]
      if (stored && typeof stored === 'object') {
        for (const [k, v] of Object.entries(stored as Record<string, unknown>)) {
          if (isValidSavedY(v) && !memoryCache.has(k)) memoryCache.set(k, v)
        }
        const hit = memoryCache.get(key)
        if (isValidSavedY(hit)) return hit
      }
    } catch {
      // Fall through to localStorage.
    }
  }

  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const hit = parsed[key]
      if (isValidSavedY(hit)) {
        memoryCache.set(key, hit)
        return hit
      }
    }
  } catch {
    // Corrupt JSON: treated as unread.
  }
  return null
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    try {
      requestAnimationFrame(() => resolve())
    } catch {
      setTimeout(resolve, 16)
    }
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Restore a remembered offset with retries. Aborts immediately if the user
 * interacts via wheel/touch/keyboard so restoration never fights manual scroll.
 */
export async function restoreScrollPosition(targetY: number, shouldAbort?: () => boolean): Promise<void> {
  const target = Math.max(0, Math.round(targetY))
  if (target <= 0) {
    if (!shouldAbort?.()) window.scrollTo(0, 0)
    return
  }
  let userInterrupted = false
  const onUserInput = () => {
    userInterrupted = true
  }
  const hasWindow = typeof window !== 'undefined' && typeof window.addEventListener === 'function'
  if (hasWindow) {
    window.addEventListener('wheel', onUserInput, { passive: true, once: true })
    window.addEventListener('touchstart', onUserInput, { passive: true, once: true })
    window.addEventListener('keydown', onUserInput, { passive: true, once: true })
  }
  try {
    let stableZeroCount = 0
    for (let i = 0; i < RESTORE_DELAYS_MS.length; i++) {
      if (userInterrupted || shouldAbort?.()) return
      if (i === 0) await nextFrame()
      else await sleep(RESTORE_DELAYS_MS[i])
      if (userInterrupted || shouldAbort?.()) return
      let max = 0
      try {
        max = document.documentElement.scrollHeight - window.innerHeight
      } catch {
        break
      }
      if (max <= 0) {
        stableZeroCount += 1
        // 连续两次高度不足一屏时提前结束，不再反复把用户拽回顶部
        if (stableZeroCount >= 2) break
      } else {
        stableZeroCount = 0
      }
      const y = Math.min(target, Math.max(0, max))
      try {
        window.scrollTo(0, y)
      } catch {
        break
      }
      await nextFrame()
      const current = readCurrentScrollY()
      if (Math.abs(current - target) <= 2 || y >= target - 2) {
        break
      }
    }
  } finally {
    if (hasWindow) {
      window.removeEventListener('wheel', onUserInput)
      window.removeEventListener('touchstart', onUserInput)
      window.removeEventListener('keydown', onUserInput)
    }
  }
}
