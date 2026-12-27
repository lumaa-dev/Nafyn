<template>
  <Modal :model-value="modelValue" size="large" :title="$t('playlist.addTracks.title')" @update:model-value="emit('update:modelValue', $event)">
    <div class="add-tracks">
      <LibraryToolbar v-model:query="search" v-model:sort="sort" :placeholder="$t('library.search.tracks')" />

      <div ref="scroller" class="add-tracks-list">
        <p v-if="!initialLoading && !list.error.value && total === 0" class="picker-empty">{{ search ? $t('library.search.noResults') : $t('playlist.addTracks.empty') }}</p>
        <ul class="plist">
          <li
            v-for="track in tracks"
            :key="track.id"
            role="button"
            tabindex="0"
            :aria-disabled="adding.has(track.id) || undefined"
            :aria-label="$t('playlist.addTracks.add', { title: track.title })"
            @click="addTrack(track)"
            @keydown.enter.prevent="addTrack(track)"
            @keydown.space.prevent="addTrack(track)"
          >
            <CoverImage :src="coverSrc(track)" />
            <span class="col">
              <span class="title">{{ track.title }}</span>
              <span class="artist">{{ track.artistName }}</span>
            </span>
            <svg class="plus" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          </li>
        </ul>
        <ListTail :list="list" :row-height="62" inline />
      </div>
    </div>
  </Modal>
</template>

<script lang="ts" setup>
// The person's own library minus what the playlist already holds, paged like the library itself. The server leaves out
// the tracks already in the playlist (`notInPlaylist`), so `total` - and the skeletons that come from it - are right.
import type { MediaRow } from '~~/server/core/library';
import type { LibrarySort } from '~~/server/utils/libraryList';
import LibraryToolbar from '~/components/LibraryToolbar.vue';
import ListTail from '~/components/ListTail.vue';
import Modal from '~/components/Modal.vue';
import { useAuthToken } from '~/composables/useAuthToken';
import { useInfiniteList, type PageResult } from '~/composables/useInfiniteList';

const props = defineProps<{ modelValue: boolean; playlistId: string }>();
/** `added`: the sheet was closed after at least one track went in */
const emit = defineEmits<{ (e: "update:modelValue", value: boolean): void; (e: "added"): void }>();

const token = useAuthToken().token.value ?? "";
const search = ref("");
const sort = ref<LibrarySort>("added");
const adding = ref(new Set<string>());
let addedAny = false;

const scroller = ref<HTMLElement | null>(null);
const list = useInfiniteList<MediaRow>((page, limit) => $fetch<PageResult<MediaRow>>("/api/v1/library/tracks", {
  headers: { Authorization: token },
  query: { page, limit, q: search.value || undefined, sort: sort.value, notInPlaylist: props.playlistId }
}), 50, { root: scroller });
const { items: tracks, total, initialLoading } = list;

watch(() => props.modelValue, (isOpen) => {
  if (isOpen) {
    addedAny = false;
    search.value = "";
    void list.reset();
  } else if (addedAny) {
    addedAny = false;
    emit("added");
  }
});

watch([search, sort], () => {
  if (!props.modelValue) return;
  if (scroller.value) scroller.value.scrollTop = 0;
  void list.reset();
});

async function addTrack(track: MediaRow) {
  if (adding.value.has(track.id)) return;
  adding.value = new Set([...adding.value, track.id]);
  try {
    await $fetch(`/api/v1/playlist/${props.playlistId}/tracks`, {
      method: "POST",
      headers: { Authorization: token },
      body: { mediaIds: [track.id] }
    });
    addedAny = true;
    // gone from the server's list as well, so the next page still starts where this one ends
    list.drop((item) => item.id === track.id);
    useToast().sendToast({ content: $t('playlist.addTracks.added'), tint: "green", icon: null, title: track.title });
  } catch (e) {
    useToast().sendError(track.title, e, $t('playlist.addTracks.error'));
  } finally {
    const next = new Set(adding.value);
    next.delete(track.id);
    adding.value = next;
  }
}
</script>

<style>
.add-tracks {
  display: flex;
  flex-direction: column;
  gap: 14px;
  height: 100%;
  min-height: 0;
}

.add-tracks .lib-toolbar {
  flex: 0 0 auto;
  margin-left: 0;
}

.add-tracks .lib-search {
  flex: 1;
}

.add-tracks .lib-search input {
  width: 100%;
}

.add-tracks-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: none;
}

.add-tracks-list::-webkit-scrollbar {
  display: none;
}

.add-tracks .plist {
  overflow: visible;
  /* with the gap below: the 62px a skeleton row takes */
  gap: 0;
}

.add-tracks .plist li {
  height: 56px;
  margin-bottom: 6px;
  box-sizing: border-box;
}

.add-tracks .plist li[aria-disabled] {
  opacity: 0.5;
}

.add-tracks .plist .plus {
  flex-shrink: 0;
  color: #ffffff;
}

.plist .col {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  overflow: hidden;
}

.plist .title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plist .artist {
  font-size: 0.85em;
  color: var(--tint-fg, #ffffffae);
}
</style>
