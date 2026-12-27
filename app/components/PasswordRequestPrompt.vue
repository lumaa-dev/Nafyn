<template>
  <Modal :model-value="open" :title="$t('password.request.title')" @update:model-value="later">
    <form v-if="request" class="password-form" @submit.prevent="answer">
      <p>{{ $t('password.request.body', { device: request.device }) }}</p>
      <NewPasswordFields v-model="password" v-model:valid="valid" />
      <label class="switch-row">
        <input v-model="signOutOthers" type="checkbox">
        {{ $t('password.signOutOthers') }}
      </label>
      <button type="submit" filled :disabled="busy || !valid">{{ $t('password.submit') }}</button>
      <button type="button" filled="hollow" :disabled="busy" @click="dismiss">{{ $t('password.request.dismiss') }}</button>
    </form>
  </Modal>
</template>

<script lang="ts" setup>
// Someone who can't log in to this account asked to change its password, and this is the device the account was used on
// last (server/utils/passwordRequests.ts): the new password is typed here. Asked for while the page is in front,
// silently - it is background traffic.
import Modal from '~/components/Modal.vue';
import NewPasswordFields from '~/components/NewPasswordFields.vue';
import { useAuthToken } from '~/composables/useAuthToken';
import { useToast } from '~/composables/useToast';

interface PasswordRequest { id: string, device: string, createdAt: number, expiresAt: number }

const POLL_MS = 15_000;

const { token } = useAuthToken();
const { sendToast, sendError } = useToast();

const request = ref<PasswordRequest | null>(null);
// closed with the cross: not shown again on this page, still open for the other side until it expires
const closedId = ref<string | null>(null);
const open = computed(() => !!request.value && request.value.id !== closedId.value);

const password = ref("");
const valid = ref(false);
const signOutOthers = ref(false);
const busy = ref(false);

async function check() {
  if (!token.value || document.hidden || busy.value) return;
  const answer = await $fetch<{ request: PasswordRequest | null }>("/api/v1/user/password-request", { headers: { Authorization: token.value } }).catch(() => null);
  if (!answer) return;
  // what is being typed stays, as long as it is the same request
  if (answer.request?.id !== request.value?.id) {
    password.value = "";
    signOutOthers.value = false;
  }
  request.value = answer.request;
}

let timer: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  void check();
  timer = setInterval(check, POLL_MS);
  document.addEventListener("visibilitychange", check);
});
onUnmounted(() => {
  if (timer) clearInterval(timer);
  document.removeEventListener("visibilitychange", check);
});

function later() {
  closedId.value = request.value?.id ?? null;
}

async function send(method: "POST" | "DELETE", body?: object) {
  if (!request.value) return false;
  busy.value = true;
  try {
    await $fetch(`/api/v1/user/password-request/${request.value.id}`, { method, headers: { Authorization: token.value ?? "" }, body });
    request.value = null;
    password.value = "";
    return true;
  } catch (e) {
    sendError($t('password.request.title'), e, $t('settings.profile.error'));
    return false;
  } finally {
    busy.value = false;
  }
}

async function answer() {
  if (await send("POST", { password: password.value, signOutOthers: signOutOthers.value })) {
    sendToast({ title: null, content: $t('password.changed'), tint: "green", icon: null });
  }
}

async function dismiss() {
  await send("DELETE");
}
</script>

<style>
.password-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: #ffffff;
}

.password-form p {
  font-size: 0.85em;
}

.password-form .password-rule {
  font-size: 0.7em;
}

.password-form .switch-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 0.85em;
}
</style>
