<template>
  <input v-model="text" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7" :placeholder="$t('twoFactor.code')" :aria-label="$t('twoFactor.code')">
</template>

<script lang="ts" setup>
// The 6 digits of an authenticator app. Whatever is typed or pasted around them ("123 456") is dropped.
const code = defineModel<string>({ required: true });

const text = computed({
  get: () => code.value,
  set: (value: string) => { code.value = value.replace(/\D/g, "").slice(0, 6); }
});
</script>
