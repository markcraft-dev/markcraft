export interface TreeNodeItem {
  id: string | number
  content: string
  isFolder: boolean
  href: string
  size?: number
  sizeUnit?: string
  modifiedDate?: number
  date?: Date
  active?: boolean
  expanded?: boolean
  leafExpandable?: boolean
  isHiddenFile?: boolean
  hidden?: boolean
  children?: TreeNodeItem[]
  parentPath?: string
}

export interface OutlineItem {
  id: number
  parentId: number | null
  href: string
  content: string
  level: number
  active: boolean
  expanded: boolean
  hidden?: boolean
  children?: OutlineItem[]
}

export type PageTheme = 'auto' | 'light' | 'sepia' | 'verdant' | 'dark' | 'nordic' | 'dracula'

export interface UserSettings {
  pageTheme: PageTheme
  textFont: string
  textSize: string
  sideWidth?: number
  enableCustomContentWidth: boolean
  customContentWidth?: number
  enableCustomCSS: boolean
  customCSS?: string
  refresh: number
  maxOutlineExpandLevel: number
  /** P1-1 auto-reload: re-render when the local file changes on disk (opt-in). */
  autoReload: boolean
  mdPlugins: string[]
  mdPluginOptions: Record<string, any>
  charsetCompat?: boolean
}
