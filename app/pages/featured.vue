<template>
  <div class="playlistpage featured-page">
    <div class="header">
      <MixCover class="cover" :covers="covers" :label="$t('featured.playlist.title')" eager />

      <div class="meta">
        <h1>{{ $t('featured.playlist.title') }}</h1>
        <!-- said plainly rather than left to be discovered: there is nothing to edit here, for anyone -->
        <p class="description">{{ $t('featured.playlist.readOnly') }}</p>
        <p class="stats">{{ $t('playlist.embed.trackCount', { count: total }, total) }}<template v-if="duration > 0"> &middot; {{ totalDuration(duration) }}</template></p>
        <div class="actions">
          <button type="button" filled :disabled="entries.length === 0" @click="playAll">{{ $t('playlist.play') }}</button>
          <button type="button" filled :disabled="entries.length === 0" @click="shuffle">{{ $t('playlist.shuffle') }}</button>
        </div>
      </div>
    </div>

    <ol v-if="entries.length > 0" class="tracks">
      <li
        v-for="entry in entries"
        :key="entry.featuredId"
        :class="{ playing: currentTrack?.id === entry.media.id }"
        @contextmenu.prevent="onMenu($event, entry)"
      >
        <CoverImage :src="coverSrc(entry.media)" @click="playFrom(entry)" />
        <span class="col" @click="playFrom(entry)">
          <span class="title">{{ entry.media.title }}</span>
          <span class="artist">{{ entry.media.artistName }}</span>
        </span>
        <span class="addedBy" :title="`${$t('featured.suggestedBy')} ${nameOf(entry)}, ${formatDate(entry.featuredAt)}`">
          <UserAvatar v-if="entry.suggestedBy" :user="entry.suggestedBy" />
          <span class="name">{{ nameOf(entry) }}</span>
        </span>
        <span class="filesize" v-if="appearance.showFileSize">{{ entry.media.fileSize != null ? formatBytes(entry.media.fileSize) : '—' }}</span>
        <span class="duration" v-if="appearance.showDuration">{{ formatDuration(entry.media.duration) }}</span>
        <button type="button" class="ellipsis" :aria-label="$t('menu.more')" :title="$t('menu.more')" @click.stop="onMenu($event, entry)">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><circle cx="12" cy="5" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="12" cy="19" r="2" /></svg>
        </button>
      </li>
    </ol>
    <p v-else-if="!initialLoading && !list.error.value" class="empty">{{ $t('featured.playlist.empty') }}</p>
    <ListTail :list="list" />
  </div>
</template>

<script lang="ts" setup>
// The Featured Tracks playlist: every featured track, newest first, laid out like any other playlist (assets/css/
// playlist.css). Read-only for everyone - it is not a playlist row, so there is nothing to rename, reorder, add,
// remove or delete (core/featured.ts).
import type { FeaturedEntry } from '~~/server/core/featured';
import type { PageResult } from '~/composables/useInfiniteList';
import { useAppearanceSettings } from '~/composables/useAppearanceSettings';
import { coverSrc } from '~/composables/useCover';

const { t, locale } = useI18n();
useHead({ title: () => t('featured.playlist.title') });

const token = useAuthToken().token;
const appearance = useAppearanceSettings();
const totalDuration = useTotalDuration();
const { currentTrack, play } = useUnity();
const { openMenu } = useMediaMenu();

const duration = ref(0);
const list = useInfiniteList<FeaturedEntry>(async (page, limit) => {
  const res = await $fetch<PageResult<FeaturedEntry> & { duration: number }>("/api/v1/featured/playlist", {
    headers: { Authorization: token.value ?? "" },
    query: { page, limit }
  });
  duration.value = res.duration;
  return res;
});
const { items: entries, total, initialLoading, loadMore, loadAll } = list;

const covers = computed(() => entries.value.slice(0, 4).map((e) => coverSrc(e.media, 250)));

onMounted(loadMore);

function nameOf(entry: FeaturedEntry): string {
  return entry.suggestedBy ? (entry.suggestedBy.displayName || entry.suggestedBy.username) : t('featured.deletedUser');
}

function formatDate(ms: number): string {
  return new Date(ms).toLocaleDateString(locale.value, { day: "numeric", month: "short", year: "numeric" });
}

const queue = computed(() => entries.value.map((e) => e.media));

function playFrom(entry: FeaturedEntry) {
  play(entry.media, queue.value);
}

async function playAll() {
  await loadAll();
  const first = queue.value[0];
  if (first) play(first, queue.value);
}

async function shuffle() {
  await loadAll();
  const shuffled = [...queue.value].sort(() => Math.random() - 0.5);
  // the playlist itself is never reordered: the player arranges the queue (and skips what was heard already)
  if (shuffled[0]) play(shuffled[0], shuffled, undefined, { shuffled: true });
}

// DESIGN.md "Context Menus": the same track menu as anywhere else; a track the viewer does not own hides what
// only an owner can do (details, pin, delete)
function onMenu(e: MouseEvent, entry: FeaturedEntry) {
  void openMenu(e, { kind: "track", media: entry.media, owned: entry.inLibrary });
}
</script>
