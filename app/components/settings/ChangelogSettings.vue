<template>
  <div class="changelog">
    <p class="subsonic-note">{{ $t('settings.changelog.intro') }}</p>
    <LoadError :error="error" />
    <section v-for="entry in entries" :key="entry.start" class="subsection changelog-entry">
      <h2><time :datetime="entry.start">{{ entry.label }}</time></h2>
      <!-- English only, written for people (DESIGN.md has no rule for it: built from the settings subsections) -->
      <ul lang="en">
        <li v-for="(change, index) in entry.changes" :key="index">
          <span class="platform">{{ $t(`settings.changelog.platforms.${change.platform}`) }}</span>
          <span class="change">{{ change.text }}</span>
        </li>
      </ul>
    </section>
    <p v-if="!pending && !error && entries.length === 0" class="subsonic-note">{{ $t('settings.changelog.empty') }}</p>
  </div>
</template>

<script lang="ts" setup>
import { useAuthToken } from '~/composables/useAuthToken';

interface ChangelogEntry {
  start: string,
  end: string,
  label: string,
  changes: { platform: "nafyn" | "ios" | "android", text: string }[]
}

const { token } = useAuthToken();
const { data, error, pending } = await useFetch<ChangelogEntry[]>("/api/v1/changelog", { headers: { Authorization: token.value } });
const entries = computed(() => data.value ?? []);
</script>

<style>
.changelog-entry ul {
  list-style: none;
  padding: 0;
  margin: 8px 0 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.changelog-entry li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 10px;
  font-family: var(--font-discy);
  font-size: 0.9em;
  color: #ffffff;
}

/* the platform is written out, never told by a colour */
.changelog-entry .platform {
  flex-shrink: 0;
  font-size: 0.78em;
  padding: 0.15em 0.7em;
  border: 1px solid #ffffff;
  border-radius: 250px;
  white-space: nowrap;
}

.changelog-entry .change {
  flex: 1;
  min-width: 12em;
  overflow-wrap: anywhere;
}
</style>
