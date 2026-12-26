<template>
  <span class="animated-cover">
    <CoverImage :src="src" :alt="alt" eager />
    <video
      v-if="video"
      ref="player"
      :key="video"
      :class="{ playing }"
      :src="video"
      muted
      loop
      playsinline
      disablepictureinpicture
      disableremoteplayback
      preload="auto"
      aria-hidden="true"
      tabindex="-1"
      @playing="playing = true"
      @error="video = null"
    />
  </span>
</template>

<script lang="ts" setup>
// The big cover of a page, with the album's animated cover (square, silent, looping) fading in over it when it has
// one. The still cover stays underneath, so an album without one, a failed load or a browser that refuses to play
// just shows the cover. `path` is the item's `/animated-cover` endpoint, null for a cover that must stay still.
import type { AnimatedCover } from '~~/server/entity/media/AnimatedCover';
import { useAuthToken } from '~/composables/useAuthToken';

const props = withDefaults(defineProps<{
  src?: string | null,
  path?: string | null,
  alt?: string
}>(), { src: null, path: null, alt: "" });

const { token } = useAuthToken();
const player = ref<HTMLVideoElement | null>(null);
const video = ref<string | null>(null);
const playing = ref(false);

let reducedMotion: MediaQueryList | null = null;
let generation = 0;

async function load() {
  const current = ++generation;
  video.value = null;
  playing.value = false;
  if (!props.path || !token.value || reducedMotion?.matches) return;

  // nobody asked for it: no animated cover (404) and a failed lookup are both silent
  const cover = await $fetch<AnimatedCover>(props.path, { headers: { Authorization: token.value } }).catch(() => null);
  if (current !== generation || !cover?.square) return;
  video.value = cover.square.mp4;
  await nextTick();
  follow();
}

// plays while the tab is in view, stands still while it is not
function follow() {
  const element = player.value;
  if (!element) return;
  if (document.hidden) {
    element.pause();
    return;
  }
  // the `muted` attribute alone is not set by Vue on a client-side render, and only a muted video may autoplay
  element.muted = true;
  element.play().catch(() => {});
}

onMounted(() => {
  reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  reducedMotion.addEventListener("change", load);
  document.addEventListener("visibilitychange", follow);
  watch(() => props.path, load, { immediate: true });
});

onBeforeUnmount(() => {
  generation++;
  reducedMotion?.removeEventListener("change", load);
  document.removeEventListener("visibilitychange", follow);
});
</script>

<style scoped>
.animated-cover {
  display: block;
  position: relative;
  overflow: hidden;
}

.animated-cover > img,
.animated-cover > video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.animated-cover > video {
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.3s ease-out;
}

.animated-cover > video.playing {
  opacity: 1;
}
</style>
