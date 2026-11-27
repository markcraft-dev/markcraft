<template>
  <div class="mdr-app flex flex-col min-h-screen print:min-h-0 bg-[--bg-page] text-[--text-primary] transition-colors duration-150 relative">
    <!-- extension-style Top Navigation Header Bar (Unified Full-Width Bar) -->
    <TopHeader
      :theme="currentTheme"
      :left-open="leftSideOpen"
      :right-open="rightSideOpen"
      :is-local="isLocal"
      :is-edit-mode="isEditMode"
      :is-dirty="isDirty"
      :doc-title="currentDocTitle"
      :folder-name="currentDocFolder"
      :read-progress="readingProgress"
      @toggle-left-side="leftSideOpen = !leftSideOpen"
      @toggle-right-side="rightSideOpen = !rightSideOpen"
      @toggle-theme="toggleTheme"
      @open-settings="openSettingsModal"
      @open-search="openSearchModal"
      @toggle-edit="toggleEditMode"
      @save="saveInPlace"
      @finish-edit="finishInPlaceEdit"
      @discard-edit="cancelInPlaceEdit"
    />

    <!-- Floating Text Selection Formatting Toolbar (extension/Notion Style) -->
    <InPlaceFormattingToolbar
      :active="isEditMode"
      :container="contentRef"
    />

    <!-- Main Workspace Layout with Left Sidebar, Central Content & Right Outline Card -->
    <div class="flex-1 flex pt-44px print:pt-0 relative min-h-screen print:min-h-0">
      <!-- Left Sidebar: Dedicated File Explorer (v-show 避免 ⌘B 切换时反复卸载重拉目录) -->
      <Side
        v-if="isLocal"
        v-show="leftSideOpen"
        ref="sideRef"
        :is-local="isLocal"
        :width="leftSideWidth"
        :active-href="currentActiveHref"
        @update:width="(w) => leftSideWidth = w"
        @select-doc="(href) => switchToDocument(href)"
        @open-settings="openSettingsModal"
        @open-search="openSearchModal"
        @tree-loaded="(nodes) => folderTreeNodes = nodes"
      />

      <!-- Main Content Reading & In-Place Editing Canvas -->
      <main
        class="mdr-main flex-1 transition-[margin] duration-200 min-w-0"
        :style="{
          marginLeft: leftSideOpen && isLocal ? `${leftSideWidth}px` : '0',
          marginRight: rightSideOpen ? `${rightSideWidth + 28}px` : '0'
        }"
      >
        <div class="mdr-container mx-auto px-28px sm:px-44px py-36px print:px-0 print:py-0 max-w-[var(--content-max-width,900px)]">
          <!-- Rendered Markdown HTML Reading & In-Place WYSIWYG Article (v-show 保留 Mermaid/大纲/代码复制增强) -->
          <article
            v-show="!isRawView"
            ref="contentRef"
            class="mdr-content transition-all"
            :class="{ 'mdr-in-place-editing': isEditMode }"
            :contenteditable="isEditMode"
            spellcheck="false"
            v-html="renderedHtml"
            @input="handleInPlaceInput"
          ></article>
          <!-- R5 RAW source view: plain pre over the held raw markdown, no refetch -->
          <pre
            v-show="isRawView"
            class="mdr-raw-view"
          >{{ rawMarkdownContent }}</pre>
        </div>
      </main>

      <!-- Right Sidebar: Dedicated Article Outline & Metadata (extension floating Card) -->
      <RightSidebar
        v-if="rightSideOpen"
        :outline-list="outlineData.list"
        :raw-content="rawMarkdownContent"
        :width="rightSideWidth"
        @update:width="(w) => rightSideWidth = w"
      />
    </div>

    <!-- Bottom Right Floating Back to Top with Scroll Progress -->
    <BackToTop :right-offset="rightSideOpen ? rightSideWidth + 32 : 28" />

    <!-- R5 RAW toggle: floating pill, dynamically offset when left sidebar is open -->
    <button
      v-if="!isEditMode"
      type="button"
      class="mdr-raw-pill print:hidden fixed bottom-24px z-40 px-12px py-6px rounded-full text-11px font-mono font-semibold cursor-pointer border transition-[left,background-color,color,border-color] duration-200"
      :class="isRawView ? 'mdr-raw-pill--active' : 'mdr-raw-pill--idle'"
      :style="{ left: `${leftSideOpen && isLocal ? leftSideWidth + 16 : 16}px` }"
      :title="isRawView
        ? pickCopy('返回渲染视图 (⌘/Ctrl+Shift+M)', 'Back to rendered view (⌘/Ctrl+Shift+M)')
        : pickCopy('查看源码 (⌘/Ctrl+Shift+M)', 'View source (⌘/Ctrl+Shift+M)')"
      @click="toggleRawView"
    >
      {{ isRawView ? pickCopy('预览', 'Preview') : 'RAW' }}
    </button>

    <!-- R2 60s tour bubble -->
    <TourBubble
      v-if="tourVisible"
      :step="tourStep"
      :total="TOUR_STEPS.length"
      :title="tourTitle"
      :body="tourBody"
      :shortcut="tourShortcut"
      :is-first="tourStep === 0"
      :is-last="tourStep === TOUR_STEPS.length - 1"
      :anchor="tourAnchor"
      @next="tourNext"
      @prev="tourPrev"
      @skip="finishTour"
    />

    <!-- R2 save-back nudge: dialog-free native-host option, dismissible forever -->
    <transition name="toast-fade">
      <div
        v-if="saveNudgeVisible && !settingsVisible && !searchVisible"
        class="print:hidden fixed bottom-72px left-1/2 -translate-x-1/2 z-45 w-[min(460px,92vw)] px-14px py-10px rounded-xl bg-[#18181b] text-white text-12px shadow-2xl border border-white/15 flex items-center gap-10px"
      >
        <span class="flex-1 leading-relaxed">{{ saveNudgeText }}</span>
        <a
          class="flex-shrink-0 underline underline-offset-2 text-white/90 hover:text-white"
          :href="NATIVE_HOST_README_URL"
          target="_blank"
          rel="noopener"
        >{{ pickCopy('查看说明', 'Docs') }}</a>
        <button
          type="button"
          class="flex-shrink-0 px-8px py-3px rounded-lg bg-white/15 hover:bg-white/25 text-white text-11px cursor-pointer border-0"
          @click="dismissSaveNudge"
        >
          {{ saveNudgeDismissLabel }}
        </button>
      </div>
    </transition>

    <!-- Centered Search Command Palette (Cmd+K) -->
    <SearchPaletteModal
      :visible="searchVisible"
      :files="folderTreeNodes"
      :headings="outlineData.list"
      @close="searchVisible = false"
      @select-file="handlePaletteSelectFile"
      @select-heading="handlePaletteSelectHeading"
      @trigger-action="handlePaletteAction"
    />

    <!-- Centered Settings Dialog (Zero Long Mouse Travel & Click-Outside to Dismiss) -->
    <SettingsModal
      :visible="settingsVisible"
      @close="settingsVisible = false"
      @theme-changed="handleModalThemeChanged"
    />

    <!-- Image Lightbox Modal & Downloader -->
    <ImageLightbox
      :visible="lightboxVisible"
      :src="lightboxSrc"
      :alt="lightboxAlt"
      @close="lightboxVisible = false"
    />

    <!-- Floating Global Toast Notification -->
    <transition name="toast-fade">
      <div
        v-if="toastMessage"
        role="status"
        aria-live="polite"
        class="mdr-toast print:hidden fixed bottom-24px left-1/2 -translate-x-1/2 z-80 px-16px py-9px rounded-xl bg-[#18181b] text-white text-12px font-medium shadow-2xl border border-white/15 flex items-center gap-6px pointer-events-none"
      >
        <span>{{ toastMessage }}</span>
      </div>
    </transition>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, nextTick, watch } from 'vue'
