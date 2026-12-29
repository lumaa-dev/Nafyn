<template>
  <div class="discord-page">
    <h1>{{ $t('discordPage.title') }}</h1>
    <p v-if="!failure && !returnLink" role="status">{{ $t('discordPage.connecting') }}</p>

    <!-- the app takes over by itself; a browser that wants a tap for that gets this link -->
    <template v-if="returnLink">
      <p role="status">{{ $t('discordPage.done') }}</p>
      <a :href="returnLink" filled>{{ $t('discordPage.return') }}</a>
    </template>
    <template v-else-if="failure">
      <p role="alert">{{ failure }}</p>
      <NuxtLink to="/settings" filled>{{ $t('discordPage.settings') }}</NuxtLink>
    </template>
  </div>
</template>

<script lang="ts" setup>
// Where Discord sends the browser once somebody accepted (or refused) to connect their Discord account
// (POST /api/v1/user/discord/authorize): `?code=&state=`, or `?error=&state=`.
//
// A connection started in a Nafyn app has a state in "app.": both go back to the app, which holds the login that is
// needed to finish. Otherwise it is finished here, and the web app goes back to its settings.
import { useAuthToken } from '~/composables/useAuthToken';
import { apiErrorMessage } from '~/composables/useToast';

useHead({ title: () => $t('discordPage.title') });

const { t } = useI18n();
const { token } = useAuthToken();
const failure = ref<string | null>(null);
const returnLink = ref<string | null>(null);

onMounted(async () => {
  const query = new URLSearchParams(window.location.search);
  // a code is good for one login: not left in the address bar, nor in the history
  window.history.replaceState(window.history.state, "", window.location.pathname);

  const code = query.get("code");
  const state = query.get("state");
  const refusal = query.get("error");

  if (state?.startsWith("app.")) {
    returnLink.value = `nafyn://discord?${new URLSearchParams(code ? { code, state } : { error: refusal ?? "invalid", state })}`;
    window.location.href = returnLink.value;
    return;
  }
  if (refusal === "access_denied") {
    await navigateTo("/settings", { replace: true });
    return;
  }
  if (!code || !state) {
    // Discord refuses the server's own app (a scope or an address it was not given): nothing the user can fix
    failure.value = refusal ? t('discordPage.refused') : t('discordPage.invalid');
    return;
  }

  try {
    await $fetch("/api/v1/user/discord", { method: "POST", headers: { Authorization: token.value ?? "" }, body: { code, state } });
    useToast().sendToast({ title: t('settings.connections.discord.title'), content: t('discordPage.connected'), tint: "green", icon: null });
    await navigateTo("/settings", { replace: true });
  } catch (e) {
    failure.value = apiErrorMessage(e, t('discordPage.error'));
  }
});
</script>

<style scoped>
/* laid out like the login page: centred in the whole window, below the Header */
.discord-page.view {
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

.discord-page > * {
  width: min(350px, 90vw);
  margin: 0;
}

.discord-page p {
  color: #ffffff;
}

.discord-page a[filled] {
  margin-top: 14px;
  text-align: center;
}

@media (max-width: 800px) {
  .discord-page.view {
    padding-top: 20vh;
  }
}
</style>
