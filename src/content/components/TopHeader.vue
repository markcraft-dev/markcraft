<template>
  <header class="mdr-top-header fixed top-0 left-0 right-0 h-44px z-40 flex items-center justify-between px-12px bg-[--bg-header-glass] backdrop-blur-xl border-b border-[--border-color] print:hidden select-none transition-colors">
    <!-- Left Section: Sidebar Toggle & History Navigation Island -->
    <div class="flex items-center gap-2px p-2px rounded-lg bg-[--bg-subtle] border border-[--border-subtle] min-w-0 flex-shrink-0">
      <!-- Toggle Left Sidebar Button -->
      <IconButton
        v-if="isLocal"
        :title="leftOpen ? '收起侧边栏' : '展开侧边栏'"
        shortcut="⌘B"
        align="start"
        :active="leftOpen"
        @click="$emit('toggle-left-side')"
      >
        <SvgIcon name="sidebar-left" class="w-4 h-4" />
      </IconButton>

      <!-- History Back Button -->
      <IconButton
        title="后退"
        shortcut="⌘["
        :align="isLocal ? 'center' : 'start'"
        @click="goBack"
      >
        <SvgIcon name="arrow-left" class="w-4 h-4" />
      </IconButton>

      <!-- History Forward Button -->
      <IconButton
        title="前进"
        shortcut="⌘]"
        @click="goForward"
      >
        <SvgIcon name="arrow-right" class="w-4 h-4" />
      </IconButton>
    </div>

    <!-- Center Section: Interactive Breadcrumb Capsule -->
    <div class="flex-1 flex items-center justify-center px-10px min-w-0">
      <button
        type="button"
        class="breadcrumb-capsule flex items-center gap-6px py-4px px-12px rounded-full bg-[--bg-subtle] hover:bg-[--bg-hover] border border-[--border-color] text-12px transition-colors cursor-pointer max-w-[min(500px,100%)] min-w-0 group"
        title="快速搜索与跳转文件"
        @click="$emit('open-search')"
      >
        <SvgIcon name="folder" class="w-3.5 h-3.5 text-[--text-muted] flex-shrink-0" />
        <span v-if="folderName" class="text-[--text-muted] font-medium truncate max-w-110px">{{ folderName }}</span>
        <span v-if="folderName" class="text-[--text-muted] opacity-50 font-mono flex-shrink-0">/</span>
        <SvgIcon name="file-markdown" class="w-3.5 h-3.5 text-[--primary-color] flex-shrink-0" />
        <span class="text-[--text-primary] font-semibold truncate">{{ docTitle || 'MarkCraft' }}</span>
        <!-- R9: reading progress % next to the title -->
        <span
          class="text-[--text-muted] font-mono text-11px flex-shrink-0"
          :title="`已阅读 ${Math.round(readProgress || 0)}%`"
        >{{ Math.round(readProgress || 0) }}%</span>
        <span
          v-if="isEditMode"
          class="edit-status-pill ml-4px px-6px py-1px rounded-full text-10px font-mono flex items-center gap-4px flex-shrink-0 whitespace-nowrap font-medium"
          :class="isDirty ? 'edit-status-pill--dirty' : 'edit-status-pill--saved'"
        >
          <span class="w-1.5 h-1.5 rounded-full flex-shrink-0" :class="isDirty ? 'bg-amber-500 animate-pulse' : 'bg-emerald-500'"></span>
          {{ isDirty ? '编辑中*' : '已保存' }}
        </span>
      </button>
    </div>

    <!-- Right Section: Edit Actions Island + Tools Island -->
    <div class="flex items-center gap-4px flex-shrink-0">
      <!-- Edit Actions: save / finish / discard -->
      <div
        v-if="isEditMode"
        class="flex items-center gap-2px p-2px rounded-lg bg-[--bg-subtle] border border-[--border-subtle]"
      >
        <!-- Save -->
        <button
          type="button"
          data-tour="save-button"
          class="edit-action-btn"
          :class="isDirty ? 'edit-action-btn--primary' : 'edit-action-btn--ghost'"
          :title="isDirty ? '保存至原文件' : '无未保存修改'"
          @click="$emit('save')"
        >
          <SvgIcon name="save" class="w-3.5 h-3.5" />
          <span>保存</span>
          <kbd class="edit-kbd" :class="isDirty ? 'edit-kbd-on-primary' : ''">⌘S</kbd>
        </button>

        <!-- Finish editing -->
        <button
          type="button"
          class="edit-action-btn edit-action-btn--ghost"
          title="完成编辑并返回阅读视图"
          @click="$emit('finish-edit')"
        >
          <SvgIcon name="check" class="w-3.5 h-3.5" />
          <span>完成</span>
          <kbd class="edit-kbd">⌘E</kbd>
        </button>

        <!-- Discard changes -->
        <button
          type="button"
          class="edit-action-btn edit-action-btn--icon edit-action-btn--danger"
          title="放弃未保存的修改并重新载入"
          aria-label="放弃未保存的修改并重新载入"
          @click="$emit('discard-edit')"
        >
          <SvgIcon name="rotate-ccw" class="w-3.5 h-3.5" />
        </button>
      </div>

      <!-- Tools Island -->
      <div class="flex items-center gap-2px p-2px rounded-lg bg-[--bg-subtle] border border-[--border-subtle] flex-shrink-0">
        <!-- Search Palette Button -->
        <IconButton
          data-tour="search-entry"
          title="搜索"
          shortcut="⌘K"
          @click="$emit('open-search')"
        >
          <SvgIcon name="search" class="w-4 h-4" />
        </IconButton>

        <!-- Toggle Edit / Preview Mode -->
        <IconButton
          data-tour="edit-toggle"
          :title="isEditMode ? '完成编辑并返回阅读视图' : '在线编辑文档'"
          shortcut="⌘E"
          :active="isEditMode"
          @click="$emit('toggle-edit')"
        >
          <SvgIcon name="eye" v-if="isEditMode" class="w-4 h-4" />
          <SvgIcon name="edit" v-else class="w-4 h-4" />
        </IconButton>

        <!-- Toggle Fullscreen -->
        <IconButton
          :title="isFullscreen ? '退出全屏' : '全屏沉浸阅读'"
          @click="toggleFullscreen"
        >
          <SvgIcon name="minimize" v-if="isFullscreen" class="w-4 h-4" />
          <SvgIcon name="maximize" v-else class="w-4 h-4" />
        </IconButton>

        <!-- Print Document -->
        <IconButton
          title="打印 / 导出 PDF"
          shortcut="⌘P"
          @click="printDocument"
        >
          <SvgIcon name="printer" class="w-4 h-4" />
        </IconButton>

        <!-- Theme Switcher -->
        <IconButton
          :title="themeTitle"
          shortcut="⌥⇧T"
          align="end"
          @click="$emit('toggle-theme')"
        >
          <SvgIcon name="sun" v-if="theme === 'light'" class="w-4 h-4 text-amber-500" />
          <SvgIcon name="sun" v-else-if="theme === 'sepia'" class="w-4 h-4 text-amber-600" />
          <SvgIcon name="moon" v-else-if="theme === 'dark'" class="w-4 h-4 text-indigo-400" />
          <SvgIcon name="sun" v-else-if="theme === 'verdant'" class="w-4 h-4 text-emerald-600" />
          <SvgIcon name="moon" v-else-if="theme === 'nordic'" class="w-4 h-4 text-sky-400" />
          <SvgIcon name="moon" v-else-if="theme === 'dracula'" class="w-4 h-4 text-purple-400" />
          <SvgIcon name="device-auto" v-else class="w-4 h-4" />
        </IconButton>

        <!-- Preferences Settings -->
        <IconButton
          title="偏好设置"
          shortcut="⌘,"
          align="end"
          @click="$emit('open-settings')"
        >
          <SvgIcon name="settings" class="w-4 h-4" />
        </IconButton>

        <div class="w-1px h-14px bg-[--border-color] mx-2px"></div>

        <!-- Toggle Right Outline Sidebar Button -->
        <IconButton
          title="切换大纲"
          shortcut="⌘U"
          align="end"
          :active="rightOpen"
          @click="$emit('toggle-right-side')"
        >
          <SvgIcon name="sliders-horizontal" class="w-4 h-4" />
        </IconButton>
      </div>
    </div>

    <!-- 2px Ambient Reading Progress Rail -->
    <div class="absolute bottom-0 left-0 right-0 h-2px pointer-events-none overflow-hidden bg-[--border-subtle]">
      <div
        class="h-full transition-[width] duration-150 ease-out bg-gradient-to-r from-[--primary-color] via-indigo-500 to-purple-500"
        :style="{ width: `${readProgress || 0}%` }"
      ></div>
    </div>
  </header>
