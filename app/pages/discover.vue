<template>
  <div class="discover" :class="{ 'bulk-page': featuredState?.canFeature }">
    <div class="discover-head">
      <h1>{{ $t('discover.title') }}</h1>
      <p v-if="data?.refreshing" class="discover-note" role="status">{{ $t('discover.building') }}</p>
    </div>

    <!-- the featured track: one at a time, everyone's, shown whether personalization is on or off -->
    <FeaturedBanner v-if="featuredState?.current" :featured="featuredState.current" @play="playFeatured" />

    <!-- playlists Nafyn keeps for everyone or for you, outside the ranked shelves: Featured Tracks, Your Music Year -->
    <ReleaseGrid v-if="highlights.length > 0" :title="$t('discover.shelf.highlights')">
      <NuxtLink v-for="card in highlights" :key="card.key" :to="card.href" class="rgrid-card fy-card">
        <MixCover :covers="card.covers" :label="card.title" />
        <p class="title">{{ card.title }}</p>
        <p class="subtitle">{{ card.subtitle }}</p>
      </NuxtLink>
    </ReleaseGrid>

    <!-- what is in the library but was never played: from the listening history, not from the recommender -->
    <ReleaseGrid v-if="neverPlayed && neverPlayed.length > 0" :title="$t('discover.shelf.never_listened')">
      <NuxtLink v-for="track in neverPlayed" :key="track.id" :to="`/l/t/${track.id}`" class="rgrid-card fy-card" @contextmenu.prevent="openMenu($event, { kind: 'track', media: track }, { onChanged: () => refreshNeverPlayed() })">
        <CoverImage :src="coverSrc(track)" />
        <p class="title">{{ track.title }}</p>
        <p class="subtitle">{{ track.artistName }}</p>
      </NuxtLink>
    </ReleaseGrid>

    <template v-if="data && data.shelves.length > 0">
      <!-- DESIGN.md "Category grids": one titled, sideways-scrolling grid per shelf, in the order the page was ranked -->
      <ReleaseGrid v-for="shelf in data.shelves" :key="shelf.decisionId" :title="$t(`discover.shelf.${shelf.kind}`)">
        <NuxtLink
          v-for="card in shelf.cards"
          :key="card.actionId"
          :to="card.item.href"
          class="rgrid-card fy-card"
          @click="noteCardOpened(shelf.decisionId, card.slot, card.item.kind, card.item.refId)"
          @contextmenu="onMenu($event, card)"
        >
          <MixCover v-if="card.item.kind === 'mix'" :covers="card.item.covers ?? []" :label="cardTitle(card)" />
          <CoverImage v-else :src="cardCover(card.item)" />
          <p class="title">{{ cardTitle(card) }}</p>
          <p v-if="card.item.subtitle" class="subtitle">{{ card.item.subtitle }}</p>
          <p v-if="explanation(card.explanation)" class="why">{{ explanation(card.explanation) }}</p>
        </NuxtLink>
      </ReleaseGrid>
    </template>

    <!-- 403: the person turned personalization off - said where it can be turned back on -->
    <div v-else-if="statusOf(error) === 403" class="discover-off">
      <p>{{ $t('discover.off') }}</p>
      <button type="button" filled="hollow" @click="navigateTo('/settings?category=privacy')">{{ $t('discover.offLink') }}</button>
    </div>
    <p v-else-if="statusOf(error) === 404" class="discover-note">{{ $t('discover.unavailable') }}</p>
    <LoadError v-else-if="error" :error="error" />
    <p v-else-if="data" class="discover-note">{{ data.refreshing ? $t('discover.buildingFirst') : $t('discover.empty') }}</p>

    <!-- DESIGN.md "Toolbars": a web toolbar action sits at the bottom right corner of the view -->
    <div v-if="featuredState?.canFeature" class="bulkbar" :class="{ lifted: !!currentTrack }">
      <div class="bulk-inner">
        <button type="button" class="over" @click="featureOpen = true">{{ $t('featured.create.open') }}</button>
      </div>
    </div>
    <FeatureTrackModal v-if="featuredState?.canFeature" v-model="featureOpen" @created="onFeatured" />
  </div>
</template>

<script lang="ts" setup>
import type { MixLabel } from '~~/server/utils/recommender/mixes/types';
import type { MediaRow, AlbumRow } from '~~/server/core/library';
import { useAuthToken } from '~/composables/useAuthToken';
import { coverArtUrl, coverSrc, noCoverImage } from '~/composables/useCover';
import { menuAnchor } from '~/composables/useMediaMenu';
import { noteCardOpened } from '~/composables/useRecFeedback';
import { type RecExplanation, useRecLabels } from '~/composables/useRecLabels';
import type { FeaturedEntry, FeaturedTrack } from '~~/server/core/featured';
import type { ReplayMix } from '~/composables/useInsights';
import FeaturedBanner from '~/components/FeaturedBanner.vue';
import FeatureTrackModal from '~/components/FeatureTrackModal.vue';

