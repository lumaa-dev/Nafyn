<template>
  <div class="notifications bulk-page">
    <div class="notif-head">
      <h1>{{ $t('notifications.title') }}</h1>
      <button type="button" class="filter-btn" :class="{ active: unreadOnly }" aria-haspopup="menu" :title="$t('notifications.filter.title')" :aria-label="filterLabel" @click="openFilter">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4-2v-4z" /></svg>
      </button>
      <!-- CREATE_NOTIFICATIONS: write one to other accounts (a compact sheet) -->
      <IconButton v-if="canCreate" symbol="plus" :label="$t('notifications.compose.open')" @click="openCompose" />
    </div>
    <ContextMenu ref="filterMenu" :items="filterItems" />
    <ContextMenu ref="rowMenu" :items="rowMenuItems" />

    <TransitionGroup v-if="items.length > 0" tag="ul" name="notif" class="notif-list">
      <li
        v-for="n in items"
        :key="n.id"
        class="notif-row"
        :class="{ unread: !n.read, 'selectable-row': selecting, selected: isSelected(n.id), linked: !!notificationHref(n) && !selecting }"
        :aria-selected="selecting ? isSelected(n.id) : undefined"
        @contextmenu.prevent="openRowMenu($event, n)"
      >
        <component
          :is="selecting ? 'button' : notificationHref(n) ? NuxtLink : 'div'"
          class="notif-main"
          :to="!selecting ? notificationHref(n) ?? undefined : undefined"
          :type="selecting ? 'button' : undefined"
          @click="onRowClick(n)"
        >
          <!-- unread: a dot, a bolder title and a spoken "Unread" - never the colour alone -->
          <span class="dot" :class="{ on: !n.read }" aria-hidden="true" />
          <span class="text">
            <span class="title">
              <span v-if="!n.read" class="sr-only">{{ $t('notifications.unread') }}: </span>{{ titleOf(n) }}
            </span>
            <span class="body">{{ bodyOf(n) }}</span>
            <span class="meta">
              <time :datetime="new Date(n.createdAt).toISOString()" :title="new Date(n.createdAt).toLocaleString(locale)">{{ relativeTime(n.createdAt) }}</time>
              <template v-if="n.kind === 'custom'"> &middot; {{ n.sender ? $t('notifications.from', { name: n.sender.displayName || n.sender.username }) : $t('notifications.fromDeleted') }}</template>
            </span>
          </span>
          <!-- the picture is secondary: small, after the text -->
          <CoverImage v-if="n.imageUrl" class="thumb" :src="n.imageUrl" :size="250" />
        </component>
      </li>
    </TransitionGroup>
    <p v-else-if="!initialLoading && !list.error.value" class="notif-empty">{{ unreadOnly ? $t('notifications.emptyUnread') : $t('notifications.empty') }}</p>
    <ListTail :list="list" :row-height="88" :cover="false" />

    <BulkBar :selecting="selecting" :count="count" :total="list.total.value" :busy="selectingAll" @start="start" @stop="stop" @select-all="onSelectAll" @actions="openBulkActions" />
    <ContextMenu ref="bulkMenu" :items="bulkMenuItems" />

    <Modal v-model="composing" :title="$t('notifications.compose.title')">
      <template #toolbar>
        <IconButton toolbar symbol="check" :label="$t('notifications.compose.send')" :disabled="!canSend" @click="send" />
      </template>
      <form class="compose" @submit.prevent="send">
        <label for="notif-title">{{ $t('notifications.compose.titleLabel') }}</label>
        <input id="notif-title" v-model="draftTitle" type="text" :maxlength="TITLE_MAX" autocomplete="off">
        <span class="counter" aria-live="polite">{{ [...draftTitle].length }} / {{ TITLE_MAX }}</span>

        <label for="notif-body">{{ $t('notifications.compose.bodyLabel') }}</label>
        <textarea id="notif-body" v-model="draftBody" :maxlength="BODY_MAX" rows="4" />
        <span class="counter" aria-live="polite">{{ [...draftBody].length }} / {{ BODY_MAX }}</span>

        <fieldset class="recipients">
          <legend>{{ $t('notifications.compose.recipients', { count: draftRecipients.length }) }}</legend>
          <div class="recipients-tools">
            <input v-model="recipientQuery" type="search" :placeholder="$t('notifications.compose.findRecipient')" :aria-label="$t('notifications.compose.findRecipient')">
            <button type="button" filled="hollow" @click="toggleAllRecipients">{{ allRecipientsChosen ? $t('bulk.none') : $t('bulk.all') }}</button>
          </div>
          <LoadError :error="recipientsError" />
          <ul class="recipient-list">
            <li v-for="r in shownRecipients" :key="r.id">
              <label class="switch-row">
                <input type="checkbox" :checked="draftRecipients.includes(r.id)" @change="toggleRecipient(r.id)">
                <span>{{ r.displayName || r.username }} <span class="handle">@{{ r.username }}</span></span>
              </label>
            </li>
          </ul>
        </fieldset>
      </form>
    </Modal>
  </div>