import TopHeader from './components/TopHeader.vue'
import Side from './components/Side.vue'
import RightSidebar from './components/RightSidebar.vue'
import InPlaceFormattingToolbar from './components/InPlaceFormattingToolbar.vue'
import BackToTop from './components/BackToTop.vue'
import SettingsModal from './components/SettingsModal.vue'
import SearchPaletteModal, { type PaletteItem } from './components/SearchPaletteModal.vue'
import ImageLightbox from './components/ImageLightbox.vue'
import TourBubble from './components/TourBubble.vue'
import {
  hasSeenFlag,
  setSeenFlag,
  pickCopy,
  parseBorderRadiusToPx,
  TOUR_STEPS,
  SEEN_TOUR_KEY,
  SEEN_SAVE_NUDGE_KEY,
  NATIVE_HOST_README_URL,
  type TourAnchorRect
} from './core/onboarding'
import { renderMarkdown, renderMermaidDiagrams, rerenderMermaidDiagrams } from './core/markdown'
import { sanitizeHtml } from './core/sanitize'
import { extractOutline } from './core/outline'
import { applyTheme, applyCustomStyles, onEffectiveThemeChange } from './core/theme'
import { enhanceContentBlocks, renderTocContainer } from './core/enhancements'
import { copyAsRichText, exportAsStandaloneHtml, exportElementAsStandaloneHtml } from './core/export'
import { domToMarkdown } from './core/dom-to-markdown'
import {
  flushScrollPosition,
  loadScrollPosition,
  readCurrentScrollY,
  restoreScrollPosition,
  saveScrollPosition,
  scheduleSaveScrollPosition
} from './core/scroll-memory'
import {
  buildSectionUrl,
  fetchDocContent,
  isMarkdownDocHref,
  isSameDocument,
  parseDocUrl,
  syncDocUrl
} from './core/doc-url'
import { startDocWatcher, type DocWatcherHandle, type DocWatcherSnapshot } from './core/doc-watcher'
import { storeFileHandle, storeDirectoryHandle, trySilentSave, trySilentSaveViaDirectory, writeToFileHandle } from './core/file-handle-storage'
import { tryNativeSave } from './core/native-save'
import { invalidateFulltextIndex } from './core/search-index'
import { useStorage, normalizeSettings } from '@/shared/storage'
import type { OutlineItem, PageTheme, TreeNodeItem } from '@/shared/types'

const props = defineProps<{
  initialContent: string
}>()

const isLocal = ref(window.location.protocol === 'file:')
const leftSideOpen = ref(window.innerWidth >= 960)
const rightSideOpen = ref(window.innerWidth > 1200)
const leftSideWidth = ref(260)
const rightSideWidth = ref(250)

const currentTheme = ref<PageTheme>('auto')
const readingProgress = ref(0)
const settingsVisible = ref(false)
const searchVisible = ref(false)
const isEditMode = ref(false)
const isDirty = ref(false)
let editSeq = 0
let isSaving = false
const rawMarkdownContent = ref(props.initialContent)
const renderedHtml = ref('')
const currentActiveHref = ref(window.location.href)

function openSettingsModal() {
  searchVisible.value = false
  settingsVisible.value = true
}