interface CardItem {
  kind: "mix" | "suggestion" | "album" | "playlist" | "track",
  refId: string,
  title: string,
  subtitle: string | null,
  coverArt: string | null,
  coverMediaId: string | null,
  playlistImage: string | null,
  covers?: string[],
  label?: MixLabel,
  href: string
}
interface Card { slot: number, actionId: string, item: CardItem, explanation: RecExplanation }
interface Shelf { decisionId: string, kind: string, row: number, cards: Card[] }
interface HomeResponse { pageId: string, shelves: Shelf[], refreshing: boolean, refreshedAt: number | null }

useHead({ title: () => $t('discover.title') });

const token = useAuthToken().token.value;
const { mixTitle, explanation } = useRecLabels();

// every visit is a new ranking decision (with its own exploration), so the page is never served from cache
const { data, error } = await useAsyncData<HomeResponse | null>("discover", () => {
  if (!token) return Promise.resolve(null);
  return $fetch<HomeResponse>("/api/v1/recommendations/home", {
    headers: { Authorization: token },
    query: { device: "web", tz: -new Date().getTimezoneOffset() }
  });
}, { server: false, getCachedData: () => undefined });

// ------------------------------------------------------------------------------------------- featured

interface FeaturedState { current: FeaturedTrack | null, canFeature: boolean }
interface FeaturedPlaylistPage { id: string, items: FeaturedEntry[], total: number }
type ReplayIndex = ReplayMix & { archive: { year: number, id: string, trackCount: number }[] };

const { currentTrack, play } = useUnity();
const featureOpen = ref(false);
const authHeaders = () => ({ Authorization: token ?? "" });

// none of these depend on personalization: a 403/404 from /recommendations/home leaves them on the page
const { data: featuredState, refresh: refreshFeatured } = await useAsyncData<FeaturedState | null>("discover-featured", () => {
  if (!token) return Promise.resolve(null);
  return $fetch<FeaturedState>("/api/v1/featured", { headers: authHeaders() });
}, { server: false, getCachedData: () => undefined });

const { data: featuredPlaylist, refresh: refreshFeaturedPlaylist } = await useAsyncData<FeaturedPlaylistPage | null>("discover-featured-playlist", () => {
  if (!token) return Promise.resolve(null);
  return $fetch<FeaturedPlaylistPage>("/api/v1/featured/playlist", { headers: authHeaders(), query: { limit: 200 } }).catch(() => null);
}, { server: false, getCachedData: () => undefined });

// "Your Music Year" mixes: only shown once they hold something (an empty mix is no shortcut)
const { data: replay } = await useAsyncData<ReplayIndex | null>("discover-replay", () => {
  if (!token) return Promise.resolve(null);
  return $fetch<ReplayIndex>("/api/v1/insights/replay", { headers: authHeaders() }).catch(() => null);
}, { server: false, getCachedData: () => undefined });

// silent when it can't be had: a section that is not there, like the replay mixes
const { data: neverPlayed, refresh: refreshNeverPlayed } = await useAsyncData<MediaRow[] | null>("discover-never-played", () => {
  if (!token) return Promise.resolve(null);
  return $fetch<MediaRow[]>("/api/v1/library/never-played", { headers: authHeaders() }).catch(() => null);
}, { server: false, getCachedData: () => undefined });

const allTimeCovers = ref<string[]>([]);
watch(replay, async (mix) => {
  if (!mix?.archive.some((a) => a.year === 0 && a.trackCount > 0)) return;
  const allTime = await $fetch<ReplayMix>("/api/v1/insights/replay/all-time", { headers: authHeaders() }).catch(() => null);
  allTimeCovers.value = (allTime?.entries ?? []).filter((e) => e.cover).slice(0, 4).map((e) => e.cover!);
}, { immediate: true });

interface HighlightCard { key: string, href: string, title: string, subtitle: string, covers: string[] }

const highlights = computed<HighlightCard[]>(() => {
  const cards: HighlightCard[] = [];
  const featured = featuredPlaylist.value;
  if (featured && featured.total > 0) {
    cards.push({
      key: "featured",
      href: "/featured",
      title: $t('featured.playlist.title'),
      subtitle: $t('featured.playlist.count', { count: featured.total }),
      covers: featured.items.slice(0, 4).map((e) => coverSrc(e.media, 250))
    });
  }
  const mix = replay.value;
  if (mix && mix.entries.length > 0) {
    cards.push({
      key: `replay-${mix.year}`,
      href: "/insights/replay/current",
      title: $t('insights.replay.yearTitle', { year: mix.year }),
      subtitle: $t('insights.replay.kicker'),
      covers: mix.entries.filter((e) => e.cover).slice(0, 4).map((e) => e.cover!)
    });
  }
  const allTime = mix?.archive.find((a) => a.year === 0);
  if (allTime && allTime.trackCount > 0) {
    cards.push({
      key: "replay-all-time",
      href: "/insights/replay/all-time",
      title: $t('insights.replay.allTime'),
      subtitle: $t('insights.replay.kicker'),
      covers: allTimeCovers.value
    });
  }
  return cards;
});

