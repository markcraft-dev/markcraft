<template>
  <aside
    ref="sideRef"
    class="mdr-side fixed bottom-0 left-0 top-44px z-30 flex flex-col bg-[--bg-sidebar] text-[--text-primary] border-r border-[--border-color] select-none print:hidden shadow-xs transition-[width,transform] duration-200"
    :style="{ width: `${sideWidth}px` }"
  >
    <!-- Header: Workspace Title + Search Button (extension style) -->
    <div class="mdr-side__head p-10px px-14px border-b border-[--border-color] flex items-center justify-between bg-[--bg-sidebar]">
      <!-- Top Row: Workspace Brand -->
      <div class="flex items-center gap-7px min-w-0">
        <IconLogo class="w-18px h-18px flex-shrink-0" />
        <span class="text-13px font-bold text-[--text-primary] truncate tracking-tight">{{ currentDirName || '资源管理器' }}</span>
      </div>

      <!-- Quick Search Button -->
      <IconButton
        title="搜索文件"
        shortcut="⌘K"
        @click="$emit('open-search')"
      >
        <SvgIcon name="search" class="w-3.5 h-3.5"  />
      </IconButton>
    </div>

    <!-- Main Content List (Folder Tree) -->
    <div class="mdr-side__content flex-1 overflow-y-auto overflow-x-hidden p-8px">
      <!-- Section Label (extension style) -->
      <div class="px-8px py-4px text-11px font-medium text-[--text-muted] uppercase tracking-wider flex items-center justify-between">
        <span>项目目录</span>
      </div>

      <!-- Parent Directory Navigation Item -->
      <button
        v-if="parentDirUrl"
        type="button"
        class="parent-dir-row group w-full flex items-center gap-7px py-5px px-8px mb-4px rounded-lg cursor-pointer border-0 bg-transparent text-12px text-[--text-secondary] hover:bg-[--bg-hover] hover:text-[--text-primary] transition-colors select-none text-left"
        title="返回上一级目录"
        @click="navigateParentDir"
      >
        <SvgIcon name="corner-left-up" class="w-3.5 h-3.5 flex-shrink-0 text-[--text-muted] group-hover:text-[--text-primary] transition-colors" />
        <span class="truncate font-medium">.. 返回上一级</span>
      </button>

      <!-- Loading State -->
      <div v-if="isLoading" class="flex flex-col gap-6px p-4px" aria-label="正在加载目录" aria-busy="true">
        <div v-for="i in 6" :key="i" class="h-22px rounded-lg bg-[--bg-hover] opacity-60 animate-pulse" :style="{ width: `${92 - i * 7}%` }"></div>
        <span class="px-8px py-4px text-11px text-[--text-muted]">正在加载目录…</span>
      </div>

      <!-- Load Failure State -->
      <div v-else-if="loadError" class="mx-2px rounded-2xl bg-[#18181b] text-white p-16px shadow-lg">
        <div class="flex items-center gap-8px mb-6px">
          <SvgIcon name="folder" class="w-5 h-5 opacity-60" />
          <span class="font-semibold text-13px">目录加载失败</span>
        </div>
        <p class="text-12px leading-relaxed text-white/80 mb-8px">{{ loadError }}</p>
        <p class="text-12px leading-relaxed text-white/60 mb-12px">请确认已在 chrome://extensions → MarkCraft 详情页开启「允许访问文件网址」</p>
        <button
          type="button"
          class="px-12px py-6px rounded-lg text-12px font-semibold cursor-pointer border-0 bg-white text-[#18181b] hover:opacity-90 transition-opacity"
          @click="retryLoad"
        >
          重试
        </button>
      </div>

      <!-- Empty Folder State -->
      <div v-else-if="folderTree.length === 0" class="flex flex-col items-center justify-center p-32px text-center text-12px text-[--text-muted]">
        <SvgIcon name="folder" class="w-8 h-8 mb-8px opacity-25 text-[--text-muted]" />
        <span>当前目录下未找到 Markdown 文件</span>
      </div>

      <!-- Tree Nodes -->
      <div v-else role="tree" aria-label="项目目录文件树">
        <TreeNode
          v-for="item in folderTree"
          :key="item.id || item.href"
          :item="item"
          @toggle="handleFolderToggle"
          @select="handleFileSelect"
          @open-new-tab="handleOpenNewTab"
        />
      </div>
    </div>

    <!-- Bottom Action Status Footer -->
    <div class="p-8px px-12px border-t border-[--border-color] bg-[--bg-sidebar] flex items-center justify-between text-12px select-none">
      <button
        type="button"
        class="flex items-center gap-6px text-[--text-secondary] hover:text-[--text-primary] transition-colors cursor-pointer border-0 outline-none bg-transparent font-medium"
        title="偏好设置"
        @click="$emit('open-settings')"
      >
        <SvgIcon name="settings" class="w-3.5 h-3.5 text-[--text-muted]" />
        <span>设置</span>
      </button>

      <span class="font-mono text-11px font-medium text-[--text-muted]">v1.0.1</span>
    </div>

    <!-- Drag Splitter -->
    <div
      class="mdr-side__splitter absolute right-0 top-0 bottom-0 w-3px cursor-col-resize hover:bg-[--primary-color] transition-colors"
      title="拖动调整文件列表宽度"
      @mousedown="startResize"
    ></div>
  </aside>