function openSearchModal() {
  settingsVisible.value = false
  searchVisible.value = true
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function cleanDocHref(href: string): string {
  return href.split('#')[0].split('?')[0]
}

const currentDocTitle = computed(() => {
  const clean = cleanDocHref(currentActiveHref.value)
  const file = clean.split('/').pop() || ''
  return safeDecode(file) || 'Markdown'
})

const currentDocBasename = computed(() => {
  return currentDocTitle.value.replace(/\.(md|markdown|mdx|mkd|mdc)$/i, '') || 'document'
})

const currentDocFolder = computed(() => {
  const clean = cleanDocHref(currentActiveHref.value)
  const parts = clean.split('/')
  if (parts.length >= 2) {
    return safeDecode(parts[parts.length - 2])
  }
  return ''
})

function updateReadingProgress() {
  const scrollTop = window.pageYOffset || document.documentElement.scrollTop || 0
  const docHeight = document.documentElement.scrollHeight - window.innerHeight
  readingProgress.value = docHeight > 0 ? Math.min(100, Math.max(0, (scrollTop / docHeight) * 100)) : 0
}

// 滚动保存抑制计数器：Tour 与 restoreDocScroll 并发时互不覆盖
let suppressScrollSaveCount = 0
function handleWindowScroll() {
  updateReadingProgress()
  if (suppressScrollSaveCount === 0) {
    scheduleSaveScrollPosition(currentActiveHref.value)
  }
}

let scrollSwitchSeq = 0
let restorePendingHref: string | null = null

async function restoreDocScroll(href: string, token: number) {
  restorePendingHref = href
  suppressScrollSaveCount += 1
  try {
    const saved = await loadScrollPosition(href)
    if (token !== scrollSwitchSeq) return
    if (saved !== null && saved > 0) {
      await restoreScrollPosition(saved, () => token !== scrollSwitchSeq)
    } else if (token === scrollSwitchSeq) {
      window.scrollTo(0, 0)
    }
    if (token === scrollSwitchSeq) updateReadingProgress()
  } finally {
    suppressScrollSaveCount = Math.max(0, suppressScrollSaveCount - 1)
    if (restorePendingHref === href) restorePendingHref = null
  }
}
const contentRef = ref<HTMLElement | null>(null)
const sideRef = ref<InstanceType<typeof Side> | null>(null)
const outlineData = ref<{ tree: OutlineItem[]; list: OutlineItem[] }>({ tree: [], list: [] })
const folderTreeNodes = ref<TreeNodeItem[]>([])
const toastMessage = ref('')
let toastTimer: ReturnType<typeof setTimeout> | null = null

// Lightbox state
const lightboxVisible = ref(false)
const lightboxSrc = ref('')
const lightboxAlt = ref('')

function openLightbox(src: string, alt: string) {
  if (isEditMode.value) return
  lightboxSrc.value = src
  lightboxAlt.value = alt
  lightboxVisible.value = true
}

const { settings, loadSettings, saveSettings } = useStorage()
// 本地记录已生效的插件签名与实际深浅主题，避免因共享 settings 单例提前更新导致 storage.onChanged 误判为“未变化”
let lastAppliedPluginSig = ''
let lastAppliedEffectiveTheme = ''

let renderSeq = 0
async function updateMarkdown(rawText: string) {
  const seq = ++renderSeq
  rawMarkdownContent.value = rawText
  lastAppliedPluginSig = JSON.stringify([...settings.value.mdPlugins].sort())
  renderedHtml.value = sanitizeHtml(renderMarkdown(rawText, settings.value.mdPlugins))
  await nextTick()
  if (seq !== renderSeq) return

  if (contentRef.value) {
    enhanceContentBlocks(
      contentRef.value,
      openLightbox,
      (slug) => buildSectionUrl(currentActiveHref.value, slug),
      {
        baseHref: cleanDocHref(currentActiveHref.value),
        onAnchorClick: scrollToAnchor,
        onDocLinkClick: (href, anchor) => {
          void switchToDocument(href, undefined, { anchor })
        },
        onLocalPathCopied: (localPath, copied) => {
          showToast(copied ? `已复制本地路径：${localPath}` : `本地路径：${localPath}`)
        }
      }
    )
    await refreshOutline()
  }

  if (seq !== renderSeq) return
  await renderMermaidDiagrams()
}

interface ContentChangeOptions {
  replace?: boolean
  skipUrlSync?: boolean
  skipScrollRestore?: boolean
  skipFlushOld?: boolean
}

async function handleContentChange(
  newContent: string,
  newHref?: string,
  urlOpts?: ContentChangeOptions
): Promise<boolean> {
  const oldHref = currentActiveHref.value
  const nextHref = newHref || oldHref
  const isSwitch = nextHref !== oldHref
  const mySwitch = isSwitch ? ++scrollSwitchSeq : scrollSwitchSeq
  const liveY = readCurrentScrollY()
  if (isSwitch) {
    if (!urlOpts?.skipFlushOld && restorePendingHref !== oldHref) {
      flushScrollPosition(oldHref)
    }
    currentActiveHref.value = nextHref
    readingProgress.value = 0
  }
  await updateMarkdown(newContent)
  if (mySwitch !== scrollSwitchSeq) return false
  if (isSwitch) {
    if (!urlOpts?.skipUrlSync) {
      syncDocUrl(nextHref, { replace: urlOpts?.replace })
    }
    if (!urlOpts?.skipScrollRestore) {
      await restoreDocScroll(nextHref, mySwitch)
    }
  } else if (currentActiveHref.value === nextHref) {
    window.scrollTo(0, liveY)
    updateReadingProgress()
  }
  return true
}

function showToast(msg: string) {
  toastMessage.value = msg
  if (toastTimer !== null) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastTimer = null
    toastMessage.value = ''
  }, 2800)
}

const isRawView = ref(false)
function toggleRawView() {
  if (isEditMode.value) {
    showToast(pickCopy('请先退出编辑模式再查看源码', 'Exit edit mode before viewing source'))
    return
  }
  saveScrollPosition(currentActiveHref.value, readCurrentScrollY())
  isRawView.value = !isRawView.value
  void nextTick().then(async () => {
    const saved = await loadScrollPosition(currentActiveHref.value)
    window.scrollTo(0, saved ?? 0)
    updateReadingProgress()
  })
}

// R2 60s tour: four stops, skippable, first-run only. Scroll-save stays
// suppressed while the tour is active so it never pollutes scroll memory.
// T20: each stop anchors to its UI (bubble + highlight ring); missing or
// hidden targets fall back to bottom-center.
const tourVisible = ref(false)
const tourStep = ref(0)
// Viewport-space anchor rect for the bubble/ring; null = bottom-center fallback.
const tourAnchor = ref<TourAnchorRect | null>(null)
// True when a stop fell back to its altTarget (save step → edit toggle).
const tourUsingAlt = ref(false)
const tourTitle = computed(() => {
  const s = TOUR_STEPS[tourStep.value]
  return s ? pickCopy(s.titleZh, s.titleEn) : ''
})
const tourBody = computed(() => {
  const s = TOUR_STEPS[tourStep.value]
  if (!s) return ''
  if (tourUsingAlt.value && s.altBodyZh !== undefined) {
    return pickCopy(s.altBodyZh, s.altBodyEn ?? s.bodyEn)
  }
  return pickCopy(s.bodyZh, s.bodyEn)
})
const tourShortcut = computed(() => TOUR_STEPS[tourStep.value]?.shortcut || '')