</template>

<script setup lang="ts">
import SvgIcon from '@/components/SvgIcon.vue'
import { ref, computed, onMounted, onUnmounted } from 'vue'
import IconButton from '@/components/IconButton.vue'

const props = defineProps<{
  theme: 'auto' | 'light' | 'sepia' | 'verdant' | 'dark' | 'nordic' | 'dracula'
  leftOpen: boolean
  rightOpen: boolean
  isLocal: boolean
  isEditMode?: boolean
  isDirty?: boolean
  docTitle?: string
  folderName?: string
  readProgress?: number
}>()

defineEmits<{
  (e: 'toggle-left-side'): void
  (e: 'toggle-right-side'): void
  (e: 'toggle-theme'): void
  (e: 'open-settings'): void
  (e: 'open-search'): void
  (e: 'toggle-edit'): void
  (e: 'save'): void
  (e: 'finish-edit'): void
  (e: 'discard-edit'): void
}>()

const isFullscreen = ref(false)

const themeTitle = computed(() => {
  if (props.theme === 'light') return '当前：明亮模式，点击切换羊皮纸'
  if (props.theme === 'sepia') return '当前：羊皮纸模式，点击切换豆沙护眼'
  if (props.theme === 'verdant') return '当前：豆沙护眼，点击切换深空极夜'
  if (props.theme === 'dark') return '当前：深空极夜，点击切换北欧冷雾'
  if (props.theme === 'nordic') return '当前：北欧冷雾，点击切换妖紫魅夜'
  if (props.theme === 'dracula') return '当前：妖紫魅夜，点击切换跟随系统'
  return '当前：跟随系统，点击切换明亮'
})

