<template>
  <div class="album" v-if="album">
    <div class="head">
      <!-- another release has a cover of its own, the animated one is the standard edition's -->
      <AnimatedCover class="cover" :src="album.coverArt" :path="album.isDefaultRelease ? `/api/v1/album/${album.id}/animated-cover` : null" />
      <div class="meta">
        <span class="header">
          <h1>{{ album.title }}</h1>
          <p class="type" v-if="album.type">{{ album.type }}</p>
        </span>
        <p class="artist">
          <NuxtLink v-if="typeof album.artist !== 'string' && album.artist.musicbrainzId" class="artist-link" :to="`/ar/${album.artist.musicbrainzId}`">{{ album.artist.name }}</NuxtLink>
          <template v-else>{{ typeof album.artist == "string" ? album.artist : album.artist.name }}</template>
        </p>
        <p class="stats">{{ $t('playlist.embed.trackCount', { count: album.tracks.length }, album.tracks.length) }}<template v-if="albumDuration > 0"> &middot; {{ totalDuration(albumDuration) }}</template></p>
        <p class="description" v-if="album.description">{{ album.description }}</p>
        <div class="upcoming" v-if="!album.released">
          <span class="label">{{ $t('upcoming.label') }}</span>
          <ReleaseCountdown v-if="album.releaseDate && album.releaseDatePrecision === 'day'" class="value" :date="album.releaseDate" @released="refreshNuxtData(`album-${aid}`)" />
          <span v-else-if="album.releaseDate" class="value">{{ $t('upcoming.expected', { date: formatPartialDate(album.releaseDate, album.releaseDatePrecision) }) }}</span>
        </div>
        <span class="albumactions">
          <button filled v-if="album.released && album.isDefaultRelease" :disabled="album.requested || album.inLibrary || !canRequestAlbums" @click="requestAlbum">{{ album.inLibrary ? $t('album.inLibrary') : album.requested ? $t('album.alreadyRequested') : $t('album.request') }}</button>
          <button v-else-if="!album.released" :filled="album.subscribed ? 'hollow' : ''" :disabled="subscriptionPending" @click="toggleSubscription">
            {{ album.subscribed ? $t('upcoming.following') : $t('upcoming.notifyMe') }}
          </button>
          <!-- <button filled="hollow" v-if="albumMediaIds.length > 0" @click="openPicker(albumMediaIds)">{{ $t('playlist.addToPlaylist') }}</button> -->
        </span>
      </div>
    </div>

    <ol class="tracks">
      <h2>{{ $t('album.trackList') }}</h2>
      <template v-for="group in discGroups" :key="group.number">
      <li v-if="discGroups.length > 1" class="disc" role="presentation">
        <h3>{{ group.label }}</h3>
      </li>
      <li v-for="track in group.tracks" :key="`${track.discNumber}-${track.trackNumber}-${track.id}`" :class="{ unreleased: !track.released, playing: currentTrack?.id === track.mediaId, playable: track.mediaId }" @click="track.mediaId ? playTrack(track) : undefined" @contextmenu.prevent="track.mediaId ? onTrackMenu($event, track) : undefined">
        <span v-if="track.trackNumber" class="number">{{ track.trackNumber }}</span>
        <span class="title">{{ track.title }}</span>
        <ReleaseCountdown v-if="!track.released && track.releaseDate && album.released" compact :date="track.releaseDate" />
        <!-- not in the library: its 30 s iTunes preview -->
        <button v-if="track.released && !track.inLibrary" type="button" filled="hollow" class="icon-only" :disabled="failedIds.has(track.id)" :aria-pressed="playingId === track.id" :title="previewLabel(track.id)" :aria-label="previewLabel(track.id)" @click.stop="togglePreview(track.id)"><img :src="playingId === track.id ? pauseIcon : playIcon" alt="" draggable="false"></button>
        <!-- DESIGN.md "Error messages": in the row, where the preview should have started -->
        <span v-if="failedIds.has(track.id)" class="preview-none">{{ $t('preview.none') }}</span>
        <button v-if="track.released && !track.inLibrary" filled="hollow" class="icon-only" :title="$t('album.request')" :aria-label="$t('album.request')" :disabled="track.requested || !canRequestTracks" @click.stop="requestTrack(track)"><img src="../../assets/icons/download.svg" alt="" draggable="false"></button>
        <button type="button" class="ellipsis" v-if="track.mediaId" :aria-label="$t('menu.more')" :title="$t('menu.more')" @click.stop="onTrackMenu($event, track)">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><circle cx="12" cy="5" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="12" cy="19" r="2" /></svg>
        </button>
        <span class="duration" v-if="track.duration > 0">{{ formatDuration(track.duration) }}</span>
      </li>
      </template>
    </ol>

    <p class="details">
      <span v-if="album.releaseDate">{{ formatDate(album.releaseDate) }}</span>
      <span v-if="album.label"> &middot; ℗ {{ album.label }}</span>
      <span> &middot; <a :href="`https://musicbrainz.org/release/${album.releaseId}`">{{ $t('album.viewInMusicbrainz') }}</a></span>
    </p>

    <!-- change what release of the album is being viewed: the same grid as the artist's categories -->
    <ReleaseGrid v-if="album.releases.length > 1" class="releases" :title="$t('album.releases')">
      <NuxtLink
        v-for="rel in album.releases"
        :key="rel.id"
        :to="{ path: `/a/${aid}`, query: { release: rel.id } }"
        :aria-current="rel.selected ? 'true' : undefined"
        replace
      >
        <MediaBox :media="rel" :subtitle="releaseDescription(rel)" />
      </NuxtLink>
    </ReleaseGrid>
  </div>
  <LoadError v-else :error="error" />
