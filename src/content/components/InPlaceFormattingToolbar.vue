<template>
  <div
    v-show="visible"
    ref="toolbarRef"
    class="mdr-in-place-toolbar print:hidden fixed z-50 flex items-center gap-2px p-4px rounded-2xl bg-[#18181b]/95 backdrop-blur-xl text-white shadow-2xl border border-white/15 ring-1 ring-black/40 select-none transition-opacity"
    :style="{
      left: `${position.x}px`,
      top: `${position.y}px`,
      transform: placeBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)'
    }"
    @mousedown.prevent
  >
    <button type="button" class="fmt-btn" title="加粗" aria-label="加粗" @click="exec('bold')">
      <SvgIcon name="bold" class="w-3.5 h-3.5" />
    </button>
    <button type="button" class="fmt-btn" title="斜体" aria-label="斜体" @click="exec('italic')">
      <SvgIcon name="italic" class="w-3.5 h-3.5" />
    </button>
    <button type="button" class="fmt-btn" title="删除线" aria-label="删除线" @click="exec('strikeThrough')">
      <SvgIcon name="strikethrough" class="w-3.5 h-3.5" />
    </button>

    <div class="w-1px h-12px bg-white/20 mx-2px"></div>

    <button type="button" class="fmt-btn text-11px font-mono font-bold" title="二级标题" @click="formatBlock('h2')">
      H2
    </button>
    <button type="button" class="fmt-btn text-11px font-mono font-bold" title="三级标题" @click="formatBlock('h3')">
      H3
    </button>
    <button type="button" class="fmt-btn text-11px font-mono" title="正文段落" @click="formatBlock('p')">
      P
    </button>

    <div class="w-1px h-12px bg-white/20 mx-2px"></div>

    <button type="button" class="fmt-btn" title="引用段落" aria-label="引用段落" @click="formatBlock('blockquote')">
      <SvgIcon name="quote" class="w-3.5 h-3.5" />
    </button>
    <button type="button" class="fmt-btn" title="行内代码" aria-label="行内代码" @click="wrapInlineCode">
      <SvgIcon name="code" class="w-3.5 h-3.5" />
    </button>
    <button type="button" class="fmt-btn" title="无序列表" aria-label="无序列表" @click="exec('insertUnorderedList')">
      <SvgIcon name="list" class="w-3.5 h-3.5" />
    </button>
    <button type="button" class="fmt-btn" title="插入超链接" aria-label="插入超链接" @click="insertLink">
      <SvgIcon name="link" class="w-3.5 h-3.5" />
    </button>
  </div>
</template>

<script setup lang="ts">
import SvgIcon from '@/components/SvgIcon.vue'
import { ref, watch, onMounted, onUnmounted } from 'vue'

const props = defineProps<{
  active: boolean
  container: HTMLElement | null
}>()

const visible = ref(false)
const placeBelow = ref(false)
const position = ref({ x: 0, y: 0 })
const toolbarRef = ref<HTMLElement | null>(null)
let selTimer: number | null = null

function isSafeLinkInput(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('#') || trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    return true
  }
  // 校验显式协议，拒绝 javascript:/data:/vbscript:
  const colonIdx = trimmed.indexOf(':')
  const slashIdx = trimmed.indexOf('/')
  if (colonIdx !== -1 && (slashIdx === -1 || colonIdx < slashIdx)) {
    const scheme = trimmed.slice(0, colonIdx).toLowerCase()
    return scheme === 'http' || scheme === 'https' || scheme === 'mailto' || scheme === 'tel'
  }
  return true
}

function updateToolbarPosition() {
  if (!props.active || !props.container) {
    visible.value = false
    return
  }

  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    visible.value = false
    return
  }

  const range = selection.getRangeAt(0)
  if (!props.container.contains(range.commonAncestorContainer)) {
    visible.value = false
    return
  }

  const rect = range.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) {
    visible.value = false
    return
  }

  // 顶部距 TopHeader 太近时自动翻转到选区下方，避免被顶栏遮挡
  const shouldFlipBelow = rect.top < 96
  placeBelow.value = shouldFlipBelow

  const halfWidth = Math.max(140, (toolbarRef.value?.offsetWidth || 280) / 2)
  const minX = halfWidth + 12
  const maxX = Math.max(minX, window.innerWidth - halfWidth - 12)
  position.value = {
    x: Math.max(minX, Math.min(maxX, rect.left + rect.width / 2)),
    y: shouldFlipBelow ? Math.min(window.innerHeight - 44, rect.bottom + 8) : rect.top - 8
  }
  visible.value = true
}

function exec(command: string, value: string = '') {
  if (!props.active) return
  document.execCommand(command, false, value)
  updateToolbarPosition()
}

function formatBlock(tag: string) {
  if (!props.active) return
  document.execCommand('formatBlock', false, `<${tag}>`)
  updateToolbarPosition()
}

function wrapInlineCode() {
  if (!props.active || !props.container) return
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return
  const range = selection.getRangeAt(0)
  if (!props.container.contains(range.commonAncestorContainer)) return
  const codeEl = document.createElement('code')
  codeEl.appendChild(range.extractContents())
  range.insertNode(codeEl)
  selection.removeAllRanges()
  visible.value = false
  // DOM 手工变更不会自动触发 contenteditable input，需要补发事件让脏状态生效
  props.container.dispatchEvent(new Event('input', { bubbles: true }))
}

function insertLink() {
  if (!props.active) return
  const url = prompt('请输入链接地址：', 'https://')
  if (!url) return
  const trimmed = url.trim()
  if (!isSafeLinkInput(trimmed)) return
  exec('createLink', trimmed)
}

function handleSelectionChange() {
  if (selTimer !== null) window.clearTimeout(selTimer)
  selTimer = window.setTimeout(() => {
    selTimer = null
    updateToolbarPosition()
  }, 10)
}

function handleViewportShift() {
  if (visible.value) updateToolbarPosition()
}

watch(
  () => props.active,
  (isActive) => {
    if (!isActive) visible.value = false
  }
)

onMounted(() => {
  document.addEventListener('selectionchange', handleSelectionChange)
  window.addEventListener('scroll', handleViewportShift, { passive: true })
  window.addEventListener('resize', handleViewportShift, { passive: true })
})

onUnmounted(() => {
  if (selTimer !== null) window.clearTimeout(selTimer)
  document.removeEventListener('selectionchange', handleSelectionChange)
  window.removeEventListener('scroll', handleViewportShift)
  window.removeEventListener('resize', handleViewportShift)
})
</script>

<style scoped>
.fmt-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  padding: 0 7px;
  border-radius: 6px;
  color: #e4e4e7;
  cursor: pointer;
  border: 0;
  outline: none;
  background: transparent;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.fmt-btn:hover {
  background-color: rgba(255, 255, 255, 0.15);
  color: #ffffff;
}
</style>