</template>

<script lang="ts" setup>
import ContextMenu, { type ContextMenuItem } from '~/components/ContextMenu.vue';
import { useAuthToken } from '~/composables/useAuthToken';
import { notificationHref, type InboxNotification } from '~/composables/useNotifications';
import { Permission } from '~~/server/entity/Permission';

// same limits as POST /api/v1/notifications
// a row that leads somewhere is a link, one that leads nowhere is plain text
const NuxtLink = resolveComponent('NuxtLink');

const TITLE_MAX = 80;
const BODY_MAX = 500;
// MAX_IDS of POST /api/v1/notifications/read
const MARK_AT_ONCE = 500;

interface Recipient { id: string, username: string, displayName: string | null, avatar: string | null }

const { token } = useAuthToken();
const { t, te, locale } = useI18n();
const toast = useToast();
const notifications = useNotifications();
const currentUser = useCurrentUser();
await currentUser.ensureLoaded();
const canCreate = computed(() => currentUser.can(Permission.CREATE_NOTIFICATIONS));

useHead({ title: () => t('notifications.title') });

const unreadOnly = ref(false);
// when the page was opened: "mark as read when opened" stops there, so one arriving meanwhile stays unread
const openedAt = Date.now();

const list = useInfiniteList<InboxNotification>((page, limit) => {
  return token.value
    ? $fetch("/api/v1/notifications", { headers: { Authorization: token.value }, query: { page, limit, filter: unreadOnly.value ? "unread" : "all" } })
    : Promise.resolve({ items: [], page, limit, total: 0, hasMore: false });
});
const { items, initialLoading, loadMore, reset } = list;
await loadMore();

// Opening the page reads what it shows (unless turned off in Settings -> Notifications). The rows keep their
// unread look for this visit, so the person still sees what was new; the badge drops at once.
onMounted(async () => {
  notifications.startPolling();
  if (!notifications.autoRead.value || !items.value.some((n) => !n.read)) return;
  try {
    await notifications.mark({ all: true, upTo: openedAt }, true);
  } catch {
    // nothing changes on screen if this fails: the badge stays, the next visit tries again
  }
});

// ---------------------------------------------------------------------------------------------- text

/** the localized text of a push (the keys the apps ship, NAFYN_*), else the English it was stored with */
function localized(key: string | null, fallback: string, args: string[]): string {
  const path = key ? `notifications.loc.${key}` : null;
  return path && te(path) ? t(path, args) : fallback;
}
const titleOf = (n: InboxNotification) => localized(n.titleKey, n.title, n.args);
const bodyOf = (n: InboxNotification) => localized(n.bodyKey, n.body, n.args);

function relativeTime(at: number): string {
  const seconds = Math.round((at - Date.now()) / 1000);
  const format = new Intl.RelativeTimeFormat(locale.value, { numeric: "auto" });
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [["year", 31_536_000], ["month", 2_592_000], ["week", 604_800], ["day", 86_400], ["hour", 3_600], ["minute", 60]];
  for (const [unit, size] of steps) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return format.format(0, "second");
}

// ---------------------------------------------------------------------------------------------- filter

const filterMenu = ref<InstanceType<typeof ContextMenu> | null>(null);
const filterItems = computed<ContextMenuItem[]>(() => [
  { label: t('notifications.filter.all'), checked: !unreadOnly.value, action: () => setUnreadOnly(false) },
  { label: t('notifications.filter.unread'), checked: unreadOnly.value, action: () => setUnreadOnly(true) }
]);
const filterLabel = computed(() => `${t('notifications.filter.title')}: ${unreadOnly.value ? t('notifications.filter.unread') : t('notifications.filter.all')}`);

function openFilter(e: MouseEvent) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  filterMenu.value?.openAt(rect.left, rect.bottom + 4);
}

