<template>
  <div class="libtracks bulk-page">
    <div class="title-row">
      <h1>{{ $t('library.all.title') }}</h1>
      <button type="button" class="filter-btn" :class="{ active: !!owner }" aria-haspopup="menu" :title="$t('library.all.filter')" :aria-label="filterLabel" @click="openFilter">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4-2v-4z" /></svg>
      </button>
      <span v-if="owner" class="filtered-by"><UserAvatar :user="owner" />{{ nameOf(owner) }}</span>
      <ContextMenu ref="filterMenu" :items="filterItems" />
    </div>
    <ol class="tracks" v-if="tracks.length > 0">
      <li
        v-for="track in tracks"
        :key="track.id"
        :class="{ 'selectable-row': selecting, selected: isSelected(track.id) }"
        @click="selecting ? toggle(track.id) : undefined"
        @contextmenu.prevent="onContextMenu($event, track)"
      >
        <CoverImage :src="coverSrc(track)" />
        <span class="col">
          <span class="title">{{ track.title }}</span>
          <span class="artist">{{ track.artistName }}</span>
        </span>
        <span class="owners">
          <span v-for="person in track.owners.slice(0, SHOWN_OWNERS)" :key="person.userId" class="owner" :title="person.username">
            <UserAvatar :user="{ ...person, id: person.userId }" /><span>{{ person.username }}</span>
          </span>
          <span v-if="track.owners.length > SHOWN_OWNERS" class="more" :title="track.owners.map((o) => o.username).join(', ')">+{{ track.owners.length - SHOWN_OWNERS }}</span>
        </span>
        <NuxtLink v-if="track.album" :to="`/a/${track.albumId}`" class="album" @click.stop>{{ track.album }}</NuxtLink>
        <span class="filesize" v-if="appearance.showFileSize">{{ track.fileSize != null ? formatBytes(track.fileSize) : '—' }}</span>
        <span class="duration" v-if="appearance.showDuration">{{ formatDuration(track.duration) }}</span>
        <button v-if="!selecting" type="button" class="ellipsis" @click.stop="onContextMenu($event, track)" :aria-label="$t('menu.more')" :title="$t('menu.more')">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><circle cx="12" cy="5" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="12" cy="19" r="2" /></svg>
        </button>
      </li>
    </ol>
    <p class="empty" v-else-if="!initialLoading">{{ $t('library.all.empty') }}</p>
    <ListTail :list="list" />

    <BulkBar :selecting="selecting" :count="count" :total="list.total.value" :busy="selectingAll" @start="start" @stop="stop" @select-all="onSelectAll" @actions="onBulkActions" />
  </div>
</template>

<script lang="ts" setup>
import type { MediaRow } from '~~/server/core/library';
import type { MenuChange } from '~/composables/useMediaMenu';
import { useAppearanceSettings } from '~/composables/useAppearanceSettings';
import { useAuthToken } from '~/composables/useAuthToken';

import ContextMenu, { type ContextMenuItem } from '~/components/ContextMenu.vue';
import UserAvatar from '~/components/UserAvatar.vue';

interface Person { username: string, displayName: string | null, avatar: string | null }
type AllMediaRow = MediaRow & { owners: (Person & { userId: string })[] };
type Owner = Person & { id: string, tracks: number };

// how many of a track's owners are written on its row
const SHOWN_OWNERS = 2;

const { token } = useAuthToken();
const appearance = useAppearanceSettings();
const { user: me, ensureLoaded } = useCurrentUser();
await ensureLoaded();

// the account the list is narrowed to, null = everyone
const owner = ref<Owner | null>(null);

const list = useInfiniteList<AllMediaRow>((page, limit) => {
  return token.value
    ? $fetch("/api/v1/library/all", { headers: { Authorization: token.value }, query: { page, limit, user: owner.value?.id } })
    : Promise.resolve({ items: [], page, limit, total: 0, hasMore: false });
});
const { items: tracks, initialLoading, loadMore, reset } = list;
await loadMore();

const { openMenu, openBulkMenu } = useMediaMenu();
const { selecting, selectedIds, count, selectingAll, toggleAll, isSelected, toggle, start, stop, retain } = useBulkSelect();

// everyone with a library, fetched when the filter is first opened
const owners = ref<Owner[]>([]);
const filterMenu = ref<InstanceType<typeof ContextMenu> | null>(null);

function nameOf(person: Person): string {
  return person.displayName || person.username;
}

const filterLabel = computed(() => owner.value ? `${$t('library.all.filter')}: ${nameOf(owner.value)}` : $t('library.all.filter'));

const filterItems = computed<ContextMenuItem[]>(() => [
  { label: $t('requests.filter.everyone'), checked: !owner.value, action: () => setOwner(null) },
  { label: "", separator: true },
  ...owners.value.map((person) => ({
    label: person.id === me.value?.id ? $t('requests.filter.you', { name: nameOf(person) }) : nameOf(person),
    checked: owner.value?.id === person.id,
    action: () => setOwner(person)
  }))
]);

