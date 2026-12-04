<template>
  <div class="year-package">
    <!-- a year still being listened to only counts down to December 1st (app/utils/yearlyInsights.ts) -->
    <div v-if="phase === 'countdown'" class="head">
      <p class="kicker">{{ $t('insights.yearly.kicker') }}</p>
      <h1>{{ year }}</h1>
      <p class="frozen">{{ $t('insights.yearly.countdown', { year }) }}</p>
      <p class="countdown-value"><ReleaseCountdown :date="yearlyUnlockDay(year)" @released="reloadAfterUnlock" /></p>
    </div>
    <template v-else-if="yearly">
      <div class="head">
        <p class="kicker">{{ $t('insights.yearly.kicker') }}</p>
        <h1>{{ yearly.year }}</h1>
        <p v-if="yearly.snapshot" class="frozen">
          {{ $t('insights.yearly.frozen', { date: formatDate(yearly.snapshotCreatedAt) }) }}
        </p>
        <p v-else class="frozen">{{ $t('insights.yearly.live') }}</p>

        <div class="actions">
          <button type="button" filled :disabled="!reel || reel.slides.length === 0" @click="playReel">
            {{ $t('insights.reel.play') }}
          </button>
          <button type="button" filled="hollow" :disabled="sharing" @click="shareYear">
            {{ $t('insights.share.card') }}
          </button>
        </div>
      </div>

      <InsightsEnoughDataGate :gate="yearly.gate">
        <section class="subsection">
          <div class="tiles">
            <InsightsStatTile :label="$t('insights.stats.minutes')" :value="yearly.totals.totalMinutes.toLocaleString()" :spark="yearly.monthlyMinutes" />
            <InsightsStatTile :label="$t('insights.stats.plays')" :value="String(yearly.totals.totalPlays)" />
            <InsightsStatTile :label="$t('insights.stats.tracks')" :value="String(yearly.totals.uniqueTracks)" />
            <InsightsStatTile :label="$t('insights.stats.artists')" :value="String(yearly.totals.uniqueArtists)" />
            <InsightsStatTile :label="$t('insights.stats.albums')" :value="String(yearly.totals.uniqueAlbums)" />
            <InsightsStatTile :label="$t('insights.stats.streak')" :value="String(yearly.totals.longestStreakDays ?? 0)" />
          </div>
        </section>

        <section v-if="comparison.length > 1" class="subsection">
          <h2>{{ $t('insights.compare.title') }}</h2>
          <ChartsLineChart :series="comparisonSeries" :labels="monthLabels" :aria-label="$t('insights.compare.title')" />
          <ul class="compare-rows">
            <li v-for="row in comparison" :key="row.year">
              <span class="y">{{ row.year }}</span>
              <span>{{ $t('insights.metric.minutes', { count: row.totalMinutes }) }}</span>
              <span>{{ $t('insights.compare.artists', { count: row.uniqueArtists }) }}</span>
            </li>
          </ul>
        </section>

        <section class="subsection">
          <h2>{{ $t('insights.charts.byHour') }}</h2>
          <ChartsHourHistogram :points="yearly.hourHistogram" :aria-label="$t('insights.charts.byHour')" />
        </section>

        <section v-for="type in entityTypes" :key="type" class="subsection">
          <h2>{{ $t(`insights.top.${type}`) }}</h2>
          <InsightsTopEntityList
            v-if="fullLists[type].length"
            :entities="fullLists[type]"
            :metric="type === 'track' ? 'plays' : 'minutes'"
            show-cover
          />
          <p v-else class="empty">{{ $t('insights.empty') }}</p>
          <button
            v-if="hasMore[type]"
            type="button"
            filled="hollow"
            @click="loadMore(type)"
          >{{ $t('common.loadingMore') }}</button>
        </section>

        <section class="subsection">
          <h2>{{ $t('insights.reel.videoTitle') }}</h2>
          <p class="note">{{ $t('insights.reel.videoNote') }}</p>

          <video v-if="reel?.hasVideo" controls preload="metadata" :src="insights.reelVideoUrl(year)" class="reel-video" />

          <p v-if="reelStatus === 'queued' || reelStatus === 'rendering'" class="note">
            {{ $t(`insights.reel.status.${reelStatus}`) }}
          </p>
          <p v-else-if="reelStatus === 'failed'" class="error">
            {{ $t('insights.reel.status.failed') }}
            <span v-if="reel?.reelError" class="reason">{{ reel.reelError }}</span>
          </p>

          <button
            v-if="reelStatus !== 'queued' && reelStatus !== 'rendering'"
            type="button"
            filled="hollow"
            :disabled="requestingVideo"
            @click="requestVideo"
          >
            {{ reel?.hasVideo ? $t('insights.reel.rerender') : $t('insights.reel.render') }}
          </button>
        </section>

        <NuxtLink :to="`/insights/replay/${year}`" class="mix-link">{{ $t('insights.replay.openYear', { year }) }}</NuxtLink>
      </InsightsEnoughDataGate>

      <InsightsReelPlayer ref="reelPlayer" :slides="reel?.slides ?? []" />
    </template>
    <!-- DESIGN.md "Error messages": the year that did not load says so where it should have been -->
    <LoadError v-else :error="loadError" />
  </div>
