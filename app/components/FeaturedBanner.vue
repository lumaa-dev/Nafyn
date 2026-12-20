<template>
  <section class="featured-banner" :aria-label="$t('featured.label')">
    <!-- the banner the creator uploaded, else the track's own cover, blurred (decorative: the cover is shown below) -->
    <div class="fb-backdrop" :class="{ blurred: !featured.banner }" :style="{ backgroundImage: `url(${backdrop})` }" aria-hidden="true" />
    <div class="fb-scrim" aria-hidden="true" />

    <div class="fb-content">
      <div class="fb-head">
        <h2 class="fb-title">{{ featured.title }}</h2>
        <!-- DESIGN: the subtitle is never written by anyone - always "Suggested by <name>" -->
        <p class="fb-by">
          <span>{{ $t('featured.suggestedBy') }}</span>
          <span v-if="featured.suggestedBy" class="fb-avatar" :style="avatarStyle" aria-hidden="true">{{ avatarStyle ? '' : initial }}</span>
          <span class="fb-name">{{ suggesterName }}</span>
        </p>
      </div>

      <div class="fb-track">
        <CoverImage class="fb-cover" :src="coverSrc(featured.media, 500)" :alt="''" eager />
        <div class="fb-meta">
          <p class="fb-song">{{ featured.media.title }}</p>
          <p class="fb-artist">{{ featured.media.artistName }}</p>
        </div>
        <div class="fb-actions">
          <button type="button" class="fb-play" :aria-label="$t('featured.play', { title: featured.media.title })" :title="$t('featured.play', { title: featured.media.title })" @click="emit('play')">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor" /></svg>
          </button>
          <button
            v-if="featured.requestable || featured.inLibrary"
            type="button"
            filled
            class="fb-request"
            :disabled="featured.inLibrary || requested || busy"
            @click="onRequest"
          >{{ requestLabel }}</button>
        </div>
      </div>
    </div>
  </section>
</template>

<script lang="ts" setup>
import type { FeaturedTrack } from '~~/server/core/featured';
import { coverSrc } from '~/composables/useCover';

const props = defineProps<{ featured: FeaturedTrack }>();
const emit = defineEmits<{ (e: "play"): void }>();

const { t } = useI18n();
const token = useAuthToken().token;
const { request } = useMediaRequest();

const requested = ref(props.featured.requested);
const busy = ref(false);
watch(() => props.featured, (next) => { requested.value = next.requested; });

const backdrop = computed(() => props.featured.banner
  ? `/api/v1/featured/${props.featured.id}/banner?token=${encodeURIComponent(token.value ?? "")}&v=${props.featured.banner}`
  : coverSrc(props.featured.media, 250));

const suggesterName = computed(() => {
  const who = props.featured.suggestedBy;
  return who ? (who.displayName || who.username) : t('featured.deletedUser');
});
const initial = computed(() => [...suggesterName.value][0]?.toUpperCase() ?? "");
const avatarStyle = computed(() => {
  const who = props.featured.suggestedBy;
  return who?.avatar ? { backgroundImage: `url(/api/v1/user/${who.id}/avatar?v=${encodeURIComponent(who.avatar)})` } : null;
});

const requestLabel = computed(() => {
  if (props.featured.inLibrary) return t('track.inLibrary');
  if (requested.value) return t('track.alreadyRequested');
  return t('track.request');
});

async function onRequest() {
  // disabled before the call goes out (useMediaRequest), enabled again only if it failed
  busy.value = true;
  const ok = await request(props.featured.media.musicbrainzId, "track", props.featured.media.title);
  requested.value = ok;
  busy.value = false;
}
</script>

<style>
.featured-banner {
  position: relative;
  overflow: hidden;
  border-radius: 32px;
  margin-bottom: 36px;
  background: #1a1a18;
  /* nothing in the banner is ever wider than the page (DESIGN.md "Responsiveness") */
  max-width: 100%;
  isolation: isolate;
}

.fb-backdrop {
  position: absolute;
  inset: 0;
  z-index: -2;
  background-size: cover;
  background-position: center;
}

.fb-backdrop.blurred {
  inset: -40px;
  filter: blur(36px) saturate(130%);
}

/* the text on top is white: the scrim keeps any banner dark enough behind it for AAA contrast */
.fb-scrim {
  position: absolute;
  inset: 0;
  z-index: -1;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.62) 0%, rgba(0, 0, 0, 0.55) 45%, rgba(0, 0, 0, 0.82) 100%);
}

.fb-content {
  display: flex;
  flex-direction: column;
  gap: clamp(18px, 3vw, 36px);
  padding: clamp(18px, 3vw, 34px) clamp(18px, 3vw, 40px);
}

.fb-head {
  min-width: 0;
  padding-inline-start: clamp(0px, 1.5vw, 22px);
}

.fb-title {
  margin: 0;
  font-family: "Instrument-Serif", serif;
  font-style: italic;
  font-weight: normal;
  font-size: clamp(1.4em, 2.6vw, 2em);
  line-height: 1.15;
  color: #ffffff;
  overflow-wrap: anywhere;
}

.fb-by {
  display: flex;
  align-items: center;
  gap: 0.4em;
  margin: 0.2em 0 0;
  font-family: "Instrument-Serif", serif;
  font-style: italic;
  font-size: clamp(1.1em, 2vw, 1.6em);
  color: #ffffff;
  opacity: 0.9;
  min-width: 0;
}

.fb-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fb-avatar {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.4em;
  height: 1.4em;
  border-radius: 50%;
  background: #3a3a36 center / cover no-repeat;
  font-family: var(--font-discy);
  font-style: normal;
  font-size: 0.8em;
  color: #ffffff;
}

.fb-track {
  display: flex;
  align-items: flex-end;
  gap: clamp(12px, 2vw, 24px);
  min-width: 0;
  flex-wrap: wrap;
}

.fb-cover {
  width: clamp(96px, 14vw, 170px);
  aspect-ratio: 1 / 1;
  border-radius: 18px;
  object-fit: cover;
  flex-shrink: 0;
}

.fb-meta {
  flex: 1 1 180px;
  min-width: 0;
  padding-bottom: 4px;
}

.fb-meta p {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #ffffff;
  font-family: "Instrument-Serif", serif;
}

.fb-song {
  font-size: clamp(1.5em, 3vw, 2.4em);
  font-style: italic;
  line-height: 1.1;
}

.fb-artist {
  font-size: clamp(1.1em, 1.8vw, 1.5em);
  font-style: italic;
}

.fb-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
}

/* DESIGN.md "Icon-only buttons": a circle, the symbol at least 70% of its width... the play triangle is drawn
   with its optical margin inside that box */
.fb-play {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: max(44px, calc(2.45em + 2px));
  height: max(44px, calc(2.45em + 2px));
  aspect-ratio: 1 / 1;
  padding: 0;
  border-radius: 50%;
  border: 1px solid #ffffff;
  background: rgba(0, 0, 0, 0.35);
  color: #ffffff;
}

.fb-play svg {
  width: 70%;
  height: 70%;
}

.fb-play:hover {
  background: #ffffff;
  color: #000000;
}

.fb-play:focus-visible,
.fb-request:focus-visible {
  outline: 2px solid #ffffff;
  outline-offset: 3px;
}

.fb-request {
  min-width: min(14em, 100%);
}

@media (max-width: 800px) {
  .featured-banner {
    border-radius: 24px;
  }

  .fb-actions {
    flex: 1 1 100%;
  }

  .fb-request {
    flex: 1 1 auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .fb-play {
    transition: none;
  }
}
</style>
