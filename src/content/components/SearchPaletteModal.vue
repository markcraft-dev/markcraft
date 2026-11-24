<template>
  <transition name="modal-fade">
    <div
      v-if="visible"
      class="print:hidden fixed inset-0 z-60 flex items-start justify-center pt-12vh p-16px sm:p-24px bg-black/45 backdrop-blur-[6px] select-none"
      @click.self="$emit('close')"
    >
      <!-- Wide-Screen Responsive Command Palette Card -->
      <div
        role="dialog"
        aria-modal="true"
        aria-label="快速搜索与指令"
        class="search-palette w-full max-w-[min(90vw,760px)] bg-[--bg-page] text-[--text-primary] rounded-2xl shadow-2xl border border-[--border-color] flex flex-col overflow-hidden"
      >
        <!-- Top Prominent Search Input Row -->
        <div class="flex items-center px-18px py-14px border-b border-[--border-color] bg-[--bg-page] gap-12px">
          <div class="p-6px rounded-lg bg-[--primary-light] text-[--primary-color] flex-shrink-0">
            <SvgIcon name="search" class="w-4.5 h-4.5" />
          </div>
          <input
            ref="inputRef"
            v-model="query"
            type="text"
            placeholder="搜索文档、章节标题或快捷指令..."
            class="flex-1 text-15px font-medium bg-transparent border-0 outline-none text-[--text-primary] placeholder-[--text-muted] select-text"
            @compositionstart="isComposing = true"
            @compositionend="isComposing = false"
          />
          <div class="flex items-center gap-6px">
            <span v-if="query" class="text-11px text-[--text-muted] font-mono mr-4px">
              找到 {{ activeListLength }} 项
            </span>
            <kbd class="mdr-kbd text-10px font-mono">ESC</kbd>
          </div>
        </div>

        <!-- Tab Switcher: 文件/章节 vs 全文检索 -->
        <div class="flex items-center gap-6px px-12px pt-8px" role="tablist" aria-label="搜索模式">
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'files'"
            class="px-10px py-4px rounded-lg text-12px font-medium transition-colors cursor-pointer border-0 outline-none"
            :class="activeTab === 'files'
              ? 'bg-[--primary-light] text-[--primary-color]'
              : 'text-[--text-muted] hover:text-[--text-primary] hover:bg-[--bg-hover]'"
            @click="switchTab('files')"
          >
            文件 / 章节
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="activeTab === 'content'"
            class="px-10px py-4px rounded-lg text-12px font-medium transition-colors cursor-pointer border-0 outline-none flex items-center gap-5px"
            :class="activeTab === 'content'
              ? 'bg-[--primary-light] text-[--primary-color]'
              : 'text-[--text-muted] hover:text-[--text-primary] hover:bg-[--bg-hover]'"
            @click="switchTab('content')"
          >
            全文
            <span
              v-if="activeTab === 'content' && fulltextHits.length > 0"
              class="ft-count-badge text-10px font-mono px-5px py-1px rounded-full"
            >{{ fulltextHits.length }}</span>
          </button>
          <span v-if="activeTab === 'content' && ftStatusText" class="ml-auto text-10px font-mono text-[--text-muted]">
            {{ ftStatusText }}
          </span>
        </div>

        <!-- Scrollable Search Results List -->
        <div ref="listRef" class="max-h-[min(58vh,520px)] overflow-y-auto p-10px flex flex-col gap-3px">
          <!-- Files & Outline Section -->
          <div v-if="activeTab === 'files' && filteredItems.length > 0">
            <div class="px-12px py-6px text-11px font-semibold text-[--text-muted] uppercase tracking-wider flex items-center justify-between">
              <span>{{ query ? '匹配结果' : '文档与章节' }}</span>
              <span class="text-10px font-normal opacity-80">↑ ↓ 选择，Enter 确认</span>
            </div>

            <div
              v-for="(item, idx) in filteredItems"
              :key="item.id || item.href"
              :data-palette-selected="selectedIndex === idx ? 'true' : undefined"
              class="palette-row flex items-center justify-between px-12px py-9px rounded-xl cursor-pointer transition-colors select-none group"
              :class="selectedIndex === idx
                ? 'palette-row--active bg-[--bg-hover] text-[--text-primary] font-medium'
                : 'text-[--text-secondary] hover:bg-[--bg-hover] hover:text-[--text-primary]'"
              @mouseenter="selectedIndex = idx"
              @click="handleItemClick(item)"
            >
              <!-- File Name & Path Info -->
              <div class="flex items-center gap-10px min-w-0 flex-1 mr-14px">
                <span class="p-5px rounded-lg bg-[--bg-subtle] border border-[--border-subtle] flex-shrink-0">
                  <SvgIcon name="file-markdown" v-if="!item.isHeading" class="w-4 h-4 text-[--primary-color]" />
                  <SvgIcon name="outline" v-else class="w-4 h-4 text-[--primary-color]" />
                </span>

                <div class="flex flex-col min-w-0">
                  <div class="flex items-center gap-8px">
                    <span class="text-13px font-semibold text-[--text-primary] truncate tracking-tight">{{ item.title }}</span>
                  </div>
                  <span v-if="item.subPath" class="text-11px text-[--text-muted] truncate font-mono mt-1px">
                    {{ item.subPath }}
                  </span>
                </div>
              </div>

              <!-- Action Indicator Pill -->
              <div class="flex items-center gap-6px flex-shrink-0">
                <span
                  v-if="selectedIndex === idx"
                  class="palette-open-pill text-11px font-mono text-[--primary-color] px-8px py-3px rounded-md bg-[--primary-light] font-semibold flex items-center gap-4px"
                >
                  ↵ 打开
                </span>
              </div>
            </div>
          </div>

          <!-- Empty State -->
          <div v-else-if="activeTab === 'files' && query" class="flex flex-col items-center justify-center p-36px text-center text-13px text-[--text-muted]">
            <SvgIcon name="search" class="w-8 h-8 mb-8px opacity-25 text-[--text-muted]" />
            <span>未找到与 “{{ query }}” 相关的文档或章节</span>
          </div>

          <!-- Full-text Section -->
          <div v-else-if="activeTab === 'content'">
            <div class="px-12px py-6px text-11px font-semibold text-[--text-muted] uppercase tracking-wider flex items-center justify-between">
              <span>全文匹配</span>
              <span class="text-10px font-normal opacity-80">↑ ↓ 选择，Enter 确认</span>
            </div>

            <div v-if="ftStatus.state === 'unsupported'" class="flex flex-col items-center justify-center p-36px text-center text-13px text-[--text-muted]">
              <SvgIcon name="search" class="w-8 h-8 mb-8px opacity-25 text-[--text-muted]" />
              <span>全文检索仅支持本地文件夹</span>
            </div>

            <div v-else-if="ftStatus.state === 'indexing'" class="flex flex-col items-center justify-center p-36px text-center text-13px text-[--text-muted]">
              <SvgIcon name="search" class="w-8 h-8 mb-8px opacity-25 text-[--text-muted] animate-pulse" />
              <span>正在建立全文索引 {{ ftStatus.indexed }}/{{ ftStatus.total }}…</span>
            </div>

            <div v-else-if="!query" class="flex flex-col items-center justify-center p-36px text-center text-13px text-[--text-muted]">
              <SvgIcon name="search" class="w-8 h-8 mb-8px opacity-25 text-[--text-muted]" />
              <span>输入关键词搜索全部文档正文</span>
            </div>

            <template v-else-if="fulltextHits.length > 0">
              <div
                v-for="(item, cIdx) in fulltextHits"
                :key="item.id || item.href"
                :data-palette-selected="selectedIndex === cIdx ? 'true' : undefined"
                class="palette-row flex items-center justify-between px-12px py-9px rounded-xl cursor-pointer transition-colors select-none group"
                :class="selectedIndex === cIdx
                  ? 'palette-row--active bg-[--bg-hover] text-[--text-primary] font-medium'
                  : 'text-[--text-secondary] hover:bg-[--bg-hover] hover:text-[--text-primary]'"
                @mouseenter="selectedIndex = cIdx"
                @click="handleItemClick(item)"
              >
                <!-- File Name + Snippet -->
                <div class="flex items-center gap-10px min-w-0 flex-1 mr-14px">
                  <span class="p-5px rounded-lg bg-[--bg-subtle] border border-[--border-subtle] flex-shrink-0">
                    <SvgIcon name="file-markdown" class="w-4 h-4 text-[--primary-color]" />
                  </span>

                  <div class="flex flex-col min-w-0">
                    <div class="flex items-center gap-8px">
                      <span class="text-13px font-semibold text-[--text-primary] truncate tracking-tight">{{ item.title }}</span>
                    </div>
                    <span v-if="item.subPath" class="text-11px text-[--text-muted] truncate font-mono mt-1px">
                      {{ item.subPath }}
                    </span>
                    <div v-if="item.snippetHtml" class="mdr-ft-snippet" v-html="item.snippetHtml"></div>
                  </div>
                </div>

                <!-- Action Indicator Pill -->
                <div class="flex items-center gap-6px flex-shrink-0">
                  <span
                    v-if="selectedIndex === cIdx"
                    class="palette-open-pill text-11px font-mono text-[--primary-color] px-8px py-3px rounded-md bg-[--primary-light] font-semibold flex items-center gap-4px"
                  >
                    ↵ 打开
                  </span>
                </div>
              </div>
            </template>

            <div v-else class="flex flex-col items-center justify-center p-36px text-center text-13px text-[--text-muted]">
              <SvgIcon name="search" class="w-8 h-8 mb-8px opacity-25 text-[--text-muted]" />
              <span>正文中未找到 “{{ query }}”</span>
            </div>
          </div>

          <!-- Quick Actions Section -->
          <div class="mt-8px pt-8px border-t border-[--border-subtle]">
            <div class="px-12px py-6px text-11px font-semibold text-[--text-muted] uppercase tracking-wider">
              快捷指令
            </div>

            <div
              v-for="(action, aIdx) in actions"
              :key="action.id"
              :data-palette-selected="selectedIndex === activeListLength + aIdx ? 'true' : undefined"
              class="palette-row flex items-center justify-between px-12px py-8px rounded-xl cursor-pointer text-13px transition-colors select-none group"
              :class="selectedIndex === activeListLength + aIdx
                ? 'palette-row--active bg-[--bg-hover] text-[--text-primary] font-medium'
                : 'text-[--text-secondary] hover:bg-[--bg-hover] hover:text-[--text-primary]'"
              @mouseenter="selectedIndex = activeListLength + aIdx"
              @click="handleActionClick(action)"
            >
              <div class="flex items-center gap-10px">
                <span class="p-5px rounded-lg bg-[--bg-subtle] border border-[--border-subtle] flex-shrink-0 text-[--text-muted] group-hover:text-[--text-primary] transition-colors">
                  <SvgIcon :name="action.icon" class="w-4 h-4" />
                </span>
                <span class="font-medium">{{ action.title }}</span>
              </div>
              <kbd v-if="action.shortcut" class="mdr-kbd text-10px font-mono">
                {{ action.shortcut }}
              </kbd>
            </div>
          </div>
        </div>

        <!-- Footer Bar with Keyboard Hints -->
        <div class="px-16px py-9px border-t border-[--border-color] bg-[--bg-subtle] flex items-center justify-between text-11px text-[--text-muted]">
          <div class="flex items-center gap-14px">
            <span class="flex items-center gap-4px"><kbd class="mdr-kbd text-10px font-mono">↑</kbd><kbd class="mdr-kbd text-10px font-mono">↓</kbd> 导航</span>
            <span class="flex items-center gap-4px"><kbd class="mdr-kbd text-10px font-mono">↵</kbd> 确认</span>
            <span class="flex items-center gap-4px"><kbd class="mdr-kbd text-10px font-mono">ESC</kbd> 退出</span>
          </div>
          <span class="text-11px opacity-75">快速跳转</span>
        </div>
      </div>
    </div>
  </transition>