function goBack() {
  window.history.back()
}

function goForward() {
  window.history.forward()
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen().catch((err) => {
      console.warn('Failed to enter fullscreen:', err)
    })
  } else {
    document.exitFullscreen().catch((err) => {
      console.warn('Failed to exit fullscreen:', err)
    })
  }
}

function printDocument() {
  window.print()
}

function handleFullscreenChange() {
  isFullscreen.value = !!document.fullscreenElement
}

onMounted(() => {
  document.addEventListener('fullscreenchange', handleFullscreenChange)
})

onUnmounted(() => {
  document.removeEventListener('fullscreenchange', handleFullscreenChange)
})
</script>

<style scoped>
.edit-status-pill--dirty {
  background: color-mix(in srgb, #f59e0b 16%, transparent);
  color: var(--status-warn-text, #b45309);
}

.edit-status-pill--saved {
  background: color-mix(in srgb, #10b981 16%, transparent);
  color: var(--status-ok-text, #047857);
}

.edit-action-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: 7px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  border: 0;
  outline: none;
  transition: background-color 0.12s ease, color 0.12s ease, opacity 0.12s ease;
  white-space: nowrap;
}

.edit-action-btn--primary {
  background: var(--btn-primary-bg, var(--primary-color));
  color: var(--btn-primary-text, #ffffff);
  font-weight: 600;
  box-shadow: var(--shadow-sm);
}

.edit-action-btn--primary:hover {
  background: var(--btn-primary-hover, var(--primary-hover));
}

.edit-action-btn--ghost {
  background: transparent;
  color: var(--text-secondary);
}

.edit-action-btn--ghost:hover {
  background: var(--bg-hover);
  color: var(--text-primary);
}

.edit-action-btn--icon {
  width: 26px;
  padding: 0;
}

.edit-action-btn--danger {
  background: transparent;
  color: var(--text-muted);
}

.edit-action-btn--danger:hover {
  background: color-mix(in srgb, #ef4444 14%, transparent);
  color: #dc2626;
}

.edit-kbd {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 9px;
  padding: 1px 4px;
  border-radius: 4px;
  background: color-mix(in srgb, currentColor 14%, transparent);
  color: inherit;
  opacity: 0.85;
}

.edit-kbd-on-primary {
  background: color-mix(in srgb, var(--btn-primary-text, #ffffff) 22%, transparent);
  color: var(--btn-primary-text, #ffffff);
  opacity: 1;
}

@media (max-width: 900px) {
  .edit-kbd {
    display: none;
  }
}
</style>
