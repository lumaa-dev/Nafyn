<template>
  <div class="sidebar">
    <div class="actions">
      <NuxtLink to="/discover">{{ $t('sidebar.discover') }}</NuxtLink>
      <NuxtLink to="/library" class="s">{{ $t('sidebar.library') }}</NuxtLink>
      <NuxtLink to="/l/albums" class="b">{{ $t('sidebar.albums') }}</NuxtLink>
      <NuxtLink to="/l/tracks" class="b">{{ $t('sidebar.tracks') }}</NuxtLink>
      <NuxtLink to="/l/playlists" class="b">{{ $t('sidebar.playlists') }}</NuxtLink>
      <NuxtLink to="/insights">{{ $t('sidebar.insights') }}</NuxtLink>
      <NuxtLink to="/requests">{{ $t('sidebar.requests') }}</NuxtLink>
      <NuxtLink to="/notifications" class="notif-link" :aria-label="unread > 0 ? $t('notifications.unreadLabel', { count: unread }) : undefined">
        {{ $t('sidebar.notifications') }}
        <span v-if="unread > 0" class="notif-badge" aria-hidden="true">{{ unread > 99 ? '99+' : unread }}</span>
      </NuxtLink>
      <NuxtLink to="/settings">{{ $t('sidebar.settings') }}</NuxtLink>
    </div>
    <SidebarProgressiveBlur fade-color="#000000" height="100%" />
  </div>
</template>

<script lang="ts" setup>
import SidebarProgressiveBlur from './SidebarProgressiveBlur.vue';

// the number of unread notifications, next to the link (refreshed every minute and when the tab comes back)
const { unread, startPolling } = useNotifications();
onMounted(startPolling);
</script>

<style>
.s {
  display: none;
}

.b {
  display: initial;
}

/* permanent left column above 800px - always visible, not toggleable (see app.vue) */
.sidebar {
  position: fixed;
  top: 0;
  left: 0;
  width: 220px;
  height: 100%;
  font-size: 1.3em;
  z-index: 50;
}

.sidebar .actions {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: start;
  justify-content: center;
  z-index: 51;
  gap: 20px;
  width: 100%;
  height: 95%;
}

/* DESIGN.md "Header and Sidebar": the sidebar's buttons are always white, whatever the page behind it (a detail page
   tints the body's own text colour with its cover) */
.sidebar .actions > * {
  text-decoration: none;
  margin: 0 0 0 35px;
  color: #ffffff;
  transition: opacity 0.2s ease-out, transform 0.2s ease-out;
}

.sidebar .actions > *:hover {
  opacity: 0.8;
}

.sidebar .actions > .router-link-active {
  text-decoration: underline;
}

.sidebar .notif-link {
  display: inline-flex;
  align-items: center;
  gap: 0.4em;
}

/* the count is a white pill with black figures: white like every sidebar button, readable on any page colour */
.sidebar .notif-badge {
  min-width: 1.5em;
  height: 1.5em;
  padding: 0 0.4em;
  border-radius: 0.75em;
  background: #ffffff;
  color: #000000;
  font-family: var(--font-discy);
  font-size: 0.55em;
  font-weight: 700;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: opacity 0.2s ease-out;
}

@media screen and (max-width: 800px) {
  /* full-screen overlay below 800px, toggled open/closed via the Wordmark button in Header.vue */
  .sidebar {
    width: 100%;
    font-size: 2.2em;
  }

  .sidebar .actions {
    font-size: 0.8em;
    width: 90%;
    top: 50px;
    height: 80%;
  }

  .s {
    display: initial;
  }

  .b {
    display: none;
  }
}
</style>