function setUnreadOnly(value: boolean) {
  if (unreadOnly.value === value) return;
  unreadOnly.value = value;
  stop();
  void reset();
}

// ---------------------------------------------------------------------------------------------- read / unread

async function markLocal(ids: string[], read: boolean) {
  const previous = new Map(items.value.filter((n) => ids.includes(n.id)).map((n) => [n.id, n.read]));
  for (const n of items.value) if (previous.has(n.id)) n.read = read;
  try {
    for (let at = 0; at < ids.length; at += MARK_AT_ONCE) await notifications.mark({ ids: ids.slice(at, at + MARK_AT_ONCE) }, read);
  } catch (e) {
    for (const n of items.value) if (previous.has(n.id)) n.read = previous.get(n.id)!;
    toast.sendError(read ? t('notifications.markReadFailed') : t('notifications.markUnreadFailed'), e);
  }
}

function onRowClick(n: InboxNotification) {
  if (selecting.value) {
    toggle(n.id);
    return;
  }
  // following a notification reads it
  if (!n.read && notificationHref(n)) void markLocal([n.id], true);
}

const rowMenu = ref<InstanceType<typeof ContextMenu> | null>(null);
const menuTarget = ref<InboxNotification | null>(null);
// DESIGN.md "Context Menus": one category here (modifications)
const rowMenuItems = computed<ContextMenuItem[]>(() => {
  const n = menuTarget.value;
  if (!n) return [];
  return [n.read
    ? { label: t('notifications.markUnread'), action: () => markLocal([n.id], false) }
    : { label: t('notifications.markRead'), action: () => markLocal([n.id], true) }];
});

function openRowMenu(e: MouseEvent, n: InboxNotification) {
  if (selecting.value) {
    // DESIGN.md: in select mode the context menu acts on the whole selection
    if (!isSelected(n.id)) toggle(n.id);
    bulkMenu.value?.openAt(e.clientX, e.clientY);
    return;
  }
  menuTarget.value = n;
  rowMenu.value?.openAt(e.clientX, e.clientY);
}

// ---------------------------------------------------------------------------------------------- select

const { selecting, selectedIds, count, selectingAll, toggleAll, isSelected, toggle, start, stop } = useBulkSelect();

function onSelectAll() {
  void toggleAll(list, () => items.value.map((n) => n.id));
}

const bulkMenu = ref<InstanceType<typeof ContextMenu> | null>(null);
const bulkMenuItems = computed<ContextMenuItem[]>(() => [
  { label: t('notifications.markRead'), action: () => markLocal([...selectedIds.value], true) },
  { label: t('notifications.markUnread'), action: () => markLocal([...selectedIds.value], false) }
]);

function openBulkActions(e: MouseEvent) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  bulkMenu.value?.openAt(rect.left, rect.top - 8);
}

// ---------------------------------------------------------------------------------------------- compose

const composing = ref(false);
const draftTitle = ref("");
const draftBody = ref("");
const draftRecipients = ref<string[]>([]);
const recipientQuery = ref("");
const recipients = ref<Recipient[]>([]);
const recipientsError = ref<unknown>(null);
const sending = ref(false);

const shownRecipients = computed(() => {
  const query = recipientQuery.value.trim().toLowerCase();
  if (!query) return recipients.value;
  return recipients.value.filter((r) => r.username.toLowerCase().includes(query) || (r.displayName ?? "").toLowerCase().includes(query));
});
const allRecipientsChosen = computed(() => recipients.value.length > 0 && draftRecipients.value.length >= recipients.value.length);
const canSend = computed(() => !sending.value && draftTitle.value.trim().length > 0 && draftBody.value.trim().length > 0 && draftRecipients.value.length > 0);

async function openCompose() {
  composing.value = true;
  if (recipients.value.length > 0) return;
  recipientsError.value = null;
  try {
    recipients.value = await $fetch<Recipient[]>("/api/v1/notifications/recipients", { headers: { Authorization: token.value } });
  } catch (e) {
    // the sheet should have listed people: the error goes where they would have been
    recipientsError.value = e;
  }
}

function toggleRecipient(id: string) {
  draftRecipients.value = draftRecipients.value.includes(id) ? draftRecipients.value.filter((x) => x !== id) : [...draftRecipients.value, id];
}

function toggleAllRecipients() {
  draftRecipients.value = allRecipientsChosen.value ? [] : recipients.value.map((r) => r.id);
}

