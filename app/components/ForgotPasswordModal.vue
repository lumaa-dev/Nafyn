<template>
  <Modal v-model="open" :title="$t('password.forgot.title')">
    <!-- whose password -->
    <form v-if="step === 'account'" class="password-form" @submit.prevent="findMethods">
      <p>{{ $t('password.forgot.intro') }}</p>
      <input v-model="name" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" :placeholder="$t('auth.login.usernamePlaceholder')" :aria-label="$t('auth.login.usernamePlaceholder')">
      <button type="submit" filled :disabled="busy || !name.trim()">{{ $t('password.forgot.next') }}</button>
    </form>

    <!-- both ways exist: which one -->
    <div v-else-if="step === 'choice'" class="password-form">
      <p>{{ $t('password.forgot.choose') }}</p>
      <button type="button" filled :disabled="busy" @click="askSession">{{ $t('password.forgot.useSession') }}</button>
      <button type="button" filled="hollow" :disabled="busy" @click="step = 'totp'">{{ $t('password.forgot.useTotp') }}</button>
    </div>

    <div v-else-if="step === 'none'" class="password-form">
      <p>{{ $t('password.forgot.none') }}</p>
      <button type="button" filled="hollow" @click="step = 'account'">{{ $t('password.forgot.back') }}</button>
    </div>

    <!-- the other device shows the prompt (PasswordRequestPrompt.vue); this one waits for it -->
    <div v-else-if="step === 'session'" class="password-form" role="status">
      <p>{{ waiting ? $t('password.forgot.waiting') : outcome === 'dismissed' ? $t('password.forgot.dismissed') : $t('password.forgot.expired') }}</p>
      <button v-if="!waiting" type="button" filled :disabled="busy" @click="askSession">{{ $t('password.forgot.again') }}</button>
      <button v-if="methods.includes('totp')" type="button" filled="hollow" @click="step = 'totp'">{{ $t('password.forgot.useTotp') }}</button>
    </div>

    <form v-else class="password-form" @submit.prevent="resetWithCode">
      <p>{{ $t('password.forgot.totp') }}</p>
      <TwoFactorCodeInput v-model="code" />
      <NewPasswordFields v-model="password" v-model:valid="valid" />
      <button type="submit" filled :disabled="busy || code.length !== 6 || !valid">{{ $t('password.submit') }}</button>
    </form>
  </Modal>
</template>

<script lang="ts" setup>
// "Forgot your password?" on the login page. Nafyn has no e-mail address to write to, so the way back in is a device
// that is still logged in, or a two-factor code (server/api/v1/auth/password/).
import Modal from '~/components/Modal.vue';
import NewPasswordFields from '~/components/NewPasswordFields.vue';
import TwoFactorCodeInput from '~/components/TwoFactorCodeInput.vue';
import { useToast } from '~/composables/useToast';

type Method = "session" | "totp";
type Outcome = "pending" | "completed" | "dismissed" | "expired";

const open = defineModel<boolean>({ required: true });
const props = defineProps<{ username: string }>();
const emit = defineEmits<{
  /** the password was changed on the other device: log in with it */
  (e: "changed", username: string): void,
  /** changed here with a two-factor code, which logs in too */
  (e: "login", token: string): void
}>();

const { sendToast, sendError } = useToast();

const step = ref<"account" | "choice" | "none" | "session" | "totp">("account");
const name = ref("");
const methods = ref<Method[]>([]);
const code = ref("");
const password = ref("");
const valid = ref(false);
const busy = ref(false);
const outcome = ref<Outcome>("pending");
const waiting = computed(() => outcome.value === "pending");

let timer: ReturnType<typeof setTimeout> | null = null;
function stopWaiting() {
  if (timer) clearTimeout(timer);
  timer = null;
}
onUnmounted(stopWaiting);

watch(open, (isOpen) => {
  stopWaiting();
  if (!isOpen) return;
  step.value = "account";
  name.value = props.username;
  code.value = "";
  password.value = "";
});

async function attempt(work: () => Promise<void>) {
  busy.value = true;
  try {
    await work();
  } catch (e) {
    sendError($t('password.forgot.title'), e, $t('common.error'));
  } finally {
    busy.value = false;
  }
}

function findMethods() {
  return attempt(async () => {
    const answer = await $fetch<{ methods: Method[] }>("/api/v1/auth/password/options", { method: "POST", body: { username: name.value.trim() } });
    methods.value = answer.methods;
    if (answer.methods.length === 0) step.value = "none";
    else if (answer.methods.length > 1) step.value = "choice";
    else if (answer.methods[0] === "totp") step.value = "totp";
    else await startSession();
  });
}

function askSession() {
  return attempt(startSession);
}

async function startSession() {
  const request = await $fetch<{ id: string }>("/api/v1/auth/password/request", { method: "POST", body: { username: name.value.trim() } });
  outcome.value = "pending";
  step.value = "session";
  stopWaiting();
  poll(request.id);
}

function poll(id: string) {
  timer = setTimeout(async () => {
    const answer = await $fetch<{ status: Outcome }>(`/api/v1/auth/password/request/${id}`).catch(() => null);
    // closed, or gone over to the two-factor code meanwhile
    if (!open.value || step.value !== "session") return;
    if (!answer || answer.status === "pending") return poll(id);
    outcome.value = answer.status;
    if (answer.status !== "completed") return;
    sendToast({ title: null, content: $t('password.forgot.changed'), tint: "green", icon: null });
    open.value = false;
    emit("changed", name.value.trim());
  }, 3000);
}

function resetWithCode() {
  return attempt(async () => {
    const result = await $fetch<{ token: string }>("/api/v1/auth/password/reset", {
      method: "POST",
      body: { username: name.value.trim(), code: code.value, password: password.value }
    });
    open.value = false;
    emit("login", result.token);
  });
}
</script>
