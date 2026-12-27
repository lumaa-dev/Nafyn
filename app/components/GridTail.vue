<template>
  <!-- goes inside the grid, right after its loaded cards: the skeletons take the cells of the ones still to come -->
  <div v-for="n in shown" :key="n" :ref="n === 1 ? setFirst : undefined" class="card-skeleton" aria-hidden="true">
    <span class="art" /><span class="line" /><span class="line short" />
  </div>
</template>

<script lang="ts" setup>
// The skeleton of an infinite grid (useInfiniteList): one card per element that is not loaded yet, see <ListTail>.
import type { InfiniteList } from '~/composables/useInfiniteList';

const props = defineProps<{ list: InfiniteList }>();

// past this many the page would be slower than what it announces; the rest appears as the first ones load
const MAX_CARDS = 1000;
const shown = computed(() => Math.min(props.list.remaining.value, MAX_CARDS));

function setFirst(el: unknown) {
  // eslint-disable-next-line vue/no-mutating-props -- the list's own ref, meant to be filled by whoever draws its end
  props.list.sentinel.value = (el as HTMLElement | null) ?? null;
}
</script>

<style>
.card-skeleton {
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
  max-width: 200px;
  min-width: 0;
  /* a card is title + line under its cover; far ones are not even laid out */
  content-visibility: auto;
  contain-intrinsic-size: auto 260px;
}

.card-skeleton > span {
  display: block;
  background: #ffffff24;
}

.card-skeleton .art {
  width: 100%;
  aspect-ratio: 1 / 1;
  border-radius: 5px;
}

.card-skeleton .line {
  width: 75%;
  height: 0.8em;
  border-radius: 1em;
}

.card-skeleton .line.short {
  width: 45%;
  height: 0.65em;
}
</style>
