<template>
  <div class="list-tail">
    <LoadError :error="list.error.value" />
    <!-- one element however many rows are missing: thousands of placeholder rows would cost more than the real ones -->
    <div v-if="!grid" ref="skeleton" class="row-skeletons" :class="{ plain: !cover }" :style="{ height: `${list.remaining.value * rowHeight}px`, '--row': `${rowHeight}px` }" aria-hidden="true" />
    <Transition name="loading-chip">
      <p v-if="list.loadingMore.value && !list.initialLoading.value" class="loading-chip" :class="{ lifted: !!currentTrack, inline }" role="status">
        <span class="spinner" aria-hidden="true" />{{ $t('common.loadingMore') }}
      </p>
    </Transition>
  </div>
</template>

<script lang="ts" setup>
// What follows the loaded elements of an infinite list (useInfiniteList): the error that stopped it, a skeleton row
// for every element still to come, and - on screen wherever the person has scrolled to - a note that the next page is
// on its way. A grid of cards draws its own skeletons inside the grid (<GridTail>) and passes `grid` here.
//
// DESIGN.md "Skeleton loading": rounded rectangles in dark grey, no animation.
import type { InfiniteList } from '~/composables/useInfiniteList';

const props = withDefaults(defineProps<{
  list: InfiniteList;
  /** height of one loaded row, borders and gap included */
  rowHeight?: number;
  /** the rows start with a cover */
  cover?: boolean;
  grid?: boolean;
  /** the list sits in a sheet: the note follows the list instead of floating over the page */
  inline?: boolean;
}>(), { rowHeight: 66, cover: true, grid: false, inline: false });

const { currentTrack } = useUnity();

const skeleton = ref<HTMLElement | null>(null);
watch(skeleton, (el) => {
  // eslint-disable-next-line vue/no-mutating-props -- the list's own ref, meant to be filled by whoever draws its end
  if (!props.grid) props.list.sentinel.value = el;
}, { flush: "post" });
</script>

<style>
.row-skeletons {
  position: relative;
  min-height: 1px;
}

/* The shapes are cut out of one grey block by a mask that repeats every row (drawn around the row's middle, so any
   row height works): cover and two lines of text on the left, the duration on the right. */
.row-skeletons::before {
  content: "";
  position: absolute;
  inset: 0;
  background: #ffffff24;
  --left: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='300' height='100%25'%3E%3Csvg y='50%25' overflow='visible'%3E%3Crect y='-22' width='45' height='45' rx='5'/%3E%3Crect x='60' y='-17' width='190' height='14' rx='7'/%3E%3Crect x='60' y='6' width='120' height='11' rx='5.5'/%3E%3C/svg%3E%3C/svg%3E");
  --right: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='34' height='100%25'%3E%3Csvg y='50%25' overflow='visible'%3E%3Crect y='-5' width='34' height='11' rx='5.5'/%3E%3C/svg%3E%3C/svg%3E");
  -webkit-mask: var(--left) left top / 300px var(--row) repeat-y, var(--right) right top / 34px var(--row) repeat-y;
  mask: var(--left) left top / 300px var(--row) repeat-y, var(--right) right top / 34px var(--row) repeat-y;
}

.row-skeletons.plain::before {
  --left: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='300' height='100%25'%3E%3Csvg y='50%25' overflow='visible'%3E%3Crect y='-17' width='240' height='14' rx='7'/%3E%3Crect y='6' width='160' height='11' rx='5.5'/%3E%3C/svg%3E%3C/svg%3E");
}

.loading-chip {
  position: fixed;
  /* centred in what the sidebar leaves of the width, above the floating buttons of the page */
  left: calc(50% + var(--sidebar-width, 0px) / 2);
  bottom: calc(1.2em + 64px);
  transform: translateX(-50%);
  z-index: 90;
  display: flex;
  align-items: center;
  gap: 0.7em;
  max-width: calc(100vw - 2.4em);
  padding: 0.7em 1.2em;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 250px;
  background: rgba(28, 28, 26, 0.88);
  -webkit-backdrop-filter: blur(16px) saturate(140%);
  backdrop-filter: blur(16px) saturate(140%);
  color: #ffffff;
  font-family: var(--font-discy);
  font-size: 0.7em;
  white-space: nowrap;
  pointer-events: none;
}

/* the player bar (fixed, bottom) is ~80px tall: ride above it */
.loading-chip.lifted {
  bottom: calc(80px + 1.2em + 64px);
}

.loading-chip.inline {
  position: sticky;
  left: 0;
  bottom: 12px;
  transform: none;
  width: max-content;
  margin: 10px auto;
}

@media screen and (min-width: 801px) {
  body:has(.sidebar:not(.hide)) .loading-chip:not(.inline) {
    --sidebar-width: 220px;
  }
}

.loading-chip .spinner {
  width: 1.2em;
  height: 1.2em;
  flex-shrink: 0;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.35);
  border-top-color: #ffffff;
  animation: loading-chip-spin 0.8s linear infinite;
}

@keyframes loading-chip-spin {
  to { transform: rotate(1turn); }
}

@keyframes loading-chip-fade {
  50% { opacity: 0.4; }
}

.loading-chip-enter-active,
.loading-chip-leave-active {
  transition: opacity 0.2s ease-out;
}

/* a page that arrives at once shows nothing: the note only fades in after a moment */
.loading-chip-enter-active {
  transition-delay: 0.15s;
}

.loading-chip-enter-from,
.loading-chip-leave-to {
  opacity: 0;
}

@media (prefers-reduced-motion: reduce) {
  .loading-chip .spinner {
    animation: loading-chip-fade 1.6s ease-in-out infinite;
  }
}
</style>
