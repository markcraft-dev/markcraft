export type PageTheme = 'auto' | 'light' | 'sepia' | 'verdant' | 'dark' | 'nordic' | 'dracula'

// auto 主题跟随系统深浅切换：监听器只挂一次，系统变更时实时重算并通知订阅方（如 Mermaid 重绘）
let schemeListenerAttached = false
let requestedTheme: PageTheme = 'auto'
const themeChangeListeners = new Set<(effectiveTheme: string) => void>()

export function onEffectiveThemeChange(listener: (effectiveTheme: string) => void): () => void {
  themeChangeListeners.add(listener)
  return () => {
    themeChangeListeners.delete(listener)
  }
}

export function applyTheme(theme: PageTheme): string {
  requestedTheme = theme
  let effectiveTheme: string = theme
  if (theme === 'auto') {
    const scheme = window.matchMedia?.('(prefers-color-scheme: dark)')
    effectiveTheme = scheme?.matches ? 'dark' : 'light'
    if (scheme && !schemeListenerAttached) {
      schemeListenerAttached = true
      const reapply = () => {
        if (requestedTheme === 'auto') applyTheme('auto')
      }
      if (typeof scheme.addEventListener === 'function') {
        scheme.addEventListener('change', reapply)
      } else if (typeof scheme.addListener === 'function') {
        scheme.addListener(reapply)
      }
    }
  }
  const prev = document.documentElement.dataset.mdrTheme
  document.documentElement.dataset.mdrTheme = effectiveTheme
  // 告知浏览器原生滚动条与表单控件同步深浅配色方案
  const isDark = effectiveTheme === 'dark' || effectiveTheme === 'nordic' || effectiveTheme === 'dracula'
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light'
  if (prev && prev !== effectiveTheme) {
    themeChangeListeners.forEach((fn) => {
      try {
        fn(effectiveTheme)
      } catch {
        // ignore
      }
    })
  }
  return effectiveTheme
}

const FONT_FAMILY_MAP: Record<string, string> = {
  Default: '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  Inter: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  Roboto: '"Roboto", -apple-system, BlinkMacSystemFont, sans-serif',
  Merriweather: '"Merriweather", Georgia, "Times New Roman", serif',
  NotoSerifSC: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", SimSun, serif'
}

const FONT_SIZE_MAP: Record<string, string> = {
  Tiny: '12px',
  Small: '14px',
  Normal: '16px',
  Medium: '18px',
  Large: '20px',
  'Extra Large': '24px'
}

export function applyCustomStyles(
  customCSS?: string,
  contentWidth?: number,
  textFont?: string,
  textSize?: string
) {
  // 1. Font Family
  if (textFont && FONT_FAMILY_MAP[textFont]) {
    document.documentElement.style.setProperty('--mdr-font-family', FONT_FAMILY_MAP[textFont])
  } else {
    document.documentElement.style.setProperty('--mdr-font-family', FONT_FAMILY_MAP.Default)
  }

  // 2. Font Size
  if (textSize && FONT_SIZE_MAP[textSize]) {
    document.documentElement.style.setProperty('--mdr-font-size', FONT_SIZE_MAP[textSize])
  } else {
    document.documentElement.style.setProperty('--mdr-font-size', '16px')
  }

  // 3. Content Max Width（关闭时移除内联变量，立即回落到默认宽度）
  if (contentWidth) {
    document.documentElement.style.setProperty('--content-max-width', `${contentWidth}px`)
  } else {
    document.documentElement.style.removeProperty('--content-max-width')
  }

  // 4. Custom CSS
  let styleEl = document.getElementById('mdr-custom-css')
  if (customCSS && customCSS.trim()) {
    if (!styleEl) {
      styleEl = document.createElement('style')
      styleEl.id = 'mdr-custom-css'
      document.head.appendChild(styleEl)
    }
    styleEl.textContent = customCSS
  } else if (styleEl) {
    styleEl.textContent = ''
  }
}
