<template>
  <section class="subsection">
    <h2>{{ $t('password.title') }}</h2>
    <form class="token-generator" @submit.prevent="change">
      <input v-model="current" type="password" autocomplete="current-password" :placeholder="$t('password.current')" :aria-label="$t('password.current')">
      <NewPasswordFields v-model="password" v-model:valid="valid" />
      <label class="switch-row">
        <input v-model="signOutOthers" type="checkbox">
        {{ $t('password.signOutOthers') }}
      </label>
      <button type="submit" filled="hollow" :disabled="busy || !current || !valid">{{ $t('password.submit') }}</button>
    </form>
  </section>
</template>

<script lang="ts" setup>
// Settings -> Privacy & Security: a new password, for someone who knows the one they have. A forgotten one is changed
// from the login page (ForgotPasswordModal.vue).
import NewPasswordFields from '~/components/NewPasswordFields.vue';
import { useAuthToken } from '~/composables/useAuthToken';
import { useToast } from '~/composables/useToast';

const emit = defineEmits<{ (e: "signedOutOthers"): void }>();

const { token } = useAuthToken();
const { sendToast, sendError } = useToast();

const current = ref("");
const password = ref("");
const valid = ref(false);
const signOutOthers = ref(false);
const busy = ref(false);

async function change() {
  busy.value = true;
  try {
    await $fetch("/api/v1/user/password", {
      method: "PUT",
      headers: { Authorization: token.value ?? "" },
      body: { currentPassword: current.value, password: password.value, signOutOthers: signOutOthers.value }
    });
    if (signOutOthers.value) emit("signedOutOthers");
    current.value = "";
    password.value = "";
    signOutOthers.value = false;
    sendToast({ title: null, content: $t('password.changed'), tint: "green", icon: null });
  } catch (e) {
    sendError($t('password.title'), e, $t('settings.profile.error'));
  } finally {
    busy.value = false;
  }
}
</script>
