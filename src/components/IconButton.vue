<template>
  <div
    class="relative inline-flex group/btn"
    @mouseenter="isHovered = true"
    @mouseleave="isHovered = false"
    @focusin="isHovered = true"
    @focusout="isHovered = false"
  >
    <button
      type="button"
      class="icon-btn p-6px rounded-lg transition-colors cursor-pointer border-0 outline-none flex items-center justify-center select-none"
      :class="[
        active
          ? 'text-[--primary-color] bg-[--primary-light] font-semibold'
          : disabled
          ? 'text-[--text-muted] opacity-40 cursor-not-allowed'
          : 'text-[--text-secondary] hover:text-[--text-primary] hover:bg-[--bg-hover]'
      ]"
      :aria-label="title || undefined"
      :disabled="disabled"
      @click="handleClick"
    >
      <slot />
    </button>

    <!-- Floating dark pill tooltip（避免与原生 title 双重弹出；支持 start/end 防贴边截断） -->
    <transition name="tip-fade">
      <div
        v-if="isHovered && title && !disabled"
        role="tooltip"
        class="absolute z-50 pointer-events-none flex items-center gap-6px px-8px py-4px rounded-lg bg-[#18181b] text-white text-12px font-medium shadow-xl border border-white/10 whitespace-nowrap"
        :class="[
          placement === 'top' ? 'bottom-full mb-6px' : 'top-full mt-6px',
          align === 'start'
            ? 'left-0'
            : align === 'end'
            ? 'right-0'
            : 'left-1/2 -translate-x-1/2'
        ]"
      >
        <span>{{ title }}</span>
        <span v-if="shortcut" class="px-5px py-1px rounded bg-white/15 text-10px font-mono text-white/90">
          {{ shortcut }}
        </span>
      </div>
    </transition>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'

withDefaults(
  defineProps<{
    title?: string
    shortcut?: string
    active?: boolean
    disabled?: boolean
    placement?: 'bottom' | 'top'
    align?: 'center' | 'start' | 'end'
  }>(),
  {
    title: '',
    shortcut: '',
    active: false,
    disabled: false,
    placement: 'bottom',
    align: 'center'
  }
)

const emit = defineEmits<{
  (e: 'click', evt: MouseEvent): void
}>()

const isHovered = ref(false)

function handleClick(evt: MouseEvent) {
  isHovered.value = false
  emit('click', evt)
}
</script>

<style scoped>
.tip-fade-enter-active,
.tip-fade-leave-active {
  transition: opacity 0.12s ease;
}
.tip-fade-enter-from,
.tip-fade-leave-to {
  opacity: 0;
}
</style>