</template>

<script lang="ts" setup>
import { downloadShareCard } from '~/composables/useShareCard';
import type { RankedEntity } from '~/components/insights/TopEntityList.vue';
import type { EntityType, HighlightReel, YearComparison } from '~/composables/useInsights';
import { onInsightsUpdated } from '~/composables/usePlayTracking';
import type { YearlyPhase } from '~/utils/yearlyInsights';

// The year-end package: the frozen snapshot if there is one, the live aggregates if not, plus the two
// shareable artefacts - the in-app reel and the optional downloadable MP4.
const year = Number(useRoute().params.year);
const insights = useInsights();

const entityTypes = ["track", "album", "artist", "playlist"] as const;
const monthLabels = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"];
const PAGE_SIZE = 25;

const yearly = ref<Awaited<ReturnType<typeof insights.yearly>> | null>(null);
const comparison = ref<YearComparison[]>([]);
const reel = ref<HighlightReel | null>(null);
const loadError = ref<unknown>(null);
const reelPlayer = ref<{ start: () => void } | null>(null);
const requestingVideo = ref(false);
const sharing = ref(false);

const fullLists = reactive<Record<EntityType, RankedEntity[]>>({ track: [], album: [], artist: [], playlist: [] });
const hasMore = reactive<Record<EntityType, boolean>>({ track: false, album: false, artist: false, playlist: false });
const pages = reactive<Record<EntityType, number>>({ track: 0, album: 0, artist: 0, playlist: 0 });

const phase = ref<YearlyPhase | null>(null);
const reelStatus = computed(() => reel.value?.reelStatus ?? "none");

const COMPARE_COLORS = ["#e0a666", "#4499cf", "#93c47d", "#cf44b8", "#cfc444"];
const comparisonSeries = computed(() => comparison.value.map((row, i) => ({
  name: String(row.year),
  color: COMPARE_COLORS[i % COMPARE_COLORS.length],
  points: row.monthlyMinutes,
  // everything except the year being viewed is drawn as context, not as the subject
  muted: row.year !== year
})));

function formatDate(ms: number | null): string {
  return ms ? new Date(ms).toLocaleDateString() : "";
}

async function loadMore(type: EntityType) {
  const page = pages[type] + 1;
  const result = await insights.top({ type, period: "year", year, page, limit: PAGE_SIZE });
  fullLists[type].push(...result.items);
  pages[type] = result.page;
  hasMore[type] = result.hasMore;
}

async function requestVideo() {
  requestingVideo.value = true;
  try {
    const result = await insights.requestReelVideo(year);
    if (reel.value) reel.value.reelStatus = result.reelStatus as HighlightReel["reelStatus"];
    // the render runs on the scheduler, so the page polls rather than waits
    pollReel();
  } catch (e) {
    // the button re-enables, and the person is told why it didn't start
    useToast().sendError($t('insights.title'), e);
  } finally {
    requestingVideo.value = false;
  }
}

let pollTimer: ReturnType<typeof setInterval> | null = null;

function pollReel() {
  if (pollTimer) return;
  pollTimer = setInterval(async () => {
    try {
      reel.value = await insights.reel(year);
    } catch {
      // transient; the next tick tries again
      return;
    }
    if (reel.value.reelStatus !== "queued" && reel.value.reelStatus !== "rendering") {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
    }
  }, 10_000);
}

function playReel() {
  reelPlayer.value?.start();
}

async function shareYear() {
  if (!yearly.value) return;
  sharing.value = true;

  try {
    await downloadShareCard({
      period: String(year),
      heading: $t('insights.share.heading'),
      listHeading: $t('insights.top.artist'),
      stats: [
        { label: $t('insights.stats.minutes'), value: yearly.value.totals.totalMinutes.toLocaleString() },
        { label: $t('insights.stats.artists'), value: String(yearly.value.totals.uniqueArtists) },
        { label: $t('insights.stats.tracks'), value: String(yearly.value.totals.uniqueTracks) },
        { label: $t('insights.stats.streak'), value: String(yearly.value.totals.longestStreakDays ?? 0) }
      ],
      list: yearly.value.top.artist.slice(0, 8).map((a) => ({ rank: a.rank, title: a.title ?? "?", subtitle: null })),
      footer: "Nafyn"
    }, `nafyn-${year}.png`);
  } catch (e) {
    useToast().sendError($t('insights.title'), e);
  } finally {
    sharing.value = false;
  }
}

