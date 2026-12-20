<template>
  <!-- DESIGN.md "Modals / Sheets": a large sheet (a form), Close on the leading edge, the primary action (a checkmark,
       icon-only) on the trailing one, same button type as Close -->
  <Modal :model-value="modelValue" size="large" :title="$t('featured.create.title')" @update:model-value="emit('update:modelValue', $event)">
    <template #toolbar>
      <IconButton toolbar symbol="check" :label="$t('featured.create.submit')" :disabled="!canSubmit" @click="submit" />
    </template>

    <form class="feature-form" @submit.prevent="submit">
      <p class="feature-note">{{ $t('featured.create.note') }}</p>

      <!-- the preview is the banner as everyone will see it on Discover -->
      <div class="feature-preview" :class="{ empty: !selected }" aria-hidden="true">
        <div class="fp-backdrop" :class="{ blurred: !bannerPreview }" :style="previewBackdrop" />
        <div class="fp-scrim" />
        <div class="fp-text">
          <p class="fp-title">{{ title.trim() || $t('featured.create.titlePlaceholder') }}</p>
          <p class="fp-by">{{ $t('featured.suggestedBy') }} {{ myName }}</p>
        </div>
      </div>

      <div class="feature-banner-row">
        <button type="button" filled="hollow" :disabled="busy" @click="fileInput?.click()">{{ bannerFile ? $t('featured.create.changeBanner') : $t('featured.create.addBanner') }}</button>
        <button v-if="bannerFile" type="button" filled="hollow" :disabled="busy" @click="clearBanner">{{ $t('featured.create.removeBanner') }}</button>
        <input ref="fileInput" type="file" accept="image/png,image/jpeg,image/webp" hidden @change="onBannerPick">
      </div>
      <p class="feature-hint">{{ $t('featured.create.bannerHint') }}</p>

      <label class="feature-field">{{ $t('featured.create.titleLabel') }}
        <input v-model="title" type="text" required :maxlength="FEATURED_TITLE_MAX" :placeholder="$t('featured.create.titlePlaceholder')" :disabled="busy">
      </label>

      <div class="feature-field">
        <span id="feature-track-label">{{ $t('featured.create.trackLabel') }}</span>
        <input v-model="query" type="search" maxlength="100" autocomplete="off" spellcheck="false" :placeholder="$t('featured.create.search')" :aria-label="$t('featured.create.search')" :disabled="busy">
      </div>

      <p v-if="loadError" class="feature-hint">{{ loadError }}</p>
      <p v-else-if="loaded && tracks.length === 0" class="feature-hint">{{ $t('featured.create.noTracks') }}</p>
      <!-- the chosen row is highlighted AND outlined: never by colour alone (DESIGN.md "Library") -->
      <ul class="feature-tracks" role="listbox" aria-labelledby="feature-track-label">
        <li
          v-for="track in tracks"
          :key="track.id"
          role="option"
          tabindex="0"
          :aria-selected="selected?.id === track.id"
          :class="{ selected: selected?.id === track.id }"
          @click="selected = track"
          @keydown.enter.prevent="selected = track"
          @keydown.space.prevent="selected = track"
        >
          <CoverImage :src="coverSrc(track)" />
          <span class="col">
            <span class="title">{{ track.title }}</span>
            <span class="artist">{{ track.artistName }}</span>
          </span>
        </li>
      </ul>
    </form>
  </Modal>
</template>

<script lang="ts" setup>
// "Feature a track" (CREATE_NOTIFICATIONS): a track from the creator's own library, a title of their own and an
// optional banner. POST /api/v1/featured replaces the current featured track and notifies everyone.
import type { MediaRow } from '~~/server/core/library';
import type { FeaturedTrack } from '~~/server/core/featured';
import { FEATURED_TITLE_MAX } from '~~/server/utils/featuredRules';
import Modal from '~/components/Modal.vue';
import IconButton from '~/components/IconButton.vue';
import { coverSrc } from '~/composables/useCover';
import { useCurrentUser } from '~/composables/useCurrentUser';

const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ (e: "update:modelValue", value: boolean): void; (e: "created", featured: FeaturedTrack): void }>();

const { t } = useI18n();
const token = useAuthToken().token;
const { user, ensureLoaded } = useCurrentUser();
ensureLoaded();

const title = ref("");
const query = ref("");
const tracks = ref<MediaRow[]>([]);
const loaded = ref(false);
const loadError = ref<string | null>(null);
const selected = ref<MediaRow | null>(null);
const bannerFile = ref<File | null>(null);
const bannerPreview = ref<string | null>(null);
const busy = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

const myName = computed(() => user.value?.displayName || user.value?.username || "");
const canSubmit = computed(() => !busy.value && !!selected.value && title.value.trim().length > 0);

