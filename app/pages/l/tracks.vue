<template>
  <div class="libtracks bulk-page">
    <div class="title-row">
      <h1>{{ $t('library.tracks.title') }}</h1>
      <NuxtLink to="/l/import" class="add-track" :aria-label="$t('library.tracks.add')" :title="$t('library.tracks.add')">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14" /></svg>
      </NuxtLink>
      <LibraryToolbar v-model:query="search" v-model:sort="sort" :placeholder="$t('library.search.tracks')" />
    </div>
    <!-- on a phone the pins live on the Library home only -->
    <div class="pins-desktop-only"><PinnedGrid /></div>
    <div class="play-row" v-if="tracks.length > 0 && !selecting">
      <button type="button" filled :disabled="starting" @click="playAll">{{ $t('playlist.play') }}</button>
      <button type="button" filled :disabled="starting" @click="shuffleAll">{{ $t('playlist.shuffle') }}</button>
    </div>
    <ol class="tracks" v-if="tracks.length > 0">
      <li
        v-for="track in tracks"
        :key="track.id"
        :class="{ playing: currentTrack?.id === track.id, 'selectable-row': selecting, selected: isSelected(track.id) }"
        @click="onRowClick(track)"
        @contextmenu.prevent="onContextMenu($event, track)"
      >
        <CoverImage :src="coverSrc(track)" />
        <span class="col">
          <span class="title">{{ track.title }}</span>
          <span class="artist">{{ track.artistName }}</span>
        </span>
        <NuxtLink v-if="track.album" :to="`/l/a/${track.albumId}`" class="album" @click.stop>{{ track.album }}</NuxtLink>
        <span class="filesize" v-if="appearance.showFileSize">{{ track.fileSize != null ? formatBytes(track.fileSize) : '—' }}</span>
        <span class="duration" v-if="appearance.showDuration">{{ formatDuration(track.duration) }}</span>
        <button v-if="!selecting" type="button" class="ellipsis" @click.stop="onContextMenu($event, track)" :aria-label="$t('menu.more')" :title="$t('menu.more')">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><circle cx="12" cy="5" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="12" cy="19" r="2" /></svg>
        </button>
      </li>
    </ol>
    <p class="empty" v-else-if="!initialLoading">{{ search ? $t('library.search.noResults') : $t('library.tracks.empty') }}</p>
    <ListTail :list="list" />

    <BulkBar :selecting="selecting" :count="count" :total="list.total.value" :busy="selectingAll" @start="start" @stop="stop" @select-all="onSelectAll" @actions="onBulkActions" />
  </div>
</template>

<script lang="ts" setup>
import type { MediaRow } from '~~/server/core/library';
import type { MenuChange } from '~/composables/useMediaMenu';
import { useAppearanceSettings } from '~/composables/useAppearanceSettings';
import { useAuthToken } from '~/composables/useAuthToken';
import LibraryToolbar from '~/components/LibraryToolbar.vue';
import type { LibrarySort } from '~~/server/utils/libraryList';

const { token } = useAuthToken();
const appearance = useAppearanceSettings();

// the search text and the order; changing either starts the list over from the server
const search = ref("");
const sort = ref<LibrarySort>("added");

const list = useInfiniteList<MediaRow>((page, limit) => {
  return token.value
    ? $fetch("/api/v1/library/tracks", { headers: { Authorization: token.value }, query: { page, limit, q: search.value || undefined, sort: sort.value } })
    : Promise.resolve({ items: [], page, limit, total: 0, hasMore: false });
});
const { items: tracks, initialLoading, loadMore, reset, drop } = list;
await loadMore();

const { currentTrack, play } = useUnity();
const { openMenu, openBulkMenu } = useMediaMenu();
const { selecting, selectedIds, count, selectingAll, toggleAll, isSelected, toggle, start, stop, retain } = useBulkSelect();

watch([search, sort], async () => {
  await reset();
  retain(tracks.value.map((track) => track.id));
});

function onRowClick(track: MediaRow) {
  if (selecting.value) return toggle(track.id);
  play(track, tracks.value, { type: "track", refId: track.id });
}

// "Play" and "Shuffle" take the whole list (as searched and sorted), not only what has been scrolled to. A queue is
// carried whole by every Unity update, so it stops at this many songs.
const LONGEST_QUEUE = 1000;
const starting = ref(false);

