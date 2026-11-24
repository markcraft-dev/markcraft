import { loadAnalyzer } from './wasm_analyzer'

export interface ParsedDirectoryItem {
  name: string
  path: string
  is_folder: boolean
  size: number
  size_unit: string
  timestamp: number
  date: string
}

function decodeJsonString(rawInner: string): string {
  try {
    return JSON.parse(`"${rawInner}"`)
  } catch {
    return rawInner
  }
}

/** JS 回退解析器：与 Rust `directory.rs` 保持一致，兼容目录空 size_unit（""）、KB/TB/本地化单位、负时间戳与 JSON 转义。 */
function parseDirectoryFallback(source: string): ParsedDirectoryItem[] {
  const rowRegex =
    /(?<![A-Za-z0-9_$.])addRow\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*,\s*(-?\d+)\s*,\s*(-?\d+)\s*,\s*"((?:[^"\\]|\\.)*)"\s*,\s*(-?\d+)\s*,\s*"((?:[^"\\]|\\.)*)"\s*\)/g
  const items: ParsedDirectoryItem[] = []
  let match: RegExpExecArray | null
  while ((match = rowRegex.exec(source)) !== null) {
    items.push({
      name: decodeJsonString(match[1]),
      path: decodeJsonString(match[2]),
      is_folder: Number.parseInt(match[3], 10) !== 0,
      size: Math.max(0, Number.parseInt(match[4], 10) || 0),
      size_unit: decodeJsonString(match[5]),
      timestamp: Number.parseInt(match[6], 10) || 0,
      date: decodeJsonString(match[7])
    })
  }
  return items
}

export async function parseDirectory(source: string): Promise<ParsedDirectoryItem[]> {
  const wasm = await loadAnalyzer()
  if (wasm) {
    // loadAnalyzer 已完成一次性初始化，这里直接调用导出
    try { const result = wasm.parse_directory(source); if (Array.isArray(result)) return result as ParsedDirectoryItem[] } catch { /* 回退到 JS */ }
  }
  return parseDirectoryFallback(source)
}