</template>

<script setup lang="ts">
import SvgIcon from '@/components/SvgIcon.vue'
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { searchPalette, type PaletteItem } from '../core/palette'
import {
  ensureFulltextIndex,
  searchFulltext,
  renderSnippetHtml,
  getFulltextStatus,
  FULLTEXT_LIMIT,
  type FulltextStatus
} from '../core/search-index'
import type { TreeNodeItem, OutlineItem } from '@/shared/types'

export type { PaletteItem }

const props = defineProps<{
  visible: boolean
  files: TreeNodeItem[]
  headings: OutlineItem[]
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'select-file', item: PaletteItem): void
  (e: 'select-heading', id: string): void
  (e: 'trigger-action', actionId: string): void
}>()

const query = ref('')
const selectedIndex = ref(0)
const isComposing = ref(false)
const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLElement | null>(null)
const activeTab = ref<'files' | 'content'>('files')
const fulltextHits = ref<PaletteItem[]>([])
const ftStatus = ref<FulltextStatus>(getFulltextStatus())
const ftElapsed = ref(0)
let ftDebounce: number | null = null

const ftStatusText = computed(() => {
  if (activeTab.value !== 'content') return ''
  if (ftStatus.value.state === 'indexing') return `索引 ${ftStatus.value.indexed}/${ftStatus.value.total}`
  if (ftStatus.value.state === 'ready' && query.value.trim()) {
    return `${fulltextHits.value.length} 项 · ${ftElapsed.value.toFixed(0)} ms`
  }
  return ''
})

