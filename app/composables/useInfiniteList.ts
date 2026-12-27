// generic infinite-scroll pager against the `{ items, page, limit, total, hasMore }` shape every
// paginated Nafyn list endpoint returns (server/utils/pagination.ts)
//
// The list is as long as `total` from the first page on: <ListTail> (rows) or <GridTail> (cards) draw a skeleton for
// every element that is not loaded yet, so the scrollbar never jumps and any part of the list can be scrolled to.
export interface PageResult<T> {
  items: T[],
  page: number,
  limit: number,
  total: number,
  hasMore: boolean
}

// MAX_PAGE_LIMIT in server/utils/pagination.ts: what `loadAll()` asks for
const LARGEST_PAGE = 200;
// what a list whose length is not known yet looks like
const UNKNOWN_LENGTH = 12;

export interface InfiniteListOptions {
  /** the scrolling element, when it is not the page itself (a sheet) */
  root?: Ref<HTMLElement | null>
}

export function useInfiniteList<T>(fetchPage: (page: number, limit: number) => Promise<PageResult<T>>, limit: number = 50, options: InfiniteListOptions = {}) {
  const items = ref<T[]>([]) as Ref<T[]>;
  /** how many elements the list has on the server, loaded or not */
  const total = ref(0);
  const hasMore = ref(true);
  const loadingMore = ref(false);
  const initialLoading = ref(true);
  // the last failure: shown by the page where the list should have continued (<LoadError>), not as a toast
  const error = ref<unknown>(null);

  /** elements still to come, i.e. how many skeletons follow the loaded ones */
  const remaining = computed(() => {
    if (!hasMore.value) return 0;
    if (initialLoading.value && items.value.length === 0) return UNKNOWN_LENGTH;
    return Math.max(0, total.value - items.value.length);
  });

  // bumped by reset(): a page that was already in flight when the list was reset belongs to the old query, and
  // must neither land in the new list nor flip its loading flags
  let generation = 0;
  let current: Promise<void> | null = null;

  // The next page is worked out from what is already here, not from a page counter: rows a page of this app took out
  // of the list (deleted, cancelled) are gone from the server's list too, and a counter would skip as many others.
  async function fetchNext(size: number) {
    loadingMore.value = true;
    error.value = null;
    const mine = generation;
    const have = items.value.length;

    try {
      const result = await fetchPage(Math.floor(have / size) + 1, size);
      if (mine !== generation) return;
      const fresh = result.items.slice(have % size);
      items.value.push(...fresh);
      total.value = result.total;
      // nothing new although the server says there is more: stop rather than ask for the same page forever
      hasMore.value = result.hasMore && fresh.length > 0;
    } catch (e) {
      if (mine !== generation) return;
      // stop paging: the scroll sentinel would otherwise retry on every intersection. reset() starts over.
      hasMore.value = false;
      error.value = e;
    } finally {
      if (mine === generation) {
        loadingMore.value = false;
        initialLoading.value = false;
      }
    }
  }

  function next(size: number): Promise<void> {
    if (!hasMore.value) return Promise.resolve();
    if (!current) {
      const run: Promise<void> = fetchNext(size).finally(() => {
        if (current === run) current = null;
        // still on screen after that page: go on (an IntersectionObserver only reports changes)
        nextTick(() => observe(sentinel.value));
      });
      current = run;
    }
    return current;
  }

  function loadMore(): Promise<void> {
    return next(limit);
  }

  /** loads what is left of the list ("Select all", "Play"), or its first `upTo` elements; false when that failed */
  async function loadAll(upTo = Infinity): Promise<boolean> {
    const mine = generation;
    while (hasMore.value && mine === generation && items.value.length < upTo) await next(LARGEST_PAGE);
    return mine === generation && !error.value;
  }

  // drops loaded items and re-fetches the first page, used after the query itself changes (e.g. a new search term)
  async function reset() {
    generation++;
    current = null;
    loadingMore.value = false;
    items.value = [];
    total.value = 0;
    hasMore.value = true;
    initialLoading.value = true;
    await loadMore();
  }

  /** takes elements out of the list that are gone from the server too (deleted, left), without loading it again */
  function drop(gone: (item: T) => boolean) {
    const kept = items.value.filter((item) => !gone(item));
    total.value = Math.max(0, total.value - (items.value.length - kept.length));
    items.value = kept;
  }

  /** a list whose first elements came with something else (a playlist's details) */
  function seed(first: T[], count: number) {
    generation++;
    current = null;
    items.value = [...first];
    total.value = count;
    hasMore.value = first.length < count;
    error.value = null;
    loadingMore.value = false;
    initialLoading.value = false;
    nextTick(() => observe(sentinel.value));
  }

  // the first thing after the loaded elements
  const sentinel = ref<HTMLElement | null>(null);
  let observer: IntersectionObserver | null = null;

  function observe(el: HTMLElement | null) {
    if (!observer) return;
    observer.disconnect();
    if (el && hasMore.value) observer.observe(el);
  }

  function connect() {
    observer?.disconnect();
    observer = new IntersectionObserver((entries) => {
      if (entries[0]?.isIntersecting) loadMore();
      // however far above the viewport the end of the loaded elements is (the scrollbar was dragged past it), it
      // still counts as in view: everything down to where the person looks has to come
    }, { root: options.root?.value ?? null, rootMargin: "10000000px 0px 600px 0px" });
    observe(sentinel.value);
  }

  onMounted(connect);
  if (options.root) watch(options.root, () => { if (observer) connect(); }, { flush: "post" });
  watch(sentinel, (el) => observe(el));
  onUnmounted(() => {
    observer?.disconnect();
    observer = null;
  });

  return { items, total, remaining, hasMore, loadingMore, initialLoading, error, loadMore, loadAll, reset, drop, seed, sentinel };
}

/** What <ListTail> and <GridTail> need of a list, whatever its elements are. */
export type InfiniteList = Pick<ReturnType<typeof useInfiniteList<unknown>>, "remaining" | "loadingMore" | "initialLoading" | "error" | "sentinel">;