function queryTourTarget(selector: string): TourAnchorRect | null {
  let el: Element | null = null
  try {
    el = selector ? document.querySelector(selector) : null
  } catch {
    return null
  }
  if (!el) return null
  let r: DOMRect
  try {
    r = el.getBoundingClientRect()
  } catch {
    return null
  }
  // Hidden or collapsed targets (closed sidebar, edit-only buttons) fall back.
  if (!r || r.width < 4 || r.height < 4) return null
  try {
    if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) {
      return null
    }
  } catch {
    // Viewport check is best-effort only.
  }
  // T24: target's own corner radius drives the spotlight cutout shape.
  let radius: number | null = null
  try {
    radius = parseBorderRadiusToPx(window.getComputedStyle(el).borderRadius || '', r.width, r.height)
  } catch {
    radius = null
  }
  return { x: r.x, y: r.y, width: r.width, height: r.height, radius }
}

function updateTourAnchor() {
  if (!tourVisible.value) return
  const s = TOUR_STEPS[tourStep.value]
  if (!s) {
    tourAnchor.value = null
    tourUsingAlt.value = false
    return
  }
  const primary = queryTourTarget(s.target)
  if (primary) {
    tourAnchor.value = primary
    tourUsingAlt.value = false
    return
  }
  if (s.altTarget) {
    const alt = queryTourTarget(s.altTarget)
    if (alt) {
      tourAnchor.value = alt
      tourUsingAlt.value = true
      return
    }
  }
  tourAnchor.value = null
  tourUsingAlt.value = false
}

let tourRecalcTimer: ReturnType<typeof setTimeout> | null = null
function scheduleTourAnchorUpdate() {
  if (!tourVisible.value) return
  if (tourRecalcTimer !== null) clearTimeout(tourRecalcTimer)
  tourRecalcTimer = setTimeout(() => {
    tourRecalcTimer = null
    void nextTick().then(() => updateTourAnchor())
  }, 120)
}
function handleTourViewportChange() {
  scheduleTourAnchorUpdate()
}
function startTour() {
  if (tourVisible.value) return
  suppressScrollSaveCount += 1
  tourStep.value = 0
  tourVisible.value = true
  window.addEventListener('resize', handleTourViewportChange)
  window.addEventListener('scroll', handleTourViewportChange, { passive: true })
  void nextTick().then(() => updateTourAnchor())
}
function finishTour(persistSeen = true) {
  if (tourVisible.value) {
    suppressScrollSaveCount = Math.max(0, suppressScrollSaveCount - 1)
  }
  tourVisible.value = false
  tourAnchor.value = null
  tourUsingAlt.value = false
  if (tourRecalcTimer !== null) {
    clearTimeout(tourRecalcTimer)
    tourRecalcTimer = null
  }
  window.removeEventListener('resize', handleTourViewportChange)
  window.removeEventListener('scroll', handleTourViewportChange)
  if (persistSeen) void setSeenFlag(SEEN_TOUR_KEY)
}
function tourNext() {
  if (tourStep.value >= TOUR_STEPS.length - 1) {
    finishTour()
  } else {
    tourStep.value += 1
    void nextTick().then(() => updateTourAnchor())
  }
}
function tourPrev() {
  if (tourStep.value > 0) {
    tourStep.value -= 1
    void nextTick().then(() => updateTourAnchor())
  }
}
// 引导期间侧栏/编辑态/源码态任意变动都重新计算锚点，避免高亮框悬空错位
watch([isEditMode, leftSideOpen, rightSideOpen, leftSideWidth, rightSideWidth, isRawView], () => {
  scheduleTourAnchorUpdate()
})

// R2 save-back nudge: shown once when a save reaches the manual-authorization
// path (no silent handle, no native host). Dismissible forever.
const saveNudgeVisible = ref(false)
const saveNudgeText = computed(() =>
  pickCopy(
    '直接写回需要先授权；安装本机写入助手后即可免弹窗静默保存。',
    'Writing back needs a one-time authorization. Install the local writer helper to save silently.'
  )
)
const saveNudgeDismissLabel = computed(() => pickCopy('不再提示', 'Don’t remind me'))
function dismissSaveNudge() {
  saveNudgeVisible.value = false
  void setSeenFlag(SEEN_SAVE_NUDGE_KEY)
}

// Auto-reload on file change (P1-1): opt-in via settings, local Markdown files only.
let docWatcher: DocWatcherHandle | null = null

function isDocWatcherPaused() {
  return (
    isEditMode.value ||
    isDirty.value ||
    pendingSwitchHref !== null ||
    !isMarkdownDocHref(currentActiveHref.value)
  )
}

function handleExternalDocChange(fresh: string, baseline: DocWatcherSnapshot) {
  if (baseline.href !== currentActiveHref.value) return
  if (baseline.content !== rawMarkdownContent.value) return
  if (isEditMode.value || isDirty.value) return
  void handleContentChange(fresh).then((committed) => {
    if (committed) {
      invalidateFulltextIndex()
      showToast('检测到文件变更，已自动重新加载')
    }
  })
}

function syncDocWatcher() {
  const want = settings.value.autoReload === true && isLocal.value
  if (want && !docWatcher) {
    docWatcher = startDocWatcher({
      fetchContent: fetchDocContent,
      getSnapshot: () => {
        if (!isMarkdownDocHref(currentActiveHref.value)) return null
        return { href: currentActiveHref.value, content: rawMarkdownContent.value }
      },
      isPaused: isDocWatcherPaused,
      isEnabled: () => settings.value.autoReload === true && isLocal.value,
      onExternalChange: handleExternalDocChange
    })
    docWatcher.checkNow()
  } else if (!want && docWatcher) {
    docWatcher.stop()
    docWatcher = null
  }
}

function toggleEditMode() {
  if (isEditMode.value) {
    void finishInPlaceEdit()
  } else {
    if (isRawView.value) {
      isRawView.value = false
    }
    isEditMode.value = true
    showToast('已开启原地所见即所得编辑模式，可直接在页面上修改')
  }
}

async function handleInPlaceInput() {
  // 仅编辑模式下记录脏状态，防止阅读态勾选任务复选框误置 isDirty 并永久暂停自动重载
  if (!isEditMode.value) return
  editSeq += 1
  isDirty.value = true
  await refreshOutline()
}