const actions = [
  { id: 'copy-rich', title: '一键复制富文本', shortcut: '⌥C', icon: 'copy' },
  { id: 'export-html', title: '导出为离线 HTML', shortcut: '⌥H', icon: 'download' },
  { id: 'export-md', title: '下载 Markdown 文件', shortcut: '⌥S', icon: 'download' },
  { id: 'settings', title: '打开偏好设置', shortcut: '⌘,', icon: 'settings' },
  { id: 'theme', title: '切换界面主题', shortcut: '⌥⇧T', icon: 'sun' },
  { id: 'raw', title: '切换所见即所得编辑', shortcut: '⌘E', icon: 'file-code' },
  { id: 'fullscreen', title: '全屏沉浸阅读', shortcut: '', icon: 'maximize' },
  { id: 'print', title: '打印 / 导出 PDF', shortcut: '⌘P', icon: 'printer' }
]

const filteredItems = ref<PaletteItem[]>([])
let searchSeq = 0

function clampSelectedIndex() {
  const max = totalCount.value
  if (max <= 0) {
    selectedIndex.value = 0
  } else if (selectedIndex.value >= max) {
    selectedIndex.value = max - 1
  } else if (selectedIndex.value < 0) {
    selectedIndex.value = 0
  }
}

async function runContentSearch(): Promise<void> {
  if (!props.visible) return
  const q = query.value
  if (!q.trim()) {
    fulltextHits.value = []
    clampSelectedIndex()
    return
  }
  const status = await ensureFulltextIndex(props.files, (s) => {
    ftStatus.value = s
  })
  ftStatus.value = status
  if (status.state !== 'ready') {
    fulltextHits.value = []
    clampSelectedIndex()
    return
  }
  const { hits, elapsedMs } = await searchFulltext(q, FULLTEXT_LIMIT)
  if (q !== query.value || activeTab.value !== 'content' || !props.visible) return
  ftElapsed.value = elapsedMs
  fulltextHits.value = hits.map((h) => ({
    id: h.href,
    title: h.title,
    href: h.href,
    subPath: '全文匹配',
    snippetHtml: renderSnippetHtml(h.snippet, h.highlights)
  }))
  clampSelectedIndex()
}

