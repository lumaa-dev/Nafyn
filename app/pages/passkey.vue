<template>
  <div class="passkey-page">
    <span class="intro">
      <h1>{{ adding ? $t('passkeyPage.addTitle') : $t('passkeyPage.loginTitle') }}</h1>
      <p class="description">{{ adding ? $t('passkeyPage.addIntro') : $t('passkeyPage.loginIntro') }}</p>
    </span>

    <!-- the app takes over by itself; a browser that wants a tap for that gets this link -->
    <template v-if="returnLink">
      <p role="status">{{ $t('passkeyPage.done') }}</p>
      <a :href="returnLink" filled>{{ $t('passkeyPage.return') }}</a>
    </template>
    <p v-else-if="mounted && !valid" class="message">{{ $t('passkeyPage.invalid') }}</p>
    <p v-else-if="mounted && !supported" class="hint">{{ $t('auth.login.passkeyNeedsSecureContext') }}</p>
    <button v-else type="button" filled :disabled="!mounted || busy" @click="run">{{ $t('passkeyPage.continue') }}</button>
    <p v-if="failure" class="message" role="alert">{{ failure }}</p>
  </div>
</template>

<script lang="ts" setup>
// The page the Nafyn apps open in the system's browser for everything about passkeys. A passkey belongs to a web
// address, and an app may only use the addresses written into it, which can't be done for instances that run anywhere:
// here it is simply this site's own passkey, the same one the web app uses.
//
//   /passkey#challenge=<PKCE S256>&state=<text>   log in: hands `nafyn://passkey?code=...&state=...` to the app, which
//                                                 trades the code for a login (server/utils/loginCodes.ts)
//   /passkey#ticket=<ticket>&label=<device>       add a passkey to the account the app is logged in to
//
// Both come after the "#", which no server or proxy ever writes down.
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { apiErrorMessage } from '~/composables/useToast';

useHead({ title: () => $t('passkeyPage.loginTitle') });

const mounted = ref(false);
const supported = ref(false);
const params = ref(new URLSearchParams());
const adding = computed(() => params.value.has("ticket"));
const valid = computed(() => adding.value || /^[\w-]{43}$/.test(params.value.get("challenge") ?? ""));

const busy = ref(false);
const failure = ref<string | null>(null);
const returnLink = ref<string | null>(null);

onMounted(() => {
  params.value = new URLSearchParams(window.location.hash.slice(1));
  // the ticket is not left in the address bar, nor in the history
  window.history.replaceState(window.history.state, "", window.location.pathname);
  supported.value = browserSupportsWebAuthn();
  mounted.value = true;
  // most browsers show the passkey sheet right away; the others want the button
  if (valid.value && supported.value) void run();
});

function backToApp(query: Record<string, string>) {
  const state = params.value.get("state");
  returnLink.value = `nafyn://passkey?${new URLSearchParams(state ? { ...query, state } : query)}`;
  window.location.href = returnLink.value;
}

async function logIn() {
  const { challengeId, options } = await $fetch<{ challengeId: string, options: object }>("/api/v1/auth/passkey/login-options", { method: "POST" });
  const response = await startAuthentication({ optionsJSON: options as never });
  const { code } = await $fetch<{ code: string }>("/api/v1/auth/passkey/login", {
    method: "POST",
    body: { challengeId, response, codeChallenge: params.value.get("challenge") }
  });
  backToApp({ code });
}

async function add() {
  const headers = { Authorization: `Bearer ${params.value.get("ticket")}` };
  const options = await $fetch("/api/v1/user/passkeys/register-options", { method: "POST", headers });
  const response = await startRegistration({ optionsJSON: options as never });
  await $fetch("/api/v1/user/passkeys/register", { method: "POST", headers, body: { response, label: params.value.get("label") } });
  backToApp({ added: "1" });
}

async function run() {
  busy.value = true;
  failure.value = null;
  try {
    await (adding.value ? add() : logIn());
  } catch (e) {
    // closing the sheet, or a browser that wants the button pressed first: nothing went wrong
    const name = (e as { name?: string } | null)?.name;
    if (name !== "NotAllowedError" && name !== "AbortError") failure.value = apiErrorMessage(e, $t('passkeyPage.error'));
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
/* laid out like the login page: centred in the whole window, below the Header. Its own styles and class names, since
   the apps open this page directly and the styles of login.vue are only loaded with the login page. */
.passkey-page.view {
  margin: 0 !important;
  padding: 15vh 0 24px;
  width: 100%;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 10px;
}

@media (max-width: 800px) {
  .passkey-page.view {
    padding-top: 20vh;
  }
}

.passkey-page > * {
  width: min(350px, 90vw);
}

.passkey-page .intro {
  margin: 0 0 14px;
}

.passkey-page .intro .description {
  color: #ffffff;
  font-family: "Instrument-Italic";
  font-size: 0.85em;
}

.passkey-page [filled] {
  margin-top: 6px;
}

.passkey-page .message {
  font-size: 0.85em;
}

.passkey-page .hint {
  color: #ffffff;
  font-size: 0.8em;
  text-align: center;
}
</style>
