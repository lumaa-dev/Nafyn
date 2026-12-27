// Select mode of a list page (Tracks, Albums, a playlist): the "Select" over button turns rows into checkable
// items, and the actions menu then acts on all of them at once (see useMediaMenu().openBulkMenu).
//
// Local to the page that calls it: leaving the page leaves select mode.
export function useBulkSelect() {
  const selecting = ref(false);
  const selectedIds = ref<string[]>([]);

  const count = computed(() => selectedIds.value.length);

  // a set: with a whole library selected, every row asks on every render
  const selectedSet = computed(() => new Set(selectedIds.value));

  function isSelected(id: string): boolean {
    return selectedSet.value.has(id);
  }

  function toggle(id: string) {
    selectedIds.value = isSelected(id) ? selectedIds.value.filter((x) => x !== id) : [...selectedIds.value, id];
  }

  function selectAll(ids: string[]) {
    selectedIds.value = [...ids];
  }

  /** "Select all" is loading the rest of the list */
  const selectingAll = ref(false);

  /**
   * The "Select all" / "Select none" button of an infinite list: everything the list holds on the server, not only
   * what has been scrolled into view so far - the rest is loaded first.
   */
  async function toggleAll(list: { total: Ref<number>, loadAll: () => Promise<boolean> }, ids: () => string[]) {
    if (selectingAll.value) return;
    if (count.value > 0 && count.value >= list.total.value) return clear();

    // what is here already shows as selected at once
    selectAll(ids());
    selectingAll.value = true;
    try {
      await list.loadAll();
      // left select mode meanwhile
      if (selecting.value) selectAll(ids());
    } finally {
      selectingAll.value = false;
    }
  }

  function clear() {
    selectedIds.value = [];
  }

  function start() {
    selecting.value = true;
  }

  /** leaves select mode and forgets the selection */
  function stop() {
    selecting.value = false;
    clear();
  }

  /** drops ids that are no longer in the list (after a delete) */
  function retain(existing: string[]) {
    const keep = new Set(existing);
    selectedIds.value = selectedIds.value.filter((id) => keep.has(id));
  }

  return { selecting, selectedIds, selectingAll, count, toggleAll, isSelected, toggle, selectAll, clear, start, stop, retain };
}