function switchTab(tab: 'files' | 'content'): void {
  if (activeTab.value === tab) {
    inputRef.value?.focus()
    return
  }
  activeTab.value = tab
  selectedIndex.value = 0
  nextTick(() => inputRef.value?.focus())
}

watch(
  [() => props.visible, () => props.files, () => props.headings, query, activeTab],
  async () => {
    if (!props.visible) return
    if (activeTab.value === 'content') {
      if (ftDebounce !== null) window.clearTimeout(ftDebounce)
      ftDebounce = window.setTimeout(() => {
        ftDebounce = null
        void runContentSearch()
      }, 150)
      return
    }
    const seq = ++searchSeq
    const items = await searchPalette(props.files, props.headings, query.value)
    if (seq === searchSeq && props.visible) {
      filteredItems.value = items
      clampSelectedIndex()
    }
  },
  { immediate: true }
)

const activeListLength = computed(() =>
  activeTab.value === 'content' ? fulltextHits.value.length : filteredItems.value.length
)
const totalCount = computed(() => activeListLength.value + actions.length)

function moveSelection(delta: number) {
  const max = totalCount.value
  if (max === 0) return
  selectedIndex.value = (selectedIndex.value + delta + max) % max
  nextTick(() => {
    listRef.value
      ?.querySelector<HTMLElement>('[data-palette-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  })
}

function selectCurrent() {
  if (activeTab.value === 'content') {
    const list = fulltextHits.value
    if (selectedIndex.value < list.length) {
      handleItemClick(list[selectedIndex.value])
    } else {
      const action = actions[selectedIndex.value - list.length]
      if (action) handleActionClick(action)
    }
    return
  }
  const list = filteredItems.value
  if (selectedIndex.value < list.length) {
    handleItemClick(list[selectedIndex.value])
  } else {
    const action = actions[selectedIndex.value - list.length]
    if (action) handleActionClick(action)
  }
}

function handleItemClick(item: PaletteItem) {
  emit('close')
  if (item.isHeading) {
    emit('select-heading', item.href.slice(1))
  } else {
    emit('select-file', item)
  }
}

function handleActionClick(action: { id: string }) {
  emit('close')
  emit('trigger-action', action.id)
}

// 弹窗可见时在窗口级别拦截键盘导航与 Esc，避免点击 Tab 失焦后按键失效，并完整兼容中文 IME 组合输入
function handleWindowKeydown(e: KeyboardEvent) {
  if (!props.visible) return
  if (e.isComposing || isComposing.value || e.keyCode === 229) return

  if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    emit('close')
  } else if (e.key === 'ArrowDown') {
    e.preventDefault()
    moveSelection(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    moveSelection(-1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    selectCurrent()
  }
}

watch(
  () => props.visible,
  (val) => {
    if (val) {
      query.value = ''
      selectedIndex.value = 0
      activeTab.value = 'files'
      fulltextHits.value = []
      ftElapsed.value = 0
      ftStatus.value = getFulltextStatus()
      nextTick(() => inputRef.value?.focus())
      void ensureFulltextIndex(props.files, (s) => {
        ftStatus.value = s
      }).then((s) => {
        ftStatus.value = s
      })
    } else {
      isComposing.value = false
      if (ftDebounce !== null) {
        window.clearTimeout(ftDebounce)
        ftDebounce = null
      }
    }
  }
)

onMounted(() => {
  window.addEventListener('keydown', handleWindowKeydown)
})

onUnmounted(() => {
  if (ftDebounce !== null) {
    window.clearTimeout(ftDebounce)
    ftDebounce = null
  }
  window.removeEventListener('keydown', handleWindowKeydown)
})
</script>

<style scoped>
.palette-row--active {
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--primary-color) 42%, transparent);
}

.palette-open-pill {
  border: 1px solid color-mix(in srgb, var(--primary-color) 30%, transparent);
}

.ft-count-badge {
  background: color-mix(in srgb, var(--primary-color) 18%, transparent);
  color: var(--primary-color);
  font-weight: 600;
}

.mdr-ft-snippet {
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  margin-top: 2px;
  white-space: normal;
}
.mdr-ft-snippet :deep(.mdr-ft-mark) {
  background: var(--primary-light);
  color: var(--primary-color);
  border-radius: 3px;
  padding: 0 1px;
  font-weight: 600;
}
.modal-fade-enter-active,
.modal-fade-leave-active {
  transition: opacity 0.15s ease, transform 0.15s ease;
}
.modal-fade-enter-from,
.modal-fade-leave-to {
  opacity: 0;
  transform: scale(0.98);
}
</style>
