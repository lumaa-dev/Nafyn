<template>
  <div class="track" v-if="track">
    <div class="head">
      <AnimatedCover class="cover" :src="track.coverArt" :path="`/api/v1/track/${track.id}/animated-cover`" />
      <div class="meta">
        <span class="header">
          <h1>{{ track.title }}</h1>
        </span>
        <p class="artist">
          <NuxtLink v-if="typeof track.artist !== 'string' && track.artist.musicbrainzId" class="artist-link" :to="`/ar/${track.artist.musicbrainzId}`">{{ track.artist.name }}</NuxtLink>
          <template v-else>{{ typeof track.artist == "string" ? track.artist : track.artist.name }}</template>
        </p>
        <NuxtLink class="album-link" v-if="track.album?.id" :to="`/a/${track.album.id}`">
          {{ track.album.title }}
        </NuxtLink>
        <div class="upcoming" v-if="!track.released">
          <span class="label">{{ $t('upcoming.label') }}</span>
          <ReleaseCountdown v-if="track.releaseDate && track.releaseDatePrecision === 'day'" class="value" :date="track.releaseDate" @released="refreshNuxtData(`track-${tid}`)" />
          <span v-else-if="track.releaseDate" class="value">{{ $t('upcoming.expected', { date: formatPartialDate(track.releaseDate, track.releaseDatePrecision) }) }}</span>
        </div>
        <span class="actions">
          <button filled :disabled="track.requested || !!track.inLibrary || !canRequestTracks" @click="requestTrack" v-if="track.released">{{ track.inLibrary ? $t('track.inLibrary') : track.requested ? $t('track.alreadyRequested') : $t('track.request') }}</button>
          <button v-else-if="!track.released" :filled="track.subscribed ? 'hollow' : ''" :disabled="subscriptionPending" @click="toggleSubscription">
            {{ track.subscribed ? $t('upcoming.following') : $t('upcoming.notifyMe') }}
          </button>
          <!-- a track not in the library can be heard for 30 s (the iTunes preview) -->
          <button v-if="track.released && !track.inLibrary" filled="hollow" :disabled="failedIds.has(tid)" :aria-pressed="playingId === tid" @click="togglePreview(tid)">
            {{ loadingId === tid ? $t('preview.loading') : playingId === tid ? $t('preview.stop') : $t('preview.play') }}
          </button>
        </span>
        <!-- DESIGN.md "Error messages": where the preview should have started -->
        <p v-if="failedIds.has(tid)" class="preview-none">{{ $t('preview.none') }}</p>
      </div>
    </div>

    <p class="details">
      <span v-if="track.duration > 0">{{ formatDuration(track.duration) }}</span>
      <span v-if="track.releaseDate"> &middot; {{ formatDate(track.releaseDate) }}</span>
      <span v-if="track.label"> &middot; ℗ {{ track.label }}</span>
      <span> &middot; <a :href="`https://musicbrainz.org/recording/${track.id}`">{{ $t('track.viewInMusicbrainz') }}</a></span>
    </p>
  </div>
  <LoadError v-else :error="error" />
</template>

<script lang="ts" setup>
import type { MediaInfo } from '~~/server/entity/media/MediaInfo';
import { useAuthToken } from '~/composables/useAuthToken';
import { useCurrentUser } from '~/composables/useCurrentUser';
import { Permission } from '~~/server/entity/Permission';
import ReleaseCountdown from '~/components/ReleaseCountdown.vue';
import { usePreview } from '~/composables/usePreview';

const { playingId, loadingId, failedIds, togglePreview } = usePreview();

type TrackDetail = MediaInfo & {
  albumMbid: string | null,
  releaseDatePrecision: "day" | "month" | "year" | null,
  released: boolean,
  subscribed: boolean,
  requested: boolean
};

const { locale } = useI18n();
const tid = useRoute().params.tid as string;
const { token } = useAuthToken();

// deep: see the matching note in a/[aid].vue
const { data: track, error } = await useAsyncData<TrackDetail>(`track-${tid}`, () => {
  return token.value
    ? $fetch(`/api/v1/track/${tid}`, { headers: { Authorization: token.value } })
    : Promise.reject(new Error("Not authenticated"));
}, { deep: true });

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
  if (!track.value) return;
  track.value.subscribed = await toggle(track.value.id, "track", track.value.subscribed, track.value.title);
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}

const { request } = useMediaRequest();

// the Request button only shows what the account may do; the server re-checks REQUEST_TRACKS
const { can, ensureLoaded } = useCurrentUser();
const canRequestTracks = computed(() => can(Permission.REQUEST_TRACKS));
onMounted(() => { void ensureLoaded(); });

// disabled before the request goes out, re-enabled only if it failed (see a/[aid].vue)
async function requestTrack() {
  const current = track.value;
  if (!current || current.requested || current.inLibrary) return;

  current.requested = true;
  if (!await request(current.id, "track", current.title)) current.requested = false;
}

// the screen takes the cover's colour
useCoverTint(() => track.value);

// link previews (Open Graph + Discord component embed)
await useCatalogPreview(() => {
  const current = track.value;
  if (!current) return null;
  return {
    kind: "track",
    id: current.id,
    releaseId: null,
    title: current.title,
    artist: typeof current.artist === "string" ? { id: null, name: current.artist } : { id: current.artist.musicbrainzId, name: current.artist.name },
    album: current.album?.title ? { id: current.album.id, title: current.album.title } : null,
    type: null,
    releaseDate: catalogPreviewDate(current.releaseDate, current.releaseDatePrecision),
    duration: current.duration,
    label: current.label,
    text: null,
    listeners: null,
    image: current.coverArt,
    items: [],
    itemTotal: 0
  };
});
</script>

<style scoped>
.track {
  max-width: 900px;
}

.track .head {
  display: flex;
  flex-direction: row;
  gap: 30px;
  margin-bottom: 40px;
}

.track .head .header {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 20px;
}

.track .cover {
  width: 250px;
  height: 250px;
  aspect-ratio: 1 / 1;
  border-radius: 15px;
  background: #00000040;
}

.track .meta {
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.track .meta .actions {
  display: flex;
  flex-wrap: wrap;
  /* side by side buttons are the same height (DESIGN.md "Buttons") */
  align-items: stretch;
  gap: 10px;
  margin: 1.2em 0;
}

.track .meta .preview-none {
  margin: 0;
  font-size: 0.85em;
  color: color-mix(in srgb, currentColor 80%, transparent);
}

.track .upcoming {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 15px;
}

.track .upcoming .label {
  font-size: 0.75em;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: currentColor;
}

.track .upcoming .value {
  font-family: var(--font-discy);
  font-size: 1.1em;
}

.track .type {
  text-transform: uppercase;
  font-size: 1.0em;
  color: currentColor;
  border: currentColor 1px solid;
  border-radius: 250px;
  padding: 0.2em 1.0em;
}

.track .artist {
  font-family: "Instrument-Italic";
}

.track .album-link {
  font-size: 0.85em;
  color: currentColor;
  text-decoration: none;
  margin-top: 4px;
}

.track .album-link:hover {
  text-decoration: underline;
}

.track .details {
  font-size: 0.85em;
  color: currentColor;
  margin: 1em 0;
}

@media screen and (max-width: 800px) {

  .track .type {
    font-size: 0.75em;
  }

  .track .head {
    flex-direction: column;
  }

  .track .head .header {
    flex-direction: column-reverse;
    align-items: start;
    gap: 0;
  }

  .track .head .cover {
    margin: 0 auto;
  }
}
</style>