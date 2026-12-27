<template>
  <section class="subsection">
    <h2>{{ $t('twoFactor.title') }}</h2>
    <p class="subsonic-intro">{{ $t('twoFactor.intro') }}</p>
    <LoadError :error="error" />

    <template v-if="status">
      <p class="subsonic-note">{{ status.enabledAt ? $t('twoFactor.on', { date: formatDate(status.enabledAt) }) : $t('twoFactor.off') }}</p>

      <!-- the secret is on screen: into the authenticator app, then a first code from it -->
      <form v-if="setup" class="token-generator" @submit.prevent="confirm">
        <img v-if="qr" class="totp-qr" :src="qr" :alt="$t('twoFactor.qr')">
        <p class="subsonic-note">{{ $t('twoFactor.scan') }}</p>
        <div class="copy-field">
          <input type="text" readonly :value="spacedSecret" :aria-label="$t('twoFactor.secret')" @click="($event.target as HTMLInputElement).select()">
          <button type="button" filled="hollow" @click="copySecret">{{ $t('settings.subsonic.copy') }}</button>
        </div>
        <a :href="setup.uri" class="everyone-link">{{ $t('twoFactor.openApp') }}</a>
        <TwoFactorCodeInput v-model="code" />
        <button type="submit" filled :disabled="busy || code.length !== 6">{{ $t('twoFactor.confirm') }}</button>
        <button type="button" filled="hollow" @click="reset">{{ $t('common.cancel') }}</button>
      </form>

      <!-- turning it on or off asks for the password again: a stolen session must not be enough -->
      <form v-else class="token-generator" @submit.prevent="status.enabled ? turnOff() : begin()">
        <input v-model="password" type="password" autocomplete="current-password" :placeholder="$t('password.account')" :aria-label="$t('password.account')">
        <button type="submit" filled="hollow" :class="{ danger: status.enabled }" :disabled="busy || !password">{{ status.enabled ? $t('twoFactor.turnOff') : $t('twoFactor.setUp') }}</button>
      </form>
    </template>
  </section>
</template>

<script lang="ts" setup>
// Settings -> Privacy & Security: the account's two-factor codes (server/core/totp.ts)
import LoadError from '~/components/LoadError.vue';
import TwoFactorCodeInput from '~/components/TwoFactorCodeInput.vue';
import { useAuthToken } from '~/composables/useAuthToken';
import { useToast } from '~/composables/useToast';

interface Status { enabled: boolean, enabledAt: number | null }

const { token } = useAuthToken();
const { sendToast, sendError } = useToast();
const { locale } = useI18n();
const headers = () => ({ Authorization: token.value ?? "" });

const { data: status, error } = await useAsyncData<Status>("two-factor", () => $fetch<Status>("/api/v1/user/totp", { headers: headers() }), { server: false, deep: true, getCachedData: () => undefined });

const password = ref("");
const code = ref("");
const busy = ref(false);
const setup = ref<{ secret: string, uri: string } | null>(null);
const qr = ref<string | null>(null);
// easier to read and to type by hand in groups of four
const spacedSecret = computed(() => setup.value?.secret.match(/.{1,4}/g)?.join(" ") ?? "");

function formatDate(at: number): string {
  return new Date(at).toLocaleDateString(locale.value, { dateStyle: "medium" });
}

function reset() {
  setup.value = null;
  qr.value = null;
  password.value = "";
  code.value = "";
}

async function attempt(work: () => Promise<void>) {
  busy.value = true;
  try {
    await work();
  } catch (e) {
    sendError($t('twoFactor.title'), e, $t('settings.profile.error'));
  } finally {
    busy.value = false;
  }
}

function begin() {
  return attempt(async () => {
    const started = await $fetch<{ secret: string, uri: string }>("/api/v1/user/totp", { method: "POST", headers: headers(), body: { password: password.value } });
    const { renderSVG } = await import("uqr");
    qr.value = `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(started.uri, { border: 2 }))}`;
    setup.value = started;
    password.value = "";
  });
}

function confirm() {
  return attempt(async () => {
    await $fetch("/api/v1/user/totp/confirm", { method: "POST", headers: headers(), body: { code: code.value } });
    status.value = { enabled: true, enabledAt: Date.now() };
    reset();
    sendToast({ title: null, content: $t('twoFactor.turnedOn'), tint: "green", icon: null });
  });
}

function turnOff() {
  return attempt(async () => {
    await $fetch("/api/v1/user/totp", { method: "DELETE", headers: headers(), body: { password: password.value } });
    status.value = { enabled: false, enabledAt: null };
    reset();
    sendToast({ title: null, content: $t('twoFactor.turnedOff'), tint: "green", icon: null });
  });
}

async function copySecret() {
  if (!setup.value) return;
  await navigator.clipboard.writeText(setup.value.secret);
  sendToast({ title: null, content: $t('settings.subsonic.copied'), tint: "green", icon: null });
}
</script>

<style>
.totp-qr {
  width: 200px;
  height: 200px;
  border-radius: 10px;
}
</style>