// 大纲异步刷新带序号守卫：快速连续输入时丢弃过期结果，避免乱序覆盖
let outlineSeq = 0
async function refreshOutline() {
  if (!contentRef.value) return
  const seq = ++outlineSeq
  const result = await extractOutline(contentRef.value, settings.value.maxOutlineExpandLevel)
  if (seq === outlineSeq) {
    outlineData.value = result
    renderTocContainer(result.list, contentRef.value, scrollToAnchor)
  }
}

function downloadMarkdownFallback(fileName: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName.replace(/[/\\?%*:|"<>]/g, '_') || 'document.md'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function saveInPlace(): Promise<boolean> {
  if (!contentRef.value || isSaving) return false
  if (!isDirty.value) {
    showToast('没有需要保存的修改')
    return true
  }
  isSaving = true
  const savedEditSeq = editSeq
  const markSaved = (markdown: string) => {
    rawMarkdownContent.value = markdown
    if (editSeq === savedEditSeq) {
      isDirty.value = false
    }
    invalidateFulltextIndex()
  }
  try {
    const newMarkdown = await domToMarkdown(contentRef.value)
    const fileUrl = cleanDocHref(currentActiveHref.value)
    const fileName = safeDecode(fileUrl.split('/').pop() || 'document.md')

    // 1. 静默保存：已授权的文件句柄优先，其次已授权目录句柄（覆盖原文件，绝不新建）
    try {
      const silentSuccess = (await trySilentSave(fileUrl, newMarkdown)) || (await trySilentSaveViaDirectory(fileUrl, newMarkdown))
      if (silentSuccess) {
        markSaved(newMarkdown)
        showToast('已直接静默覆盖保存至原文件')
        return true
      }
    } catch (e) {
      console.warn('Silent save check error:', e)
    }

    // 2. 本机写入宿主（Native Messaging）：已安装时直接覆盖原文件，零弹窗
    try {
      if (await tryNativeSave(fileUrl, newMarkdown)) {
        markSaved(newMarkdown)
        showToast('已覆盖保存至原文件')
        return true
      }
    } catch (e) {
      console.warn('Native save error:', e)
    }

    // 3. 首次授权：让用户选择文档所在文件夹（readwrite）
    if (!(await hasSeenFlag(SEEN_SAVE_NUDGE_KEY))) {
      saveNudgeVisible.value = true
    }
    if ('showDirectoryPicker' in window) {
      try {
        const dirHandle = await (window as any).showDirectoryPicker({ mode: 'readwrite', id: 'markcraft-workspace' })
        const dirUrl = fileUrl.substring(0, fileUrl.lastIndexOf('/') + 1) || fileUrl
        const fileHandle = await dirHandle.getFileHandle(fileName, { create: false })
        const ok = await writeToFileHandle(fileHandle, newMarkdown)
        if (ok) {
          await storeDirectoryHandle(dirUrl, dirHandle)
          await storeFileHandle(fileUrl, fileHandle)
          markSaved(newMarkdown)
          showToast('已覆盖保存原文件；此文件夹后续将静默保存')
          return true
        }
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          showToast('已取消保存')
          return false
        }
        console.warn('Directory authorization fallback:', err)
      }
    }

    // 4. 兜底：单文件另存对话框（文件名已预填）
    try {
      if ('showSaveFilePicker' in window) {
        const handle = await (window as any).showSaveFilePicker({
          suggestedName: fileName,
          types: [{
            description: 'Markdown Document',
            accept: { 'text/markdown': ['.md', '.markdown'] }
          }]
        })
        if (handle) {
          await storeFileHandle(fileUrl, handle)
          const ok = await writeToFileHandle(handle, newMarkdown)
          if (ok) {
            markSaved(newMarkdown)
            showToast('文件已授权并保存，后续将直接静默保存')
            return true
          }
        }
      } else {
        // 浏览器不支持 File System Access API 时走下载兜底，避免用户修改无处保存
        downloadMarkdownFallback(fileName, newMarkdown)
        markSaved(newMarkdown)
        showToast('当前环境不支持原地覆写，已下载保存副本')
        return true
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        showToast('已取消保存')
        return false
      }
      console.warn('File save error:', err)
      showToast('保存失败: ' + (err?.message || '未知错误'))
      return false
    }

    showToast('保存失败，未能获取文件写入权限')
    return false
  } finally {
    isSaving = false
  }
}

async function finishInPlaceEdit() {
  const wasDirty = isDirty.value
  if (wasDirty && contentRef.value) {
    const saved = await saveInPlace()
    if (!saved) {
      return
    }
  }

  // 仅当发生过修改时才重新渲染已保存的 Markdown；未修改直接退出编辑态，防止有损 DOM 往返破坏原文档
  if (wasDirty && contentRef.value) {
    const liveY = readCurrentScrollY()
    await updateMarkdown(rawMarkdownContent.value)
    window.scrollTo(0, liveY)
    updateReadingProgress()
  }
  isEditMode.value = false
  isDirty.value = false
  showToast('已退出编辑模式')
}

function cancelInPlaceEdit() {
  const liveY = readCurrentScrollY()
  void updateMarkdown(rawMarkdownContent.value).then(() => {
    window.scrollTo(0, liveY)
    updateReadingProgress()
  })
  isEditMode.value = false
  isDirty.value = false
  showToast('已放弃未保存的修改')
}

function handleModalThemeChanged(theme: PageTheme) {
  currentTheme.value = theme
  const effective = applyTheme(theme)
  if (effective !== lastAppliedEffectiveTheme) {
    lastAppliedEffectiveTheme = effective
    void rerenderMermaidDiagrams()
  }
}

function toggleTheme() {
  const sequence: Array<'auto' | 'light' | 'sepia' | 'verdant' | 'dark' | 'nordic' | 'dracula'> = [
    'auto',
    'light',
    'sepia',
    'verdant',
    'dark',
    'nordic',
    'dracula'
  ]
  const curIdx = sequence.indexOf(currentTheme.value)
  const next = sequence[(curIdx + 1) % sequence.length]
  currentTheme.value = next
  const effective = applyTheme(next)
  lastAppliedEffectiveTheme = effective
  void rerenderMermaidDiagrams()
  void saveSettings({ pageTheme: next })
}

/** 切文档前检查未保存修改，避免静默丢失编辑或携脏状态覆盖下一个文档。 */
function confirmLeaveDirtyEdit(): boolean {
  if (!isEditMode.value || !isDirty.value) return true
  const confirmed = window.confirm(
    pickCopy(
      '当前文档有未保存的修改，切换文档将放弃这些更改，确定继续吗？',
      'You have unsaved changes. Switching documents will discard them. Continue?'
    )
  )
  return confirmed
}

// URL-synced document switch with monotonic sequence guard against out-of-order fetches
let pendingSwitchHref: string | null = null
let switchSeq = 0
async function switchToDocument(
  href: string,
  content?: string,
  opts?: { replace?: boolean; anchor?: string | null; skipUrlSync?: boolean; skipFlushOld?: boolean }
): Promise<void> {
  if (!href) return
  if (isSameDocument(href, currentActiveHref.value) && content === undefined) {
    if (opts?.anchor) void scrollToAnchorWithRetry(opts.anchor, currentActiveHref.value)
    return
  }
  if (!confirmLeaveDirtyEdit()) return
  const seq = ++switchSeq
  pendingSwitchHref = href
  try {
    let raw = content
    if (raw === undefined) {
      raw = await fetchDocContent(href)
      if (seq !== switchSeq) return
      if (raw === null) {
        window.location.href = href
        return
      }
    }
    if (seq !== switchSeq) return
    // 切换目标已确认：立即退出旧文档的编辑与脏状态，杜绝 ⌘S 误覆写新文档
    isEditMode.value = false
    isDirty.value = false
    const committed = await handleContentChange(raw, href, {
      replace: opts?.replace,
      skipUrlSync: opts?.skipUrlSync,
      skipScrollRestore: Boolean(opts?.anchor),
      skipFlushOld: opts?.skipFlushOld
    })
    if (!committed || seq !== switchSeq) return
    sideRef.value?.setActiveHref(href)
    if (opts?.anchor) void scrollToAnchorWithRetry(opts.anchor, href)
  } finally {
    if (seq === switchSeq && pendingSwitchHref === href) pendingSwitchHref = null
  }
}

const ANCHOR_RETRY_DELAYS_MS = [0, 120, 350, 800, 1500]
const ANCHOR_HEADER_OFFSET = 54
function findAnchorElement(anchor: string): HTMLElement | null {
  let raw = ''
  try {
    raw = anchor.replace(/^#+/, '')
  } catch {
    return null
  }
  if (!raw) return null
  // 同时尝试原样、decode 与 encode 三种形态，确保中文/Emoji 在直链与 #mdr-doc=&a= 下都能命中编码后的 DOM id
  const candidates = new Set<string>([raw])
  try {
    const decoded = decodeURIComponent(raw)
    if (decoded) candidates.add(decoded)
  } catch {
    // Malformed escape
  }
  try {
    const encoded = encodeURIComponent(raw)
    if (encoded) candidates.add(encoded)
  } catch {
    // Ignore
  }
  for (const id of candidates) {
    try {
      const el = document.getElementById(id)
      if (el) return el
    } catch {
      // Invalid id characters
    }
  }
  return null
}
async function scrollToAnchorWithRetry(anchor: string, docHref?: string): Promise<void> {
  const expected = docHref || currentActiveHref.value
  for (let i = 0; i < ANCHOR_RETRY_DELAYS_MS.length; i += 1) {
    if (currentActiveHref.value !== expected) return
    const delay = ANCHOR_RETRY_DELAYS_MS[i]
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay))
    } else {
      await nextTick()
    }
    if (currentActiveHref.value !== expected) return
    const el = findAnchorElement(anchor)
    if (!el) continue
    const elementPosition = el.getBoundingClientRect().top
    if (Math.abs(elementPosition - ANCHOR_HEADER_OFFSET) <= 3) return
    window.scrollTo({
      top: Math.max(0, elementPosition + window.pageYOffset - ANCHOR_HEADER_OFFSET),
      behavior: 'auto'
    })
    if (i === ANCHOR_RETRY_DELAYS_MS.length - 1) return
  }
}

