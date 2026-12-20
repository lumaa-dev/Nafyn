<template>
  <div class="featured-page">
    <div class="fp-head">
      <MixCover class="fp-cover" :covers="covers" :label="$t('featured.playlist.title')" eager />
      <div class="fp-meta">
        <h1>{{ $t('featured.playlist.title') }}</h1>
        <p class="fp-count">{{ $t('featured.playlist.count', { count: total }) }}</p>
        <!-- said plainly rather than left to be discovered: there is nothing to edit here, for anyone -->
        <p class="fp-locked">{{ $t('featured.playlist.readOnly') }}</p>
        <div class="fp-actions">
          <button type="button" filled :disabled="entries.length === 0" @click="playAll">{{ $t('playlist.play') }}</button>
          <button type="button" filled="hollow" :disabled="entries.length === 0" @click="shuffle">{{ $t('playlist.shuffle') }}</button>
        </div>
      </div>
    </div>

    <ol v-if="entries.length > 0" class="fp-tracks">
      <li
        v-for="entry in entries"
        :key="entry.featuredId"
        :class="{ playing: currentTrack?.id === entry.media.id }"
        @contextmenu="onMenu($event, entry)"
      >
        <span class="fp-pos">{{ entry.position + 1 }}</span>
        <CoverImage :src="coverSrc(entry.media)" />
        <span class="fp-col">
          <span class="fp-title">{{ entry.media.title }}</span>
          <span class="fp-artist">{{ entry.media.artistName }}</span>
          <span class="fp-by">{{ $t('featured.suggestedBy') }} {{ nameOf(entry) }} · {{ formatDate(entry.featuredAt) }}</span>
        </span>
        <button type="button" class="icon-only fp-play" filled="hollow" :aria-label="$t('featured.play', { title: entry.media.title })" :title="$t('featured.play', { title: entry.media.title })" @click="playFrom(entry)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor" /></svg>
        </button>
      </li>
    </ol>
    <LoadError v-if="error" :error="error" />
    <p v-else-if="!initialLoading && entries.length === 0" class="fp-empty">{{ $t('featured.playlist.empty') }}</p>
    <div ref="sentinel" aria-hidden="true" />
  </div>
</template>

<script lang="ts" setup>
// The Featured Tracks playlist: every featured track, newest first. Read-only for everyone - it is not a
// playlist row, so there is nothing to rename, reorder, add, remove or delete (core/featured.ts).
import type { FeaturedEntry } from '~~/server/core/featured';
import { coverSrc } from '~/composables/useCover';
import { menuAnchor } from '~/composables/useMediaMenu';

const { t, locale } = useI18n();
useHead({ title: () => t('featured.playlist.title') });

const token = useAuthToken().token;
const { currentTrack, play } = useUnity();
const { openMenu } = useMediaMenu();

const total = ref(0);
const { items: entries, loadMore, error, initialLoading, sentinel } = useInfiniteList<FeaturedEntry>(async (page, limit) => {
  const res = await $fetch<{ items: FeaturedEntry[], page: number, limit: number, total: number, hasMore: boolean }>("/api/v1/featured/playlist", {
    headers: { Authorization: token.value ?? "" },
    query: { page, limit }
  });
  total.value = res.total;
  return res;
}, 100);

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

function playAll() {
  const first = queue.value[0];
  if (first) play(first, queue.value);
}

function shuffle() {
  const first = queue.value[0];
  // the playlist itself is never reordered: the player arranges the queue (and skips what was heard already)
  if (first) play(first, queue.value, undefined, { shuffled: true });
}

// DESIGN.md "Context Menus": the same track menu as anywhere else; a track the viewer does not own hides what
// only an owner can do (details, pin, delete)
async function onMenu(e: MouseEvent, entry: FeaturedEntry) {
  e.preventDefault();
  await openMenu(menuAnchor(e), { kind: "track", media: entry.media, owned: entry.inLibrary });
}
</script>

<style>
/* this element IS `.view` (app.vue): its margin clears the Header and the sidebar column, so only the size is set */
.featured-page {
  max-width: 900px;
  padding-top: 40px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.fp-head {
  display: flex;
  gap: 30px;
  align-items: flex-end;
  flex-wrap: wrap;
}

.fp-cover {
  width: min(220px, 100%);
  aspect-ratio: 1 / 1;
  border-radius: 14px;
  flex-shrink: 0;
}

.fp-meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.fp-meta h1 {
  font-size: 2.2em;
  margin: 0;
}

.fp-count {
  margin: 0;
  color: #ffffff;
}

.fp-locked {
  margin: 0;
  font-size: 0.85em;
  color: #ffffffae;
}

.fp-actions {
  display: flex;
  gap: 10px;
  margin-top: 12px;
  flex-wrap: wrap;
}

.fp-tracks {
  display: flex;
  flex-direction: column;
  gap: 6px;
  list-style: none;
  padding: 0;
  margin: 0;
}

.fp-tracks li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 10px;
  border-radius: 10px;
  min-width: 0;
}

/* the track playing now: highlighted, and its position turns bold, not only a colour */
.fp-tracks li.playing {
  background: #ffffff1a;
}

.fp-tracks li.playing .fp-pos {
  font-weight: bold;
  color: #ffffff;
}

.fp-pos {
  font-family: var(--font-discy);
  font-size: 0.8em;
  color: #ffffffae;
  width: 26px;
  text-align: right;
  flex-shrink: 0;
}

.fp-tracks img {
  width: 48px;
  height: 48px;
  border-radius: 6px;
  object-fit: cover;
  flex-shrink: 0;
}

.fp-col {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}

.fp-col > span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fp-title {
  color: #ffffff;
}

.fp-artist,
.fp-by {
  font-size: 0.85em;
  color: #ffffffae;
}

.fp-by {
  font-style: italic;
}

.fp-empty {
  color: #ffffffae;
}
</style>