async function openFilter(e: MouseEvent) {
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  if (owners.value.length === 0 && token.value) {
    try {
      owners.value = await $fetch<Owner[]>("/api/v1/library/owners", { headers: { Authorization: token.value } });
    } catch (err) {
      useToast().sendError($t('library.all.filter'), err, $t('common.error'));
      return;
    }
  }
  filterMenu.value?.openAt(rect.left, rect.bottom + 4);
}

async function setOwner(next: Owner | null) {
  if (owner.value?.id === next?.id) return;
  owner.value = next;
  await reset();
  retain(tracks.value.map((track) => track.id));
}

// the same menu as everywhere, in the admin flavour: every owner's library can be cleaned separately, the picker
// lists every playlist, and a music manager can edit what they don't own
function subjectOf(track: AllMediaRow) {
  return { kind: "track" as const, media: track, owned: track.owners.some((owner) => owner.userId === me.value?.id), canEdit: true };
}

function onChanged(change: MenuChange) {
  if (change.type === "edited" || change.type === "deleted") {
    void reset().then(() => retain(tracks.value.map((track) => track.id)));
  }
}

function onSelectAll() {
  void toggleAll(list, () => tracks.value.map((track) => track.id));
}

function onContextMenu(e: MouseEvent, track: AllMediaRow) {
  if (selecting.value) return;
  void openMenu(e, subjectOf(track), { owners: track.owners, pickerAdmin: true, onChanged });
}

function onBulkActions(e: MouseEvent) {
  const chosen = new Set(selectedIds.value);
  const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
  void openBulkMenu({ x: rect.left, y: rect.top }, tracks.value.filter((track) => chosen.has(track.id)).map(subjectOf), { owners: [], pickerAdmin: true, onChanged });
}
</script>

<style>
.libtracks {
  max-width: 1200px;
}

/* a div, not a <header>: Header.vue's unscoped bare `header {}` rule would turn it into a second fixed bar */
.libtracks .title-row {
  margin-bottom: 20px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px;
}

.libtracks .filter-btn {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border: 1px solid #ffffffae;
  border-radius: 50%;
  color: #ffffffae;
  transition: background 0.2s ease-out, color 0.2s ease-out;
}

.libtracks .filter-btn:hover,
.libtracks .filter-btn.active {
  background: #ffffffae;
  color: #000;
}

.libtracks .filtered-by {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.libtracks .empty {
  color: var(--tint-fg, #ffffffae);
}

.libtracks .tracks {
  list-style: none;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.libtracks .tracks li {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 15px;
  padding: 10px 0;
}

.libtracks .tracks li:not(:last-child) {
  border-bottom: 1px solid #666666;
}

.libtracks .tracks img {
  width: 45px;
  height: 45px;
  aspect-ratio: 1 / 1;
  border-radius: 5px;
  background: #00000040;
}

.libtracks .tracks .col {
  display: flex;
  flex-direction: column;
  flex: 1;
  overflow: hidden;
}

.libtracks .tracks .title, .libtracks .tracks .album {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.libtracks .tracks .artist {
  font-size: 0.85em;
  color: var(--tint-fg, #ffffffae);
}

.libtracks .tracks .owners {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  max-width: 280px;
  font-size: 0.75em;
  color: var(--tint-fg, #ffffffae);
}

.libtracks .tracks .owner {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.libtracks .tracks .owner > span:last-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* the row's cover rule (`.tracks img`) must not reach the pictures of people */
.libtracks .tracks .owner .user-avatar img {
  width: 100%;
  height: 100%;
  border-radius: 50%;
}

.libtracks .tracks .album {
  max-width: 200px;
  font-size: 0.85em;
  color: var(--tint-fg, #ffffffae);
}

.libtracks .tracks .filesize {
  color: var(--tint-fg, #ffffffae);
  font-variant-numeric: tabular-nums;
  font-family: var(--font-discy);
  font-size: 0.7em;
}

.libtracks .tracks .duration {
  color: var(--tint-fg, #ffffffae);
  font-variant-numeric: tabular-nums;
  font-family: var(--font-discy);
  font-size: 0.7em;
}

.libtracks .tracks .ellipsis {
  display: flex;
  align-items: center;
  justify-content: center;
  background: none;
  border: none;
  color: var(--tint-fg, #ffffffae);
  cursor: pointer;
  padding: 4px;
}

@media screen and (max-width: 800px) {

  .libtracks .tracks .album, .libtracks .tracks .filesize {
    display: none;
  }

  /* on a phone only the pictures: the names are one tap away, in the row's menu */
  .libtracks .tracks .owner > span:last-child {
    display: none;
  }

  .libtracks .tracks li {
    margin: 0 -1.2em;
    padding: 10px 1.2em;
  }
}
</style>
