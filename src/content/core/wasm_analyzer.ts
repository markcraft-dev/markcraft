// 统一的 WASM 核心算法加载器：加载、初始化失败时返回 null，
// 各调用方据此回退到本地 JS 实现，保证扩展在无 WASM 环境下仍可用。

export interface WasmAnalyzer {
  default: () => Promise<unknown>
  parse_directory: (source: string) => unknown
  filter_directory: (source: string) => unknown
  scan_directory: (source: string, baseUrl: string) => unknown
  ancestor_folder_urls: (rootUrl: string, targetFileUrl: string) => unknown
  build_outline: (headings: unknown, maxLevel: number) => unknown
  search_palette: (files: unknown, headings: unknown, query: string) => unknown
  fulltext_index_build: (docs: unknown) => unknown
  fulltext_search: (query: string, limit: number) => unknown
  dom_to_markdown: (dom: unknown) => unknown
  doc_stats: (raw: string) => unknown
}

let wasmPromise: Promise<WasmAnalyzer | null> | null = null

export function loadAnalyzer(): Promise<WasmAnalyzer | null> {
  if (!wasmPromise) {
    wasmPromise = (async (): Promise<WasmAnalyzer | null> => {
      try {
        const wasmUrl =
          typeof chrome !== 'undefined' && chrome.runtime?.getURL
            ? chrome.runtime.getURL('content/wasm/markdown_analyzer.js')
            : new URL('../wasm/markdown_analyzer.js', import.meta.url).href
        const module = await import(/* @vite-ignore */ wasmUrl)
        const analyzer = module as unknown as WasmAnalyzer
        // 统一在此完成一次性初始化：导出函数依赖模块级 wasm 实例
        await analyzer.default()
        return analyzer
      } catch (err) {
        // 加载、getURL 同步抛错（如扩展上下文失效）或初始化失败：缓存 null 短路走 JS 回退
        console.debug('[MarkCraft] WASM analyzer unavailable, using JS fallback:', err)
        return null
      }
    })()
  }
  return wasmPromise
}
