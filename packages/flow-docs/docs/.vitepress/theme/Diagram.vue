<script setup lang="ts">
import { onMounted, ref, watch } from "vue"
import { useData, withBase } from "vitepress"
import { sizes } from "../generated.json"

// `player` shows the animated diagram in a frame, which its script needs. The frame's height
// follows Scrawl's rule: width * H/W, plus 40 px for the control bar.
const props = defineProps<{ name: string; alt: string; player?: boolean }>()
const src = withBase(`/diagrams/${props.name}.svg`)
const [w, h] = (sizes as Record<string, number[]>)[props.name]

const { isDark } = useData()
const frame = ref<HTMLIFrameElement>()
const setDark = () =>
  frame.value?.contentDocument?.documentElement?.classList.toggle("dark", isDark.value)
onMounted(setDark)
watch(isDark, setDark)
</script>

<template>
  <figure class="diagram">
    <iframe
      v-if="player"
      ref="frame"
      :src="src"
      :title="alt"
      :style="{ height: `calc(100cqw * ${h / w} + 40px)` }"
      allow="fullscreen"
      loading="lazy"
      @load="setDark"
    />
    <a v-else :href="src" target="_blank" title="Open full size"
      ><img :src="src" :alt="alt" :width="w" :height="h"
    /></a>
    <figcaption><slot /></figcaption>
  </figure>
</template>
