// 通过 Native Messaging 宿主（com.markcraft.filewriter）直接覆盖本地原文件，
// 零弹窗。宿主未安装或不可用时返回 false，调用方回退到目录授权/文件对话框。
// 内容脚本不能直连 connectNative，需经 background service worker 中继。

// 内容侧超时比 SW 多留 2s 缓冲，避免 SW 宿主刚写入完成前内容侧提前抢跑弹出「另存为」双写
const NATIVE_SAVE_BASE_TIMEOUT_MS = 6000

function nativeSaveTimeoutMs(content: string): number {
  const bytes = new TextEncoder().encode(content).byteLength
  return Math.min(
    62_000,
    NATIVE_SAVE_BASE_TIMEOUT_MS + Math.floor(bytes / 1_000_000) * 2_000
  )
}

/** file:// URL → 本机绝对路径（兼容 file://localhost/... 与 Windows file:///C:/...）；非本地文件返回 null。 */
export function fileUrlToNativePath(fileUrl: string): string | null {
  if (fileUrl.slice(0, 'file://'.length).toLowerCase() !== 'file://') return null
  let rest = fileUrl.slice('file://'.length).split('#')[0].split('?')[0]
  if (rest.slice(0, 'localhost/'.length).toLowerCase() === 'localhost/') {
    // 保留前导 '/'，此前 slice('localhost/'.length) 会把 '/' 一并裁掉导致恒返回 null
    rest = rest.slice('localhost'.length)
  }
  if (!rest.startsWith('/')) return null
  try {
    rest = decodeURIComponent(rest)
  } catch {
    // 保留未解码形式
  }
  // Windows 盘符路径：`/C:/Users/a.md` → `C:/Users/a.md`（Rust Windows Path::is_absolute 要求盘符前缀）
  if (/^\/[A-Za-z]:\//.test(rest)) {
    rest = rest.slice(1)
  }
  return rest
}

export function tryNativeSave(fileUrl: string, content: string): Promise<boolean> {
  const path = fileUrlToNativePath(fileUrl)
  if (!path) return Promise.resolve(false)

  return new Promise((resolve) => {
    let settled = false
    const done = (value: boolean) => {
      if (!settled) {
        settled = true
        resolve(value)
      }
    }
    // 宿主缺失时 background 可能只触发 onDisconnect，超时兜底防止挂起
    const timer = setTimeout(() => done(false), nativeSaveTimeoutMs(content))
    try {
      // sourceUrl 让 SW 中继校验 path 确由该 file:// 来源 URL 推导（纵深防御）
      chrome.runtime.sendMessage({ type: 'native-save', path, content, sourceUrl: fileUrl }, (res) => {
        clearTimeout(timer)
        void chrome.runtime.lastError
        done(!!(res && (res as { ok?: boolean }).ok))
      })
    } catch {
      clearTimeout(timer)
      done(false)
    }
  })
}