</template>

<script lang="ts" setup>
import type { AlbumDetail, AlbumRelease } from '~~/server/entity/media/AlbumDetail';
import type { TrackInfo } from '~~/server/entity/media/TrackInfo';
import type { MediaRow } from '~~/server/core/library';
import { menuAnchor } from '~/composables/useMediaMenu';
import { useAuthToken } from '~/composables/useAuthToken';
import { useCurrentUser } from '~/composables/useCurrentUser';
import { Permission } from '~~/server/entity/Permission';
import ReleaseCountdown from '~/components/ReleaseCountdown.vue';
import MediaBox from '~/components/MediaBox.vue';
import ReleaseGrid from '~/components/ReleaseGrid.vue';
import { usePreview } from '~/composables/usePreview';
import playIcon from '~/assets/icons/play.svg';
import pauseIcon from '~/assets/icons/pause.svg';

const { playingId, loadingId, failedIds, togglePreview } = usePreview();
// the preview button says what it does now, and when iTunes has none for the track (its error, in place)
function previewLabel(tid: string): string {
  if (failedIds.value.has(tid)) return $t('preview.none');
  if (loadingId.value === tid) return $t('preview.loading');
  return playingId.value === tid ? $t('preview.stop') : $t('preview.play');
}

const { locale } = useI18n();
const route = useRoute();
const aid = route.params.aid as string;
const { token } = useAuthToken();

// deep: the page flips flags on the loaded album (subscribed, requested) and expects the buttons to follow;
// Nuxt 4's useAsyncData data is a shallow ref by default, which would swallow those writes
// `?release=` is the release being viewed (picked from the grid at the bottom); the key stays the same so every
// `refreshNuxtData("album-...")` still finds it, and a change of release refetches through `watch`
const releaseId = computed(() => typeof route.query.release === "string" ? route.query.release : undefined);
const { data: album, error } = await useAsyncData<AlbumDetail>(`album-${aid}`, () => {
  return token.value
    ? $fetch(`/api/v1/album/${aid}`, { headers: { Authorization: token.value }, query: { release: releaseId.value } })
    : Promise.reject(new Error("Not authenticated"));
}, { deep: true, watch: [releaseId] });

// what sets a release apart: MusicBrainz' disambiguation when there is one, else the year and country
function releaseDescription(release: AlbumRelease): string {
  if (release.disambiguation) return release.disambiguation;
  return [release.date?.slice(0, 4), release.country].filter(Boolean).join(" · ");
}

// tracks per disc, in order; the template only draws a disc header when there is more than one. An unnamed
// disc reads "Disc N".
const discGroups = computed(() => {
  const current = album.value;
  if (!current) return [];
  return current.discs.map((disc) => ({
    number: disc.number,
    label: disc.title ?? $t('album.disc', { number: disc.number }),
    tracks: current.tracks.filter((track) => track.discNumber === disc.number)
  }));
});

