<template>
  <svg viewBox="0 0 36 36" fill="none" class="w-4.5 h-4.5 rounded-lg flex-shrink-0 shadow-xs" aria-hidden="true">
    <defs>
      <linearGradient :id="gradId" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#3B82F6" />
        <stop offset="100%" stop-color="#1D4ED8" />
      </linearGradient>
      <linearGradient :id="accentId" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#93C5FD" />
        <stop offset="100%" stop-color="#60A5FA" />
      </linearGradient>
    </defs>
    <rect width="36" height="36" rx="8" :fill="`url(#${gradId})`" />
    <!-- Modern Crafted Markdown M Symbol with Quill / Craft facet -->
    <path d="M8 25V11L14 18.5L20 11V25" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />
    <path d="M23.5 19L27 15.5M27 15.5L28.5 20M27 15.5V25" :stroke="`url(#${accentId})`" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
    <circle cx="27" cy="11.5" r="1.5" fill="#BFDBFE" />
  </svg>
</template>

<script lang="ts">
let logoInstanceSeq = 0
</script>

<script setup lang="ts">
const uid = ++logoInstanceSeq
const gradId = `mc-grad-${uid}`
const accentId = `mc-accent-${uid}`
</script>