async function startWith(upTo: number, queueOf: (all: MediaRow[]) => MediaRow[], shuffled: boolean) {
  starting.value = true;
  try {
    await list.loadAll(upTo);
    const queue = queueOf([...tracks.value]).slice(0, LONGEST_QUEUE);
    if (queue[0]) await play(queue[0], queue, undefined, { shuffled });
  } finally {
    starting.value = false;
  }
}

function playAll() {
  return startWith(LONGEST_QUEUE, (all) => all, false);
}

function shuffleAll() {
  return startWith(Infinity, (all) => all.sort(() => Math.random() - 0.5), true);
}

function onSelectAll() {
  void toggleAll(list, () => tracks.value.map((track) => track.id));
}

// patch the list in place rather than refetching it, which would throw away every page after the first
function onChanged(change: MenuChange) {
  if (change.type === "edited" && change.media) {
    for (const row of change.media) {
      const index = tracks.value.findIndex((track) => track.id === row.id);
      if (index >= 0) tracks.value[index] = row;
    }
  } else if (change.type === "deleted" || change.type === "removed") {
    const gone = new Set(change.ids);
    drop((track) => gone.has(track.id));
    retain(tracks.value.map((track) => track.id));
  }
}

function onContextMenu(e: MouseEvent, track: MediaRow) {
  void openMenu(e, { kind: "track", media: track }, { onChanged });
}

function onBulkActions(e: MouseEvent) {
  const chosen = new Set(selectedIds.value);
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  void openBulkMenu({ x: rect.left, y: rect.top }, tracks.value.filter((track) => chosen.has(track.id)).map((media) => ({ kind: "track" as const, media })), { onChanged });
}
</script>

<style>
.libtracks {
  max-width: 1200px;
}

/* a div, not a <header>: Header.vue's unscoped bare `header {}` rule would turn it into a second fixed bar */
.libtracks .title-row {
  margin-bottom: 20px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
}

.libtracks .add-track {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border: 1px solid #ffffffae;
  border-radius: 50%;
  color: #ffffffae;
  text-decoration: none;
  transition: background 0.2s ease-out, color 0.2s ease-out;
}

.libtracks .add-track:hover {
  background: #ffffffae;
  color: #000;
}

.libtracks .play-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin: 10px 0;
}

.libtracks .empty {
  color: var(--tint-fg, #ffffffae);
}

.libtracks .tracks {
  list-style: none;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.libtracks .tracks li {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 15px;
  padding: 10px 0;
  cursor: pointer;
}

.libtracks .tracks li.playing .title {
  color: #ffffff;
  font-weight: 700;
}

.libtracks .tracks li:not(:last-child) {
  border-bottom: 1px solid #666666;
}

.libtracks .tracks img {
  width: 45px;
  height: 45px;
  aspect-ratio: 1 / 1;
  border-radius: 5px;
  background: #00000040;
}

.libtracks .tracks .col {
  display: flex;
  flex-direction: column;
  flex: 1;
  overflow: hidden;
}

.libtracks .tracks .title, .libtracks .tracks .album {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.libtracks .tracks .artist {
  font-size: 0.85em;
  color: var(--tint-fg, #ffffffae);
}

.libtracks .tracks .album {
  max-width: 200px;
  font-size: 0.85em;
  color: var(--tint-fg, #ffffffae);
}

.libtracks .tracks .filesize {
  color: var(--tint-fg, #ffffffae);
  font-variant-numeric: tabular-nums;
  font-family: var(--font-discy);
  font-size: 0.7em;
}

.libtracks .tracks .duration {
  color: var(--tint-fg, #ffffffae);
  font-variant-numeric: tabular-nums;
  font-family: var(--font-discy);
  font-size: 0.7em;
}

.libtracks .tracks .ellipsis {
  display: flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: none;
  color: var(--tint-fg, #ffffffae);
  cursor: pointer;
  padding: 4px;
}

@media screen and (max-width: 800px) {
  .libtracks .pins-desktop-only {
    display: none;
  }

  .libtracks .tracks .album,
  .libtracks .tracks .filesize {
    display: none;
  }

  .libtracks .tracks li {
    margin: 0 -1.2em;
    padding: 10px 1.2em;
  }
}
</style>