function scrollToAnchor(anchor: string) {
  void scrollToAnchorWithRetry(anchor)
}

function handlePaletteSelectFile(item: PaletteItem) {
  if (item.href) {
    void switchToDocument(item.href)
  }
}

function handlePaletteSelectHeading(headingId: string) {
  scrollToAnchor(headingId)
}

async function handlePaletteAction(actionId: string) {
  if (actionId === 'settings') {
    openSettingsModal()
  } else if (actionId === 'theme') {
    toggleTheme()
  } else if (actionId === 'raw') {
    toggleEditMode()
  } else if (actionId === 'fullscreen') {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen()
      else await document.exitFullscreen()
    } catch {
      // Fullscreen denied or unsupported
    }
  } else if (actionId === 'print') {
    // 等待命令面板彻底关闭并重绘后再触发打印，防止弹窗叠印在 PDF 上
    searchVisible.value = false
    await nextTick()
    setTimeout(() => window.print(), 160)
  } else if (actionId === 'copy-rich') {
    if (contentRef.value) {
      const ok = await copyAsRichText(contentRef.value)
      if (ok) showToast('已复制富文本排版，可直接粘贴至公众号 / 知乎')
      else showToast('复制失败，请稍后重试')
    }
  } else if (actionId === 'export-html') {
    const docTitle = currentDocBasename.value
    if (contentRef.value) {
      const ok = await exportElementAsStandaloneHtml(docTitle, contentRef.value, cleanDocHref(currentActiveHref.value))
      showToast(ok ? '已成功导出单文件 HTML' : '导出失败，请稍后重试')
    } else {
      exportAsStandaloneHtml(docTitle, renderedHtml.value)
      showToast('已成功导出单文件 HTML')
    }
  } else if (actionId === 'export-md') {
    const docTitle = currentDocBasename.value
    const md = contentRef.value && isEditMode.value ? await domToMarkdown(contentRef.value) : rawMarkdownContent.value
    downloadMarkdownFallback(`${docTitle}.md`, md)
    showToast('已成功下载 Markdown 文件')
  }
}