</template>

<script setup lang="ts">
import SvgIcon from '@/components/SvgIcon.vue'
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import TreeNode from './TreeNode.vue'
import IconButton from '@/components/IconButton.vue'
import IconLogo from '@/components/icons/IconLogo.vue'
import { fetchDirectory, getParentFolderURL, resolveAncestorFolderURLs, hasDirectoryReadFailure, getLastDirectoryError, clearDirectoryCache } from '../core/folder'
import type { TreeNodeItem } from '@/shared/types'

const STORAGE_ROOT_KEY = 'markcraft_workspace_root'
const STORAGE_EXPANDED_KEY = 'markcraft_expanded_folders'

const props = withDefaults(
  defineProps<{
    isLocal?: boolean
    width?: number
    activeHref?: string
  }>(),
  {
    isLocal: true,
    width: 260,
    activeHref: ''
  }
)

const emit = defineEmits<{
  (e: 'select-doc', href: string): void
  (e: 'open-settings'): void
  (e: 'open-search'): void
  (e: 'update:width', val: number): void
  (e: 'tree-loaded', nodes: TreeNodeItem[]): void
}>()

const sideRef = ref<HTMLElement | null>(null)
const sideWidth = ref(props.width)
const folderTree = ref<TreeNodeItem[]>([])
const currentWorkspaceRoot = ref('')
const activeHref = ref(props.activeHref || window.location.href)
// 加载态 / 失败态与空目录态三分：避免首屏竞态下把“还没回来”渲染成“没有文件”
const isLoading = ref(false)
const loadError = ref('')
// 串行化初始化：快速切换目录/重复挂载时丢弃过期轮次的结果，避免后到的旧响应覆盖新目录
let loadSeq = 0

function normalizeDocHref(href: string): string {
  return (href || '').split('#')[0].split('?')[0]
}

function getSavedRoot(): string {
  try {
    return sessionStorage.getItem(STORAGE_ROOT_KEY) || ''
  } catch {
    return ''
  }
}

function saveSavedRoot(root: string) {
  try {
    sessionStorage.setItem(STORAGE_ROOT_KEY, root)
  } catch {}
}

function getSavedExpanded(): Set<string> {
  try {
    const raw = sessionStorage.getItem(STORAGE_EXPANDED_KEY)
    return new Set(raw ? JSON.parse(raw) : [])
  } catch {
    return new Set()
  }
}

function saveExpanded(expandedSet: Set<string>) {
  try {
    sessionStorage.setItem(STORAGE_EXPANDED_KEY, JSON.stringify(Array.from(expandedSet)))
  } catch {}
}

const currentDirName = computed(() => {
  const cur = currentWorkspaceRoot.value || getParentFolderURL()
  const clean = cur.replace(/\/$/, '')
  const parts = clean.split('/')
  return decodeURIComponent(parts[parts.length - 1] || '资源管理器')
})

const parentDirUrl = computed(() => {
  const currentDir = currentWorkspaceRoot.value || getParentFolderURL()
  const trimmed = currentDir.endsWith('/') ? currentDir.slice(0, -1) : currentDir
  const lastSlash = trimmed.lastIndexOf('/')
  if (lastSlash > 'file://'.length) {
    return `${trimmed.substring(0, lastSlash)}/`
  }
  return ''
})

function navigateParentDir() {
  if (parentDirUrl.value) {
    currentWorkspaceRoot.value = parentDirUrl.value
    saveSavedRoot(parentDirUrl.value)
    loadFolderTree(parentDirUrl.value)
  }
}