// played from the Featured Tracks playlist (not a preview): the whole playlist is the queue, starting on it
async function playFeatured() {
  const current = featuredState.value?.current;
  if (!current) return;
  let entries = featuredPlaylist.value?.items ?? [];
  if (!entries.some((e) => e.media.id === current.media.id)) {
    await refreshFeaturedPlaylist();
    entries = featuredPlaylist.value?.items ?? [];
  }
  const queue = entries.map((e) => e.media);
  play(current.media, queue.length > 0 ? queue : [current.media]);
}

async function onFeatured() {
  await Promise.all([refreshFeatured(), refreshFeaturedPlaylist()]);
}

function statusOf(e: unknown): number | undefined {
  return (e as { statusCode?: number } | null)?.statusCode;
}

function cardTitle(card: Card): string {
  return card.item.kind === "mix" ? mixTitle(card.item.label, card.item.title) : card.item.title;
}

function cardCover(item: CardItem): string {
  if (item.kind === "playlist") {
    return item.playlistImage ? `/api/v1/playlist/${item.refId}/image?token=${encodeURIComponent(token ?? "")}&v=${item.playlistImage}` : noCoverImage;
  }
  if (item.coverMediaId) return `/api/v1/library/${item.coverMediaId}/cover`;
  return coverArtUrl(item.coverArt);
}

// DESIGN.md "Context Menus": a library album or a playlist has the same menu here as anywhere else; mixes and
// catalogue suggestions have none (nothing to edit, pin or delete), so the browser's own menu stays
const { openMenu } = useMediaMenu();

async function onMenu(e: MouseEvent, card: Card) {
  if (!token || (card.item.kind !== "album" && card.item.kind !== "playlist" && card.item.kind !== "track")) return;
  e.preventDefault();
  const anchor = menuAnchor(e);
  const headers = { Authorization: token };
  try {
    if (card.item.kind === "album") {
      const detail = await $fetch<{ album: AlbumRow }>(`/api/v1/library/album/${card.item.refId}`, { headers });
      await openMenu(anchor, { kind: "album", album: detail.album });
    } else if (card.item.kind === "track") {
      const media = await $fetch<MediaRow>(`/api/v1/library/track/${card.item.refId}`, { headers });
      await openMenu(anchor, { kind: "track", media });
    } else {
      const detail = await $fetch<{ playlist: { id: string, title: string }, viewer: { isOwner: boolean, isMember: boolean } }>(`/api/v1/playlist/${card.item.refId}`, { headers, query: { limit: 1 } });
      await openMenu(anchor, { kind: "playlist", playlist: detail.playlist, isOwner: detail.viewer.isOwner, isMember: detail.viewer.isMember });
    }
  } catch (err) {
    useToast().sendError(card.item.title, err, $t('common.error'));
  }
}
</script>

<style>
/* this element IS `.view` (app.vue): its margin clears the Header and the sidebar column, so only the size is set */
.discover {
  max-width: 1200px;
  padding-top: 40px;
}

.discover-head {
  margin-bottom: 20px;
}

.discover-note,
.discover-off p {
  color: #ffffffae;
}

.fy-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  text-decoration: none;
  color: inherit;
  border-radius: 6px;
  transition: opacity 0.2s ease-out;
}

.fy-card:hover {
  opacity: 0.85;
}

.fy-card:focus-visible {
  outline: 2px solid #ffffff;
  outline-offset: 3px;
}

.fy-card > img,
.fy-card > .mixcover {
  width: 100%;
  aspect-ratio: 1 / 1;
  border-radius: 5px;
  object-fit: cover;
}

.fy-card p {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fy-card .title {
  margin-top: 6px;
  font-family: "Instrument-Serif", serif;
  font-size: 1.15em;
  color: #ffffff;
}

.fy-card .subtitle {
  font-size: 0.85em;
  color: #ffffff;
}

/* why it is here: secondary, but white like every other text (WCAG AAA on the page background) */
.fy-card .why {
  font-size: 0.8em;
  font-style: italic;
  color: #ffffff;
  opacity: 0.85;
}

@media (prefers-reduced-motion: reduce) {
  .fy-card {
    transition: none;
  }
}
</style>