const totalDuration = useTotalDuration();
const albumDuration = computed(() => album.value?.tracks.reduce((sum, track) => sum + track.duration, 0) ?? 0);

const albumMediaIds = computed(() => album.value?.tracks.map((t) => t.mediaId).filter((id): id is string => id !== null) ?? []);

const { currentTrack, play } = useUnity();
const { openMenu } = useMediaMenu();

// tracks aren't fetched as full MediaRow rows on the album page (only display fields), so build one client-side
// from data already on hand - just enough to stream/queue/show the track, matching what the actual media row holds
function toMediaRow(track: TrackInfo): MediaRow | null {
  if (!track.mediaId || !album.value) return null;
  const artist = album.value.artist;

  return {
    id: track.mediaId,
    musicbrainzId: track.id,
    title: track.title,
    artistName: typeof artist === "string" ? artist : artist.name,
    artistMbid: typeof artist === "string" ? "" : artist.musicbrainzId,
    album: album.value.title,
    albumId: aid,
    albumType: album.value.type,
    coverArt: album.value.coverArt,
    releaseDate: track.releaseDate ? Math.floor(new Date(track.releaseDate).getTime() / 1000) : null,
    duration: track.duration,
    label: album.value.label,
    fingerprint: null,
    amId: null,
    trackNumber: track.trackNumber,
    discNumber: track.discNumber,
    discTitle: album.value.discs.find((disc) => disc.number === track.discNumber)?.title ?? null,
    addedAt: 0
  };
}

function playTrack(track: TrackInfo) {
  const media = toMediaRow(track);
  if (!media) return;

  const queue = album.value!.tracks
    .map((t) => toMediaRow(t))
    .filter((t): t is MediaRow => t !== null);

  play(media, queue, { type: "album", refId: aid });
}

// The same menu as the library pages (useMediaMenu). The row this page builds client-side is only enough to
// queue and stream a track, so the real one is read first: the editor and the pin need the whole thing.
async function onTrackMenu(e: MouseEvent, track: TrackInfo) {
  if (!track.mediaId) return;

  // the event is gone by the time the request returns, so the anchor is taken now
  const anchor = menuAnchor(e);
  const media = token.value
    ? await $fetch<MediaRow>(`/api/v1/library/track/${track.mediaId}`, { headers: { Authorization: token.value } }).catch(() => null)
    : null;
  const row = media ?? toMediaRow(track);
  if (!row) return;

  await openMenu(anchor, { kind: "track", media: row }, {
    onChanged: (change) => { if (change.type === "deleted") void refreshNuxtData(`album-${aid}`); }
  });
}

function formatDate(date: string | Date): string {
  return new Date(date).toLocaleDateString(locale.value, { year: "numeric", month: "long", day: "numeric" });
}

// "2027" / "November 2027" for a date MusicBrainz only partly knows
function formatPartialDate(date: string | Date, precision: "day" | "month" | "year" | null): string {
  const d = new Date(date);
  if (precision === "year") return String(d.getUTCFullYear());
  if (precision === "month") return d.toLocaleDateString(locale.value, { year: "numeric", month: "long", timeZone: "UTC" });
  return formatDate(date);
}

const { toggle, pending: subscriptionPending } = useReleaseSubscription();

async function toggleSubscription() {
  if (!album.value) return;
  album.value.subscribed = await toggle(album.value.id, "album", album.value.subscribed, album.value.title);
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}

const { request } = useMediaRequest();

// the Request buttons only show what the account may do; the server re-checks REQUEST_ALBUMS / REQUEST_TRACKS
const { can, ensureLoaded } = useCurrentUser();
const canRequestAlbums = computed(() => can(Permission.REQUEST_ALBUMS));
const canRequestTracks = computed(() => can(Permission.REQUEST_TRACKS));
onMounted(() => { void ensureLoaded(); });

// The button is disabled *before* the request goes out, and only comes back if it failed: a double click
// used to queue the same album over and over. (It also comes back on the next visit once a manager denied
// it - the server reports `requested` as false for denied and failed requests.)
async function requestAlbum() {
  const current = album.value;
  if (!current || current.requested || current.inLibrary) return;

  current.requested = true;
  if (!await request(current.id, "album", current.title)) current.requested = false;
}