function handlePopState(e: PopStateEvent) {
  const state = (e.state || {}) as { mdrHref?: unknown; href?: unknown }
  const stateHref = typeof state.mdrHref === 'string' && state.mdrHref
    ? state.mdrHref
    : typeof state.href === 'string' && state.href
      ? state.href
      : null
  const parsed = parseDocUrl(window.location.href)
  const target = stateHref || parsed.docHref || window.location.href.split('#')[0]
  if (!target || pendingSwitchHref === target) return
  if (isSameDocument(target, currentActiveHref.value)) {
    if (parsed.anchor) void scrollToAnchorWithRetry(parsed.anchor, currentActiveHref.value)
    return
  }
  // popstate 已经在浏览器历史栈中移动，禁止再 pushState 破坏前进历史
  void switchToDocument(target, undefined, { anchor: parsed.anchor, skipUrlSync: true })
}

function handleHashChange() {
  const parsed = parseDocUrl(window.location.href)
  if (!parsed.docHref) return
  if (pendingSwitchHref === parsed.docHref) return
  if (isSameDocument(parsed.docHref, currentActiveHref.value)) {
    if (parsed.anchor) void scrollToAnchorWithRetry(parsed.anchor, currentActiveHref.value)
    return
  }
  void switchToDocument(parsed.docHref, undefined, { anchor: parsed.anchor, skipUrlSync: true })
}

function flushCurrentScroll() {
  flushScrollPosition(currentActiveHref.value)
}

function handleVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    flushScrollPosition(currentActiveHref.value)
  }
}

function handleBeforeUnload(e: BeforeUnloadEvent) {
  if (isEditMode.value && isDirty.value) {
    e.preventDefault()
    e.returnValue = ''
  }
}

let lastViewportWidth = window.innerWidth
function handleResponsiveResize() {
  const w = window.innerWidth
  if (lastViewportWidth >= 1100 && w < 1100) {
    rightSideOpen.value = false
  }
  if (lastViewportWidth >= 900 && w < 900) {
    leftSideOpen.value = false
  }
  lastViewportWidth = w
}

function handleGlobalKeydown(e: KeyboardEvent) {
  // Tour 弹窗支持 Escape 退出（无更高层级弹窗打开时）
  if (
    e.key === 'Escape' &&
    tourVisible.value &&
    !searchVisible.value &&
    !settingsVisible.value &&
    !lightboxVisible.value
  ) {
    e.preventDefault()
    finishTour()
    return
  }

  const target = e.target as HTMLElement | null
  const isEditable = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  const isMeta = e.metaKey || e.ctrlKey
  const key = e.key.toLowerCase()
  const singleMeta = isMeta && !e.shiftKey && !e.altKey

  if (isEditable) {
    const appRoot = document.getElementById('mdr-root')
    const inApp = !!appRoot && !!target && appRoot.contains(target)
    const allowToggleSearch = inApp && singleMeta && key === 'k'
    const inEditor = inApp && !!contentRef.value && (target === contentRef.value || contentRef.value.contains(target))
    const allowSave = inEditor && singleMeta && key === 's'
    const allowExitEdit = inEditor && singleMeta && key === 'e'
    const allowRaw = inApp && isMeta && e.shiftKey && !e.altKey && key === 'm'
    if (!allowToggleSearch && !allowSave && !allowExitEdit && !allowRaw) return
  }

  if (singleMeta && key === 'k') {
    e.preventDefault()
    if (searchVisible.value) searchVisible.value = false
    else openSearchModal()
  } else if (singleMeta && key === 'b') {
    e.preventDefault()
    leftSideOpen.value = !leftSideOpen.value
  } else if (singleMeta && key === 'u') {
    e.preventDefault()
    rightSideOpen.value = !rightSideOpen.value
  } else if (singleMeta && key === 'e') {
    e.preventDefault()
    toggleEditMode()
  } else if (isMeta && e.shiftKey && !e.altKey && key === 'm') {
    e.preventDefault()
    toggleRawView()
  } else if (singleMeta && key === 's') {
    if (isEditMode.value) {
      e.preventDefault()
      void saveInPlace()
    }
  } else if (singleMeta && e.key === ',') {
    e.preventDefault()
    if (settingsVisible.value) settingsVisible.value = false
    else openSettingsModal()
  } else if (e.altKey && !isMeta && !e.shiftKey && e.code === 'KeyC') {
    // 使用 e.code 而非 e.key，避免 macOS Option+C 产出 'ç' 导致快捷键失效
    e.preventDefault()
    void handlePaletteAction('copy-rich')
  } else if (e.altKey && !isMeta && !e.shiftKey && e.code === 'KeyH') {
    e.preventDefault()
    void handlePaletteAction('export-html')
  } else if (e.altKey && !isMeta && !e.shiftKey && e.code === 'KeyS') {
    e.preventDefault()
    void handlePaletteAction('export-md')
  }
}

function handleStorageChanges(changes: Record<string, chrome.storage.StorageChange>, area: string) {
  if (area !== 'local' || !changes.settings) return
  const next = normalizeSettings(changes.settings.newValue)
  const nextPluginSig = JSON.stringify([...next.mdPlugins].sort())
  const pluginsChanged = nextPluginSig !== lastAppliedPluginSig
  settings.value = next
  syncDocWatcher()
  currentTheme.value = next.pageTheme
  const effectiveTheme = applyTheme(next.pageTheme)
  if (effectiveTheme !== lastAppliedEffectiveTheme) {
    lastAppliedEffectiveTheme = effectiveTheme
    void rerenderMermaidDiagrams()
  }
  applyCustomStyles(
    next.enableCustomCSS ? next.customCSS : undefined,
    next.enableCustomContentWidth ? next.customContentWidth : undefined,
    next.textFont,
    next.textSize
  )
  if (pluginsChanged && !isEditMode.value) {
    void updateMarkdown(rawMarkdownContent.value)
  }
}

function handleRuntimeMessage(msg: any) {
  if (msg?.type === 'command') {
    if (msg.command === 'toggleSide') leftSideOpen.value = !leftSideOpen.value
    if (msg.command === 'togglePageTheme') toggleTheme()
  }
}

