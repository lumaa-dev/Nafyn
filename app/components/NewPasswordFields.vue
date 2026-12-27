<template>
  <input v-model="password" type="password" autocomplete="new-password" :placeholder="$t('password.new')" :aria-label="$t('password.new')">
  <input v-model="repeated" type="password" autocomplete="new-password" :placeholder="$t('password.repeat')" :aria-label="$t('password.repeat')">
  <p class="password-rule" role="status">{{ mismatch ? $t('password.mismatch') : $t('password.rule') }}</p>
</template>

<script lang="ts" setup>
// A new password, typed twice. `valid` follows the server's own rule (server/utils/password.ts).
const password = defineModel<string>({ required: true });
const valid = defineModel<boolean>("valid", { default: false });

const repeated = ref("");
const mismatch = computed(() => repeated.value.length > 0 && !password.value.startsWith(repeated.value));

watch([password, repeated], () => {
  valid.value = password.value.length >= 8 && new TextEncoder().encode(password.value).length <= 72 && password.value === repeated.value;
});
// the parent clears the password once it is changed
watch(password, (value) => { if (!value) repeated.value = ""; });
</script>

<style>
.password-rule {
  margin: 0;
  font-size: 0.7em;
  color: #ffffff;
}
</style>