const previewBackdrop = computed(() => {
  const url = bannerPreview.value ?? (selected.value ? coverSrc(selected.value, 250) : null);
  return url ? { backgroundImage: `url(${url})` } : {};
});

let timer: ReturnType<typeof setTimeout> | null = null;
async function loadTracks() {
  try {
    const res = await $fetch<{ items: MediaRow[] }>("/api/v1/library/tracks", {
      headers: { Authorization: token.value ?? "" },
      query: { limit: 50, q: query.value.trim() || undefined }
    });
    tracks.value = res.items;
    loadError.value = null;
  } catch (e) {
    // the list is what should have appeared: the error is written where it would have been (DESIGN.md "Error messages")
    loadError.value = apiErrorMessage(e, t('featured.create.loadError'));
  } finally {
    loaded.value = true;
  }
}

watch(query, () => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(loadTracks, 300);
});

watch(() => props.modelValue, (open) => {
  if (!open) return;
  title.value = "";
  query.value = "";
  selected.value = null;
  clearBanner();
  loaded.value = false;
  loadTracks();
});

onBeforeUnmount(() => {
  if (timer) clearTimeout(timer);
  if (bannerPreview.value) URL.revokeObjectURL(bannerPreview.value);
});

function onBannerPick(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  if (bannerPreview.value) URL.revokeObjectURL(bannerPreview.value);
  bannerFile.value = file;
  bannerPreview.value = URL.createObjectURL(file);
}

function clearBanner() {
  if (bannerPreview.value) URL.revokeObjectURL(bannerPreview.value);
  bannerFile.value = null;
  bannerPreview.value = null;
  if (fileInput.value) fileInput.value.value = "";
}

async function submit() {
  if (!canSubmit.value || !selected.value) return;
  busy.value = true;
  try {
    const form = new FormData();
    form.append("mediaId", selected.value.id);
    form.append("title", title.value.trim());
    if (bannerFile.value) form.append("image", bannerFile.value);
    const featured = await $fetch<FeaturedTrack>("/api/v1/featured", {
      method: "POST",
      headers: { Authorization: token.value ?? "" },
      body: form
    });
    useToast().sendToast({ title: null, content: t('featured.create.done'), tint: "green", icon: null });
    emit("created", featured);
    emit("update:modelValue", false);
  } catch (e) {
    // nothing on screen changes when featuring fails: a red toast (DESIGN.md "Error messages")
    useToast().sendError(t('featured.create.title'), e, t('featured.create.error'));
  } finally {
    busy.value = false;
  }
}
</script>

<style>
.feature-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.feature-note,
.feature-hint {
  margin: 0;
  color: #ffffffae;
  font-size: 0.9em;
}

.feature-preview {
  position: relative;
  overflow: hidden;
  isolation: isolate;
  border-radius: 24px;
  aspect-ratio: 3 / 1;
  background: #1a1a18;
}

.fp-backdrop {
  position: absolute;
  inset: 0;
  z-index: -2;
  background: center / cover no-repeat;
}

.fp-backdrop.blurred {
  inset: -30px;
  filter: blur(28px) saturate(130%);
}

.fp-scrim {
  position: absolute;
  inset: 0;
  z-index: -1;
  background: linear-gradient(180deg, rgba(0, 0, 0, 0.62), rgba(0, 0, 0, 0.8));
}

.fp-text {
  padding: clamp(12px, 3vw, 24px);
  min-width: 0;
}

.fp-text p {
  margin: 0;
  font-family: "Instrument-Serif", serif;
  font-style: italic;
  color: #ffffff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fp-title {
  font-size: clamp(1.1em, 2.4vw, 1.6em);
}

.fp-by {
  font-size: clamp(0.95em, 2vw, 1.25em);
  opacity: 0.9;
}

.feature-banner-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.feature-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.feature-tracks {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.feature-tracks li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  cursor: pointer;
  min-width: 0;
}

.feature-tracks li:hover {
  background: rgba(255, 255, 255, 0.06);
}

.feature-tracks li.selected {
  background: rgba(255, 255, 255, 0.14);
  border-color: #ffffff;
}

.feature-tracks li:focus-visible {
  outline: 2px solid #ffffff;
  outline-offset: 2px;
}

.feature-tracks img {
  width: 44px;
  height: 44px;
  border-radius: 6px;
  object-fit: cover;
  flex-shrink: 0;
}

.feature-tracks .col {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.feature-tracks .title,
.feature-tracks .artist {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.feature-tracks .title {
  color: #ffffff;
}

.feature-tracks .artist {
  font-size: 0.85em;
  color: #ffffffae;
}
</style>
