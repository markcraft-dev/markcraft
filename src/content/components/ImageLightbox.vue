<template>
  <transition name="fade">
    <div
      v-if="visible"
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
      class="fixed inset-0 z-70 flex items-center justify-center bg-black/85 backdrop-blur-md select-none print:hidden"
      @click.self="$emit('close')"
    >
      <!-- Top Action Bar -->
      <div class="absolute top-16px right-20px flex items-center gap-10px z-50">
        <!-- Download Button -->
        <button
          type="button"
          class="flex items-center gap-6px py-7px px-14px rounded-full bg-white/15 hover:bg-white/25 text-white text-12px transition-colors cursor-pointer border-0 outline-none backdrop-blur-md"
          title="下载原图"
          @click="downloadImage"
        >
          <SvgIcon name="download" class="w-4 h-4" />
          <span>下载图片</span>
        </button>

        <!-- Close Button -->
        <button
          type="button"
          class="w-34px h-34px flex items-center justify-center rounded-full bg-white/15 hover:bg-white/25 text-white transition-colors cursor-pointer border-0 outline-none backdrop-blur-md"
          title="关闭"
          aria-label="关闭"
          @click="$emit('close')"
        >
          <SvgIcon name="close" class="w-4 h-4" />
        </button>
      </div>

      <!-- Zoom Controls Bottom Bar -->
      <div class="absolute bottom-24px left-1/2 -translate-x-1/2 flex items-center gap-12px px-16px py-8px rounded-full bg-black/65 text-white text-12px backdrop-blur-md border border-white/15 z-50">
        <button type="button" class="hover:text-blue-400 cursor-pointer border-0 outline-none text-14px font-bold px-4px bg-transparent text-white" aria-label="缩小" @click="zoomOut">-</button>
        <span class="font-mono text-11px opacity-85 min-w-36px text-center">{{ Math.round(scale * 100) }}%</span>
        <button type="button" class="hover:text-blue-400 cursor-pointer border-0 outline-none text-14px font-bold px-4px bg-transparent text-white" aria-label="放大" @click="zoomIn">+</button>
        <div class="w-1px h-12px bg-white/20"></div>
        <button type="button" class="hover:text-blue-400 cursor-pointer border-0 outline-none text-11px bg-transparent text-white" @click="resetZoom">重置</button>
      </div>

      <!-- Main Image Preview Container（放大后支持拖拽平移） -->
      <div
        class="max-w-[90vw] max-h-[85vh] flex items-center justify-center overflow-hidden"
        :class="scale > 1 ? (isDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'"
        @mousedown="startDrag"
      >
        <img
          :src="src"
          :alt="alt"
          draggable="false"
          class="max-w-full max-h-[85vh] object-contain rounded shadow-2xl"
          :class="isDragging ? '' : 'transition-transform duration-150'"
          :style="{ transform: `translate(${offsetX}px, ${offsetY}px) scale(${scale})` }"
        />
      </div>
    </div>
  </transition>
</template>

<script setup lang="ts">
import SvgIcon from '@/components/SvgIcon.vue'
import { ref, watch, onMounted, onUnmounted } from 'vue'

const props = defineProps<{
  visible: boolean
  src: string
  alt?: string
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const scale = ref(1)
const offsetX = ref(0)
const offsetY = ref(0)
const isDragging = ref(false)
let dragCleanup: (() => void) | null = null

watch(
  () => props.visible,
  (val) => {
    if (val) resetZoom()
    else dragCleanup?.()
  }
)

function zoomIn() {
  scale.value = Math.min(3, scale.value + 0.25)
}

function zoomOut() {
  scale.value = Math.max(0.25, scale.value - 0.25)
  if (scale.value <= 1) {
    offsetX.value = 0
    offsetY.value = 0
  }
}

function resetZoom() {
  scale.value = 1
  offsetX.value = 0
  offsetY.value = 0
}

function startDrag(e: MouseEvent) {
  if (scale.value <= 1 || e.button !== 0) return
  e.preventDefault()
  dragCleanup?.()
  isDragging.value = true
  const startX = e.clientX
  const startY = e.clientY
  const baseX = offsetX.value
  const baseY = offsetY.value

  const onMove = (ev: MouseEvent) => {
    offsetX.value = baseX + (ev.clientX - startX)
    offsetY.value = baseY + (ev.clientY - startY)
  }

  const cleanup = () => {
    isDragging.value = false
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', cleanup)
    dragCleanup = null
  }

  dragCleanup = cleanup
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', cleanup)
}

function deriveDownloadFilename(src: string, alt?: string): string {
  const pathPart = src.split('#')[0].split('?')[0]
  const rawBase = pathPart.split('/').pop() || ''
  const extMatch = rawBase.match(/\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i)
  const ext = extMatch ? extMatch[0].toLowerCase() : '.png'
  const cleanAlt = (alt || '').trim().replace(/[\\/:*?"<>|]+/g, '_')
  if (cleanAlt) {
    return /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i.test(cleanAlt) ? cleanAlt : `${cleanAlt}${ext}`
  }
  const cleanBase = rawBase.replace(/[\\/:*?"<>|]+/g, '_')
  if (cleanBase && extMatch) return cleanBase
  return `image${ext}`
}

async function downloadImage() {
  const filename = deriveDownloadFilename(props.src, props.alt)
  if (props.src.startsWith('data:') || props.src.startsWith('blob:')) {
    triggerAnchorDownload(props.src, filename)
    return
  }
  try {
    const res = await fetch(props.src)
    if (res.ok) {
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      triggerAnchorDownload(url, filename)
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      return
    }
  } catch {
    // 跨域图片受 CORS 限制时回退为新标签打开
  }
  const a = document.createElement('a')
  a.href = props.src
  a.download = filename
  a.target = '_blank'
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

function triggerAnchorDownload(href: string, filename: string) {
  const a = document.createElement('a')
  a.href = href
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

function handleKeyDown(e: KeyboardEvent) {
  if (props.visible && e.key === 'Escape') {
    e.preventDefault()
    e.stopImmediatePropagation()
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown, true)
})

onUnmounted(() => {
  dragCleanup?.()
  window.removeEventListener('keydown', handleKeyDown, true)
})
</script>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.2s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