async function send() {
  if (!canSend.value) return;
  sending.value = true;
  try {
    const result = await $fetch<{ sent: number }>("/api/v1/notifications", {
      method: "POST",
      headers: { Authorization: token.value },
      body: { recipients: draftRecipients.value, title: draftTitle.value.trim(), body: draftBody.value.trim() }
    });
    toast.sendToast({ title: null, content: t('notifications.compose.sent', { count: result.sent }), tint: "green", icon: null });
    composing.value = false;
    draftTitle.value = "";
    draftBody.value = "";
    draftRecipients.value = [];
    // it may have been sent to oneself
    if (currentUser.user.value && result.sent > 0) {
      await notifications.refreshUnread();
      void reset();
    }
  } catch (e) {
    toast.sendError(t('notifications.compose.failed'), e);
  } finally {
    sending.value = false;
  }
}
</script>

<style>
.notifications .sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.notif-head {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.notif-head .filter-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  /* the size of the "+" button next to it: buttons side by side are the same height (DESIGN.md "Buttons") */
  width: 44px;
  height: 44px;
  border: 1px solid #ffffffae;
  border-radius: 50%;
  color: #ffffffae;
  transition: background 0.2s ease-out, color 0.2s ease-out;
}

.notif-head .filter-btn svg {
  width: 70%;
  height: 70%;
}

.notif-head .filter-btn:hover,
.notif-head .filter-btn.active {
  background: #ffffffae;
  color: #000;
}

.notif-list {
  list-style: none;
  padding: 0;
  margin: 20px 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.notif-row {
  border-radius: 8px;
  transition: background 0.2s ease-out, outline-color 0.2s ease-out;
}

.notif-row.unread {
  background: #ffffff12;
}

.notif-row .notif-main {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  min-width: 0;
  padding: 12px 14px;
  color: inherit;
  text-decoration: none;
  text-align: start;
  background: none;
  border: none;
  font: inherit;
}

.notif-row.linked:hover,
.notif-row.linked:focus-within {
  background: #ffffff1f;
}

.notif-row .dot {
  flex-shrink: 0;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid transparent;
  transition: background 0.2s ease-out, border-color 0.2s ease-out;
}

.notif-row .dot.on {
  background: #ffffff;
  border-color: #ffffff;
}

.notif-row .text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.notif-row .title {
  font-family: "Instrument-Serif", serif;
  font-size: 1.25em;
  color: #ffffff;
  overflow-wrap: anywhere;
}

.notif-row.unread .title {
  font-weight: 700;
}

.notif-row .body {
  font-family: var(--font-discy);
  font-size: 0.85em;
  color: #ffffff;
  overflow-wrap: anywhere;
  white-space: pre-line;
}

.notif-row .meta {
  font-family: var(--font-discy);
  font-size: 0.72em;
  color: #ffffffd9;
}

.notif-row .thumb {
  flex-shrink: 0;
  width: 48px;
  height: 48px;
  border-radius: 6px;
}

.notif-empty {
  text-align: center;
  margin: 50px 0;
  font-size: 1.35em;
}

.notif-enter-active,
.notif-leave-active,
.notif-move {
  transition: opacity 0.2s ease-out, transform 0.25s ease-out;
}

.notif-enter-from,
.notif-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

@media (prefers-reduced-motion: reduce) {
  .notif-move,
  .notif-enter-active,
  .notif-leave-active {
    transition: opacity 0.2s ease-out;
    transform: none;
  }
}

.compose {
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-y: auto;
  min-height: 0;
}

.compose label {
  font-family: var(--font-discy);
  font-size: 0.85em;
}

.compose .counter {
  align-self: flex-end;
  font-family: var(--font-discy);
  font-size: 0.7em;
  color: #ffffffd9;
}

.compose .recipients {
  border: none;
  padding: 0;
  margin: 8px 0 0;
  min-width: 0;
}

.compose .recipients legend {
  font-family: var(--font-discy);
  font-size: 0.85em;
  margin-bottom: 6px;
}

.compose .recipients-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.compose .recipients-tools input {
  flex: 1;
  min-width: 0;
}

.compose .recipient-list {
  list-style: none;
  padding: 0;
  margin: 8px 0 0;
  max-height: 30vh;
  overflow-y: auto;
}

.compose .recipient-list .handle {
  font-family: var(--font-discy);
  font-size: 0.8em;
  color: #ffffffd9;
}
</style>