// --- live updates ---
//
// Same reasoning as the insights hub: the current year keeps moving while you listen, and a page that only
// reads its numbers once shows stale ones for as long as it stays open. A past year is frozen and will
// simply refetch to the same values, which costs one request and keeps the code free of special cases.
const STATS_POLL_MS = 30_000;

let statsRefreshing = false;

async function refreshStats() {
  if (statsRefreshing) return;
  statsRefreshing = true;

  try {
    yearly.value = await insights.yearly(year);

    // Refetch exactly the pages already on screen and replace them, rather than resetting to page 1 -
    // otherwise a refresh yanks the list back to the top while someone is reading further down it.
    await Promise.all(entityTypes.map(async (type) => {
      const loadedPages = pages[type];
      if (loadedPages < 1) return;

      const results = await Promise.all(
        Array.from({ length: loadedPages }, (_, i) =>
          insights.top({ type, period: "year", year, page: i + 1, limit: PAGE_SIZE })
        )
      );

      fullLists[type] = results.flatMap((r) => r.items);
      hasMore[type] = results[results.length - 1]?.hasMore ?? false;
    }));
  } catch {
    // leave the numbers that are already on screen
  } finally {
    statsRefreshing = false;
  }
}

function onStatsVisibility() {
  if (document.visibilityState === "visible") void refreshStats();
}

let statsUnsubscribe: (() => void) | null = null;
let statsPollTimer: ReturnType<typeof setInterval> | null = null;

function reloadAfterUnlock() {
  // the countdown reached December 1st while the page was open: open the year for real
  window.location.reload();
}

onMounted(async () => {
  // what is offered depends on the viewer's own date, so it is decided here and not during SSR
  phase.value = yearlyPhase(year);
  if (phase.value === "hidden") {
    await navigateTo("/insights", { replace: true });
    return;
  }
  if (phase.value === "countdown") return;

  try {
    yearly.value = await insights.yearly(year);

    // the reel manifest only exists once the year has been snapshotted, so a 404 here is an ordinary state
    reel.value = await insights.reel(year).catch(() => null);
    if (reelStatus.value === "queued" || reelStatus.value === "rendering") pollReel();

    comparison.value = await insights.compare().catch(() => []);

    await Promise.all(entityTypes.map((type) => loadMore(type)));
  } catch (e) {
    // still go on to register the live updates below: a later refresh may well succeed
    loadError.value = e;
  }

  statsUnsubscribe = onInsightsUpdated(() => { void refreshStats(); });
  document.addEventListener("visibilitychange", onStatsVisibility);
  statsPollTimer = setInterval(() => {
    if (document.visibilityState === "visible") void refreshStats();
  }, STATS_POLL_MS);
});

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer);
  statsUnsubscribe?.();
  document.removeEventListener("visibilitychange", onStatsVisibility);
  if (statsPollTimer) clearInterval(statsPollTimer);
});
</script>

<style>
.year-package {
  max-width: 900px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.year-package .head {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 10px;
}

.year-package .kicker {
  font-size: 0.75em;
  color: #e0a666;
  text-transform: uppercase;
  letter-spacing: 0.08em;
}

.year-package h1 {
  font-family: var(--font-discy);
  font-size: 3.5em;
  line-height: 1;
}

.year-package .countdown-value {
  font-family: "Instrument-Serif";
  font-size: 1.6em;
  color: #fff;
}

.year-package .frozen {
  font-size: 0.7em;
  color: var(--tint-fg, #ffffffae);
}

.year-package .actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-top: 12px;
}

.year-package .subsection {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px 0;
  border-top: 1px solid #ffffff1a;
}

.year-package .subsection h2 { font-size: 0.9em; }

.year-package .tiles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}

.year-package .compare-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
  list-style: none;
  padding: 0;
  font-size: 0.75em;
  color: var(--tint-fg, #ffffffae);
}

.year-package .compare-rows li {
  display: flex;
  gap: 16px;
}

.year-package .compare-rows .y {
  font-family: var(--font-discy);
  color: #ffffffae;
  width: 50px;
}

/* the video is 9:16 (DESIGN.md "Sharing"): as tall as the screen allows, never wider than the page */
.year-package .reel-video {
  display: block;
  width: auto;
  max-width: 100%;
  height: min(80vh, 960px);
  aspect-ratio: 9 / 16;
  border-radius: 12px;
  background: #000;
}

.year-package .note { font-size: 0.75em; color: var(--tint-fg, #ffffffae); }
.year-package .error { font-size: 0.75em; color: var(--danger-text); }
.year-package .error .reason { display: block; margin-top: 4px; overflow-wrap: anywhere; }
.year-package .empty { font-size: 0.8em; color: var(--tint-fg, #ffffffae); }
.year-package .mix-link { font-size: 0.85em; margin-top: 10px; }

@media screen and (max-width: 800px) {
  .year-package h1 { font-size: 2.5em; }
  .year-package .actions button { flex: 1 0 100%; }
}
</style>
