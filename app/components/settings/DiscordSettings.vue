<template>
  <!-- Discord Rich Presence (server side, whatever device plays): connect once, choose what the status says -->
  <section class="subsection discord">
    <h2>{{ $t('settings.connections.discord.title') }}</h2>
    <LoadError :error="error" />
    <template v-if="connection">
      <template v-if="connection.username">
        <p class="subsonic-note">{{ $t('settings.connections.discord.connectedAs', { username: connection.username }) }}</p>
        <label for="discord-display">{{ $t('settings.connections.discord.display') }}</label>
        <select id="discord-display" :value="connection.display" :disabled="busy" @change="setDisplay">
          <option v-for="display in DISPLAYS" :key="display" :value="display">{{ $t(`settings.connections.discord.displays.${display}`) }}</option>
        </select>
      </template>
      <p v-else class="subsonic-note">{{ $t('settings.connections.discord.intro') }}</p>

      <p v-if="!connection.available" class="subsonic-note">{{ $t('settings.connections.discord.unavailable') }}</p>
      <p v-else-if="!connection.historyEnabled" class="subsonic-note">
        {{ $t(connection.username ? 'settings.connections.discord.historyOffConnected' : 'settings.connections.discord.historyOff') }}
      </p>
      <p v-else-if="!connection.unityEnabled" class="subsonic-note">{{ $t('settings.connections.discord.unityOff') }}</p>
      <p v-else class="subsonic-note">{{ $t('settings.connections.discord.note') }}</p>

      <span class="row">
        <button v-if="connection.username" type="button" filled="hollow" class="danger" :disabled="busy" @click="disconnect">{{ $t('settings.connections.discord.disconnect') }}</button>
        <button v-else type="button" filled="hollow" :disabled="busy || !connection.available || !connection.historyEnabled" @click="connect">{{ $t('settings.connections.discord.connect') }}</button>
      </span>
    </template>
  </section>
</template>

<script lang="ts" setup>
import { useAuthToken } from '~/composables/useAuthToken';
import LoadError from '~/components/LoadError.vue';

const DISPLAYS = ["track", "album", "artist", "nafyn"] as const;

interface DiscordConnection {
  available: boolean,
  historyEnabled: boolean,
  unityEnabled: boolean,
  username: string | null,
  display: typeof DISPLAYS[number]
}

const { t } = useI18n();
const { token } = useAuthToken();
const headers = () => ({ Authorization: token.value ?? "" });

const connection = ref<DiscordConnection | null>(null);
const error = ref<unknown>(null);
const busy = ref(false);

async function load() {
  try {
    connection.value = await $fetch<DiscordConnection>("/api/v1/user/discord", { headers: headers() });
    error.value = null;
  } catch (e) {
    error.value = e;
  }
}

async function connect() {
  busy.value = true;
  try {
    const { url } = await $fetch<{ url: string }>("/api/v1/user/discord/authorize", { method: "POST", headers: headers() });
    // Discord sends the browser back to /discord (pages/discord.vue), which finishes the connection
    window.location.href = url;
  } catch (e) {
    useToast().sendError(t('settings.connections.discord.title'), e);
  } finally {
    busy.value = false;
  }
}

async function setDisplay(e: Event) {
  const select = e.target as HTMLSelectElement;
  busy.value = true;
  try {
    connection.value = await $fetch<DiscordConnection>("/api/v1/user/discord", { method: "PATCH", headers: headers(), body: { display: select.value } });
  } catch (err) {
    select.value = connection.value?.display ?? "track";
    useToast().sendError(t('settings.connections.discord.title'), err);
  } finally {
    busy.value = false;
  }
}

async function disconnect() {
  busy.value = true;
  try {
    await $fetch("/api/v1/user/discord", { method: "DELETE", headers: headers() });
    await load();
  } catch (e) {
    useToast().sendError(t('settings.connections.discord.title'), e);
  } finally {
    busy.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.discord .row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
</style>