let isUnmounted = false
let unsubThemeChange: (() => void) | null = null

onMounted(async () => {
  try {
    history.scrollRestoration = 'manual'
  } catch {}
  window.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('scroll', handleWindowScroll, { passive: true })
  window.addEventListener('popstate', handlePopState)
  window.addEventListener('hashchange', handleHashChange)
  window.addEventListener('pagehide', flushCurrentScroll)
  window.addEventListener('beforeunload', handleBeforeUnload)
  window.addEventListener('resize', handleResponsiveResize, { passive: true })
  document.addEventListener('visibilitychange', handleVisibilityChange)
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener(handleStorageChanges)
  }
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener(handleRuntimeMessage)
  }
  unsubThemeChange = onEffectiveThemeChange((effective) => {
    if (effective !== lastAppliedEffectiveTheme) {
      lastAppliedEffectiveTheme = effective
      void rerenderMermaidDiagrams()
    }
  })

  updateReadingProgress()
  await loadSettings()
  if (isUnmounted) return

  currentTheme.value = settings.value.pageTheme || 'auto'
  lastAppliedEffectiveTheme = applyTheme(currentTheme.value)
  applyCustomStyles(
    settings.value.enableCustomCSS ? settings.value.customCSS : undefined,
    settings.value.enableCustomContentWidth ? settings.value.customContentWidth : undefined,
    settings.value.textFont,
    settings.value.textSize
  )

  await updateMarkdown(props.initialContent)
  if (isUnmounted) return

  const initial = parseDocUrl(window.location.href)
  if (initial.docHref && !isSameDocument(initial.docHref, currentActiveHref.value)) {
    // skipFlushOld: 避免未渲染宿主页以 scrollY=0 冲掉原有滚动记忆
    await switchToDocument(initial.docHref, undefined, {
      replace: true,
      anchor: initial.anchor,
      skipFlushOld: true
    })
  } else if (initial.anchor) {
    await scrollToAnchorWithRetry(initial.anchor)
  } else {
    await restoreDocScroll(currentActiveHref.value, scrollSwitchSeq)
  }
  if (isUnmounted) return

  // 初始文档解析完成后再启动文件监听，避免在解析 #mdr-doc= 前误检宿主页或目录页
  syncDocWatcher()

  if (window.innerWidth < 1100) {
    rightSideOpen.value = false
  }

  if (!(await hasSeenFlag(SEEN_TOUR_KEY))) {
    if (!isUnmounted) startTour()
  }
})

onUnmounted(() => {
  isUnmounted = true
  flushCurrentScroll()
  if (tourVisible.value) {
    finishTour(false)
  }
  if (toastTimer !== null) {
    clearTimeout(toastTimer)
    toastTimer = null
  }
  if (docWatcher) {
    docWatcher.stop()
    docWatcher = null
  }
  if (unsubThemeChange) {
    unsubThemeChange()
    unsubThemeChange = null
  }
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('scroll', handleWindowScroll)
  window.removeEventListener('popstate', handlePopState)
  window.removeEventListener('hashchange', handleHashChange)
  window.removeEventListener('pagehide', flushCurrentScroll)
  window.removeEventListener('beforeunload', handleBeforeUnload)
  window.removeEventListener('resize', handleResponsiveResize)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
    chrome.storage.onChanged.removeListener(handleStorageChanges)
  }
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.removeListener(handleRuntimeMessage)
  }
})
</script>

<style scoped>
.mdr-raw-pill--active {
  background: var(--btn-primary-bg, var(--primary-color));
  color: var(--btn-primary-text, #ffffff);
  border-color: transparent;
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.2);
}

.mdr-raw-pill--idle {
  background: var(--bg-card);
  color: var(--text-secondary);
  border-color: var(--border-color);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
}

.mdr-raw-pill--idle:hover {
  color: var(--text-primary);
  border-color: var(--text-muted);
}

.toast-fade-enter-active,
.toast-fade-leave-active {
  transition: opacity 0.18s ease;
}

.toast-fade-enter-from,
.toast-fade-leave-to {
  opacity: 0;
}

/* R5 RAW source view: plain pre over the held markdown, theme-aware */
.mdr-raw-view {
  margin: 0;
  padding: 16px 18px;
  border-radius: 12px;
  border: 1px solid var(--border-color);
  background: var(--bg-subtle);
  color: var(--text-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
}

/* In-Place WYSIWYG Editing Styles */
.mdr-in-place-editing {
  outline: none;
  cursor: text;
}

.mdr-in-place-editing :deep(p),
.mdr-in-place-editing :deep(h1),
.mdr-in-place-editing :deep(h2),
.mdr-in-place-editing :deep(h3),
.mdr-in-place-editing :deep(h4),
.mdr-in-place-editing :deep(h5),
.mdr-in-place-editing :deep(h6),
.mdr-in-place-editing :deep(blockquote),
.mdr-in-place-editing :deep(pre),
.mdr-in-place-editing :deep(table),
.mdr-in-place-editing :deep(ul),
.mdr-in-place-editing :deep(ol) {
  position: relative;
  transition: box-shadow 0.15s ease, background-color 0.15s ease;
  border-radius: 4px;
}

.mdr-in-place-editing :deep(p:hover),
.mdr-in-place-editing :deep(h1:hover),
.mdr-in-place-editing :deep(h2:hover),
.mdr-in-place-editing :deep(h3:hover),
.mdr-in-place-editing :deep(blockquote:hover),
.mdr-in-place-editing :deep(pre:hover),
.mdr-in-place-editing :deep(table:hover) {
  box-shadow: 0 0 0 1px var(--border-color);
}

.mdr-in-place-editing :deep(p:focus),
.mdr-in-place-editing :deep(h1:focus),
.mdr-in-place-editing :deep(h2:focus),
.mdr-in-place-editing :deep(h3:focus),
.mdr-in-place-editing :deep(blockquote:focus),
.mdr-in-place-editing :deep(pre:focus),
.mdr-in-place-editing :deep(table:focus) {
  box-shadow: 0 0 0 1.5px var(--primary-color) !important;
  background-color: var(--bg-hover);
  outline: none;
}
</style>