async function requestTrack(track: TrackInfo) {
  if (track.requested || track.inLibrary) return;

  track.requested = true;
  if (!await request(track.id, "track", track.title)) track.requested = false;
}

// the screen takes the cover's colour
useCoverTint(() => album.value);

// link previews (Open Graph + Discord component embed)
await useCatalogPreview(() => {
  const current = album.value;
  if (!current) return null;
  return {
    kind: "album",
    id: current.id,
    releaseId: current.isDefaultRelease ? null : current.releaseId,
    title: current.title,
    artist: typeof current.artist === "string" ? { id: null, name: current.artist } : { id: current.artist.musicbrainzId, name: current.artist.name },
    album: null,
    type: current.type,
    releaseDate: catalogPreviewDate(current.releaseDate, current.releaseDatePrecision),
    duration: 0,
    label: current.label,
    text: current.description,
    listeners: null,
    image: current.coverArt,
    items: current.tracks.map((track) => ({ id: track.id, title: track.title, duration: track.duration, releaseDate: null })),
    itemTotal: current.tracks.length
  };
});
</script>

<style scoped>
.album {
  max-width: 900px;
}

.album .head {
  display: flex;
  flex-direction: row;
  gap: 30px;
  margin-bottom: 40px;
}

.album .head .header {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 20px;
}

.album .cover {
  width: 250px;
  height: 250px;
  aspect-ratio: 1 / 1;
  border-radius: 15px;
  background: #00000040;
}

.album .meta {
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.album .meta .albumactions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.album .upcoming {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 15px;
}

.album .upcoming .label {
  font-size: 0.75em;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: currentColor;
}

.album .upcoming .value {
  font-family: var(--font-discy);
  font-size: 1.1em;
}

.album .tracks li .ellipsis {
  background: none;
  border: none;
  color: inherit;
  cursor: pointer;
  font-size: 1.2em;
  width: auto;
  height: fit-content;
}

.album .meta button {
  margin: 1.2em 0;
}

.album .type {
  text-transform: uppercase;
  font-size: 1.0em;
  color: currentColor;
  border: currentColor 1px solid;
  border-radius: 250px;
  padding: 0.2em 1.0em;
}

.album .artist {
  font-family: "Instrument-Italic";
}

.album .stats {
  font-size: 0.85em;
}

.album .details {
  font-size: 0.85em;
  color: currentColor;
  margin: 1em 0;
}

.album .description {
  margin-top: 15px;
  font-size: 0.85em;
  color: currentColor;
}

.album .tracks {
  list-style: none;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.album .tracks li {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 15px;
  padding: 10px 0;
}

.album .tracks li:not(:last-child) {
  border-bottom: 1px solid color-mix(in srgb, currentColor 75%, transparent);
}

.album .tracks li.disc,
.album .tracks li.disc:not(:last-child) {
  padding: 24px 0 8px;
  border-bottom: 1px solid currentColor;
}

.album .tracks li.disc h3 {
  margin: 0;
  font-size: 1em;
}

.album .tracks li.playable {
  cursor: pointer;
}

.album .tracks li.playing .title {
  color: currentColor;
  font-weight: 700;
}

.album .tracks li button.icon-only {
  font-size: 0.8em;
}

.album .tracks .number {
  width: 1.5em;
  text-align: center;
  font-family: var(--font-discy);
  font-size: 0.85em;
}

.album .tracks li.unreleased .number {
  color: currentColor;
}

.album .tracks .title {
  flex: 1;
}

.album .tracks .status {
  font-size: 0.75em;
  color: currentColor;
  text-transform: uppercase;
}

.album .tracks .duration {
  color: currentColor;
  font-variant-numeric: tabular-nums;
  font-family: var(--font-discy);
  font-size: 0.7em;
}

.album .tracks .preview-none {
  font-size: 0.7em;
  color: color-mix(in srgb, currentColor 80%, transparent);
}

.album .tracks li.unreleased .title {
  color: currentColor;
}

@media screen and (max-width: 800px) {

  .album .type {
    font-size: 0.75em;
  }

  .album .head {
    flex-direction: column;
  }

  .album .head .header {
    flex-direction: column-reverse;
    align-items: start;
    gap: 0;
  }

  .album .head .cover {
    margin: 0 auto;
  }

  .album .tracks li {
    margin: 0 -1.2em;
    padding: 10px 0.7em;
  }
}
</style>