async function loadFolderTree(url?: string) {
  const seq = ++loadSeq
  isLoading.value = true
  loadError.value = ''
  let root = url
  if (!root) {
    const saved = getSavedRoot()
    if (saved && window.location.href.startsWith(saved)) {
      root = saved
    } else {
      root = getParentFolderURL()
      saveSavedRoot(root)
    }
  }
  currentWorkspaceRoot.value = root

  try {
    const expanded = getSavedExpanded()

    const ancestors = await resolveAncestorFolderURLs(root, activeHref.value)
    if (seq !== loadSeq) return
    ancestors.forEach((a) => expanded.add(a))
    saveExpanded(expanded)

    const nodes = await fetchDirectory(root, expanded, activeHref.value)
    if (seq !== loadSeq) return
    folderTree.value = nodes
    if (nodes.length === 0 && hasDirectoryReadFailure()) {
      loadError.value = getLastDirectoryError() || '无法读取本地目录（可能是扩展尚未就绪或缺少文件访问权限）'
      console.error(`[MarkCraft] sidebar directory load failed for ${root}: ${loadError.value}`)
    } else {
      loadError.value = ''
    }
    emit('tree-loaded', nodes)
  } catch (e) {
    if (seq !== loadSeq) return
    const reason = e instanceof Error ? e.message : String(e)
    loadError.value = reason || '目录加载出现未知错误'
    console.error(`[MarkCraft] sidebar directory load threw for ${root}:`, e)
  } finally {
    if (seq === loadSeq) isLoading.value = false
  }
}

function retryLoad() {
  if (currentWorkspaceRoot.value) clearDirectoryCache(currentWorkspaceRoot.value)
  else clearDirectoryCache()
  void loadFolderTree(currentWorkspaceRoot.value || undefined)
}

async function handleFolderToggle(item: TreeNodeItem) {
  item.expanded = !item.expanded
  const expanded = getSavedExpanded()
  const folderUrl = item.href.endsWith('/') ? item.href : `${item.href}/`

  if (item.expanded) {
    expanded.add(item.href)
    expanded.add(folderUrl)
    if (!item.children || item.children.length === 0) {
      const subNodes = await fetchDirectory(item.href, expanded, activeHref.value)
      item.children = subNodes
      // 展开加载子目录后同步通知父级，使命令面板可检索新展开的文件
      emit('tree-loaded', [...folderTree.value])
    }
  } else {
    expanded.delete(item.href)
    expanded.delete(folderUrl)
  }
  saveExpanded(expanded)
}

function updateActiveNodeRecursively(nodes: TreeNodeItem[], targetHref: string) {
  const targetClean = normalizeDocHref(targetHref)
  nodes.forEach((n) => {
    n.active = normalizeDocHref(n.href) === targetClean
    if (n.children && n.children.length > 0) {
      updateActiveNodeRecursively(n.children, targetHref)
    }
  })
}

function setActiveHref(href: string) {
  activeHref.value = href
  updateActiveNodeRecursively(folderTree.value, href)
}

function handleFileSelect(item: TreeNodeItem) {
  if (normalizeDocHref(activeHref.value) === normalizeDocHref(item.href)) {
    return
  }
  // 统一交由 App.switchToDocument 处理脏编辑确认、单调序号竞态控制与 URL 同步
  emit('select-doc', item.href)
}

function handleOpenNewTab(item: TreeNodeItem) {
  window.open(item.href, '_blank', 'noopener')
}

let activeResizeCleanup: (() => void) | null = null

function startResize(e: MouseEvent) {
  activeResizeCleanup?.()
  const startX = e.clientX
  const startWidth = sideWidth.value

  const onMouseMove = (moveEvent: MouseEvent) => {
    const maxW = Math.max(200, Math.min(600, Math.floor(window.innerWidth * 0.4)))
    const newWidth = Math.max(200, Math.min(maxW, startWidth + (moveEvent.clientX - startX)))
    sideWidth.value = newWidth
    emit('update:width', newWidth)
    document.documentElement.style.setProperty('--side-width', `${newWidth}px`)
  }

  const cleanup = () => {
    document.removeEventListener('mousemove', onMouseMove)
    document.removeEventListener('mouseup', cleanup)
    activeResizeCleanup = null
  }

  activeResizeCleanup = cleanup
  document.addEventListener('mousemove', onMouseMove)
  document.addEventListener('mouseup', cleanup)
}

watch(
  () => props.width,
  (val) => {
    if (typeof val === 'number' && val > 0) sideWidth.value = val
  }
)

watch(
  () => props.activeHref,
  (val) => {
    if (val) setActiveHref(val)
  }
)

onMounted(() => {
  if (props.isLocal) {
    loadFolderTree()
  }
})

onUnmounted(() => {
  activeResizeCleanup?.()
})

defineExpose({
  loadFolderTree,
  retryLoad,
  setActiveHref,
  getFolderTree: () => folderTree.value
})
</script>
