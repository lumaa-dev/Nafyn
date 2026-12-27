<template>
  <!-- decorative: the name is always written next to it -->
  <span class="user-avatar" :style="{ '--size': `${size}px` }" aria-hidden="true">
    <img v-if="src && !failed" :src="src" alt="" loading="lazy" draggable="false" @error="failed = true">
    <template v-else>{{ initial }}</template>
  </span>
</template>

<script lang="ts" setup>
// The profile picture shown beside a username (a collaborative playlist, Everyone's Library): a circle, the first
// letter of the name when the account has no picture.
const props = withDefaults(defineProps<{
  user: { id: string, username: string, displayName?: string | null, avatar?: string | null };
  size?: number;
}>(), { size: 22 });

const failed = ref(false);
const src = computed(() => props.user.avatar
  ? `/api/v1/user/${encodeURIComponent(props.user.id)}/avatar?v=${encodeURIComponent(props.user.avatar)}`
  : null);
watch(src, () => { failed.value = false; });

const initial = computed(() => [...(props.user.displayName || props.user.username)][0]?.toUpperCase() ?? "");
</script>

<style>
.user-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: var(--size);
  height: var(--size);
  border-radius: 50%;
  overflow: hidden;
  background: #ffffff;
  color: #000000;
  font-family: var(--font-discy);
  font-size: calc(var(--size) * 0.55);
  line-height: 1;
}

.user-avatar img {
  width: 100%;
  height: 100%;
  border-radius: 50%;
  object-fit: cover;
}
</style>
