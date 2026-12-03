<template>
  <div class="insights">
    <nav class="insights-nav" :aria-label="$t('insights.title')">
      <h2>{{ $t('insights.title') }}</h2>

      <!-- the year whose months are listed below; picking one only repopulates the list -->
      <div v-if="now && years.length > 1" class="year-switch" role="group" :aria-label="$t('insights.picker.year')">
        <button
          v-for="y in years"
          :key="y"
          type="button"
          :class="{ active: y === browsingYear }"
          :aria-pressed="y === browsingYear"
          @click="browsingYear = y"
        >{{ y }}</button>
      </div>

      <button
        v-for="m in (now ? visibleMonths : [])"
        :key="m.id"
        type="button"
        :class="{ active: period.kind === 'month' && period.id === m.id }"
        :aria-current="period.kind === 'month' && period.id === m.id ? 'true' : undefined"
        @click="selectMonth(m.id)"
      >
        {{ m.label }}
      </button>
      <button
        v-if="now && showsYearEntry"
        type="button"
        :class="{ active: period.kind === 'year' && period.year === browsingYear }"
        :aria-current="period.kind === 'year' && period.year === browsingYear ? 'true' : undefined"
        @click="selectYear(browsingYear)"
      >
        {{ browsingYear }}
      </button>
      <NuxtLink to="/insights/replay/current" class="mix-link">{{ $t('insights.replay.link') }}</NuxtLink>
    </nav>

    <section class="insights-content">
      <p v-if="!historyEnabled" class="notice">
        {{ $t('insights.disabled.body') }}
        <NuxtLink to="/settings">{{ $t('insights.disabled.link') }}</NuxtLink>
      </p>

      <!-- MONTHLY -->
      <div v-else-if="period.kind === 'month'" class="panel" :class="{ loading }" :aria-busy="loading">
        <h1>{{ $t('insights.monthly.title') }}</h1>
        <p v-if="monthly" class="period">{{ monthly.month }}</p>

        <template v-if="monthly">
          <div class="tiles">
            <InsightsStatTile
              :label="$t('insights.stats.minutes')"
              :value="monthly.totals.totalMinutes.toLocaleString()"
              :delta="delta(monthly.totals.totalMinutes, monthly.previousTotals.totalMinutes)"
              :spark="monthly.series.map(p => p.minutes)"
            />
            <InsightsStatTile :label="$t('insights.stats.plays')" :value="String(monthly.totals.totalPlays)" />
            <InsightsStatTile :label="$t('insights.stats.streak')" :value="String(monthly.totals.longestStreakDays ?? 0)" />
          </div>

          <InsightsEnoughDataGate :gate="monthly.gate">
            <section v-for="type in entityTypes" :key="type" class="subsection">
              <h2>{{ $t(`insights.top.${type}`) }}</h2>
              <InsightsTopEntityList
                v-if="monthly.top[type].length"
                :entities="monthly.top[type].slice(0, 5)"
                :metric="type === 'track' ? 'plays' : 'minutes'"
                show-cover
              />
              <p v-else class="empty">{{ $t('insights.empty') }}</p>
            </section>

            <section class="subsection">
              <h2>{{ $t('insights.charts.byHour') }}</h2>
              <ChartsHourHistogram :points="monthly.hourHistogram" :aria-label="$t('insights.charts.byHour')" />
            </section>

            <button type="button" filled="hollow" :disabled="sharing" @click="shareMonth">
              {{ $t('insights.share.card') }}
            </button>
          </InsightsEnoughDataGate>
        </template>
      </div>

      <!-- YEARLY: a year still being listened to only counts down to December 1st -->
      <div v-else-if="period.kind === 'year' && phase === 'countdown'" class="panel countdown-panel">
        <h1>{{ $t('insights.yearly.title') }}</h1>
        <p class="period">{{ period.year }}</p>
        <p class="notice">{{ $t('insights.yearly.countdown', { year: period.year }) }}</p>
        <p class="countdown-value"><ReleaseCountdown :date="yearlyUnlockDay(period.year)" @released="phaseTick++" /></p>
      </div>

      <div v-else class="panel" :class="{ loading }" :aria-busy="loading">
        <h1>{{ $t('insights.yearly.title') }}</h1>

        <template v-if="yearly">
          <div class="tiles">
            <InsightsStatTile
              :label="$t('insights.stats.minutes')"
              :value="yearly.totals.totalMinutes.toLocaleString()"
              :spark="yearly.monthlyMinutes"
            />
            <InsightsStatTile :label="$t('insights.stats.tracks')" :value="String(yearly.totals.uniqueTracks)" />
            <InsightsStatTile :label="$t('insights.stats.artists')" :value="String(yearly.totals.uniqueArtists)" />
            <InsightsStatTile :label="$t('insights.stats.albums')" :value="String(yearly.totals.uniqueAlbums)" />
            <InsightsStatTile :label="$t('insights.stats.streak')" :value="String(yearly.totals.longestStreakDays ?? 0)" />
          </div>

          <InsightsEnoughDataGate :gate="yearly.gate">
            <section class="subsection">
              <h2>{{ $t('insights.charts.byMonth') }}</h2>
              <ChartsLineChart
                :series="[{ name: String(yearly.year), color: '#e0a666', points: yearly.monthlyMinutes }]"
                :labels="monthLabels"
                :aria-label="$t('insights.charts.byMonth')"
              />
            </section>

            <section class="subsection">
              <h2>{{ $t('insights.charts.share') }}</h2>
              <ChartsDonutChart
                :slices="yearly.top.artist.slice(0, 8).map(a => ({ label: a.title ?? '?', value: a.minutes }))"
                :center-value="yearly.totals.totalMinutes.toLocaleString()"
                :center-label="$t('insights.stats.minutes')"
              />
            </section>

            <section v-for="type in entityTypes" :key="type" class="subsection">
              <h2>{{ $t(`insights.top.${type}`) }}</h2>
              <InsightsTopEntityList
                v-if="yearly.top[type].length"
                :entities="yearly.top[type].slice(0, 10)"
                :metric="type === 'track' ? 'plays' : 'minutes'"
                show-cover
              />
              <p v-else class="empty">{{ $t('insights.empty') }}</p>
            </section>

            <NuxtLink :to="`/insights/${yearly.year}`" class="package-link">
              {{ $t('insights.yearly.openPackage', { year: yearly.year }) }}
            </NuxtLink>
          </InsightsEnoughDataGate>
        </template>
      </div>

      <!-- DESIGN.md "Error messages": the panel that did not load says so where its numbers should be -->
      <LoadError v-if="historyEnabled" :error="loadError" />
    </section>
  </div>
</template>

<script lang="ts" setup>
import { syncHistorySetting, useHistoryEnabled, onInsightsUpdated } from '~/composables/usePlayTracking';
import { downloadShareCard } from '~/composables/useShareCard';

// The insights hub: one period picked at a time, a month or a whole year (the shape of the iOS and Android
// screens). The picker lists the months of the year being browsed - none that haven't started yet - plus the
// year itself, which stays out of reach until December 1st (from November 1st it only counts down to it,
// see app/utils/yearlyInsights.ts).
type Period = { kind: "month", id: string } | { kind: "year", year: number };

const entityTypes = ["track", "album", "artist", "playlist"] as const;

const insights = useInsights();
const historyEnabled = useHistoryEnabled();
const { locale } = useI18n();

// the viewer's clock, read once mounted (and every minute after): what is offered depends on the viewer's own
// date and zone, which an SSR'd page cannot know, so none of it is rendered on the server
const now = ref<Date | null>(null);
const phaseTick = ref(0);
const today = computed(() => { void phaseTick.value; return now.value ?? new Date(); });

const period = ref<Period>({ kind: "month", id: monthIdentifier(new Date()) });
const browsingYear = ref<number>(new Date().getFullYear());
const knownYears = ref<number[]>([]);

const monthly = ref<Awaited<ReturnType<typeof insights.monthly>> | null>(null);
const yearly = ref<Awaited<ReturnType<typeof insights.yearly>> | null>(null);
const sharing = ref(false);
const loading = ref(false);
const loadError = ref<unknown>(null);

const phase = computed(() => period.value.kind === "year" ? yearlyPhase(period.value.year, today.value) : "open");
const showsYearEntry = computed(() => yearlyPhase(browsingYear.value, today.value) !== "hidden");

const years = computed(() => {
  const set = new Set<number>([...knownYears.value, today.value.getFullYear()]);
  return [...set].sort((a, b) => b - a);
});

const monthLabels = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"];

// the months of `browsingYear` that have started, January first
const visibleMonths = computed(() => {
  const latest = monthIdentifier(today.value);
  const out: { id: string, label: string }[] = [];
  for (let m = 1; m <= 12; m++) {
    const id = `${String(browsingYear.value).padStart(4, "0")}-${String(m).padStart(2, "0")}`;
    if (id > latest) break;
    out.push({ id, label: new Date(browsingYear.value, m - 1, 1).toLocaleDateString(locale.value, { month: "long" }) });
  }
  return out;
});

function selectMonth(id: string) {
  period.value = { kind: "month", id };
}

function selectYear(year: number) {
  period.value = { kind: "year", year };
}

// browsing another year moves the selection with it, so the panel never shows a period the picker no longer lists
watch(browsingYear, (year) => {
  const current = period.value;
  if (current.kind === "year") {
    if (current.year !== year) selectYear(year);
    return;
  }
  const month = current.id.slice(5);
  const id = `${String(year).padStart(4, "0")}-${month}`;
  selectMonth(id > monthIdentifier(today.value) ? monthIdentifier(today.value) : id);
});

/** percentage change, or null when there is no previous period to compare against */
function delta(current: number, previous: number): number | null {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 100);
}

/** loads what `target` shows; a late answer for a period no longer selected is dropped */
async function load(target: Period) {
  const stillSelected = () => JSON.stringify(period.value) === JSON.stringify(target);
  loading.value = true;
  try {
    if (target.kind === "month") {
      const result = await insights.monthly(target.id);
      if (stillSelected()) monthly.value = result;
    } else if (yearlyPhase(target.year, today.value) === "open") {
      const result = await insights.yearly(target.year);
      if (stillSelected()) {
        yearly.value = result;
        knownYears.value = result.availableYears;
      }
    }
    if (stillSelected()) loadError.value = null;
  } finally {
    if (stillSelected()) loading.value = false;
  }
}

async function shareMonth() {
  if (!monthly.value) return;
  sharing.value = true;

  try {
    await downloadShareCard({
      period: monthly.value.month,
      heading: $t('insights.share.heading'),
      listHeading: $t('insights.top.track'),
      stats: [
        { label: $t('insights.stats.minutes'), value: monthly.value.totals.totalMinutes.toLocaleString() },
        { label: $t('insights.stats.plays'), value: String(monthly.value.totals.totalPlays) },
        { label: $t('insights.stats.artists'), value: String(monthly.value.totals.uniqueArtists) },
        { label: $t('insights.stats.tracks'), value: String(monthly.value.totals.uniqueTracks) }
      ],
      list: monthly.value.top.track.slice(0, 8).map((t) => ({
        rank: t.rank,
        title: t.title ?? "?",
        subtitle: t.subtitle
      })),
      footer: "Nafyn"
    }, `nafyn-${monthly.value.month}.png`);
  } catch (e) {
    useToast().sendError($t('insights.title'), e);
  } finally {
    sharing.value = false;
  }
}

watch(period, async (target) => {
  loadError.value = null;
  try {
    await load(target);
  } catch (e) {
    loadError.value = e;
    loading.value = false;
  }
});

// --- live updates ---
//
// Without this the page is a snapshot of whenever it was opened: you finish a track, the server records and
// aggregates it, and the screen in front of you still says zero. Three triggers, because they cover
// different things going stale:
//
//   1. a flush landed in this tab   - the common case, and the only one that is genuinely instant
//   2. the tab became visible again - you listened elsewhere, or in a background tab
//   3. a slow poll                  - another device, or a Subsonic client, played something
//
// Only the period you are actually looking at is refetched.
const POLL_MS = 30_000;

let refreshing = false;

async function refreshActive() {
  if (!historyEnabled.value || refreshing) return;
  refreshing = true;

  try {
    // the period on screen is kept, rather than snapping back to the current one
    await load(period.value);
    loadError.value = null;
  } catch {
    // a failed refresh leaves the previous numbers on screen, which is better than blanking them
  } finally {
    refreshing = false;
  }
}

function onVisibilityChange() {
  if (document.visibilityState === "visible") void refreshActive();
}

let unsubscribe: (() => void) | null = null;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let clockTimer: ReturnType<typeof setInterval> | null = null;

onMounted(async () => {
  now.value = new Date();
  clockTimer = setInterval(() => { now.value = new Date(); phaseTick.value++; }, 60_000);

  try {
    const enabled = await syncHistorySetting();
    if (enabled) {
      await load(period.value);
      // the years that have any data, for the picker; one request, and only when the first one did not bring them
      if (knownYears.value.length === 0) {
        const past = await insights.yearly(today.value.getFullYear() - 1).catch(() => null);
        if (past) knownYears.value = past.availableYears;
      }
    }
  } catch (e) {
    loadError.value = e;
    loading.value = false;
  }

  unsubscribe = onInsightsUpdated(() => { void refreshActive(); });
  document.addEventListener("visibilitychange", onVisibilityChange);
  pollTimer = setInterval(() => {
    // no point polling a tab nobody is looking at
    if (document.visibilityState === "visible") void refreshActive();
  }, POLL_MS);
});

onUnmounted(() => {
  unsubscribe?.();
  document.removeEventListener("visibilitychange", onVisibilityChange);
  if (pollTimer) clearInterval(pollTimer);
  if (clockTimer) clearInterval(clockTimer);
});
</script>

<style>
/* the nav (220px) + gap + content (560px at most) is narrower than the 900px box `div.view` centres: centre the
   group inside it too, or the page sits off to the left */
.insights {
  display: flex;
  gap: 60px;
  align-items: flex-start;
  justify-content: center;
  max-width: 900px;
}

.insights-nav {
  position: sticky;
  top: calc(15vh - 10px);
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 220px;
  flex-shrink: 0;
}

.insights-nav h2 {
  font-size: 1em;
  margin-bottom: 10px;
}

.insights-nav button {
  background: none;
  border: none;
  color: #ffffffae;
  text-align: left;
  font-family: "Instrument-Serif";
  font-size: 0.75em;
  padding: 8px 16px;
  border-radius: 250px;
}

.insights-nav button.active {
  background: #ffffffae;
  color: #000;
}

.insights-nav .mix-link {
  font-size: 0.75em;
  padding: 8px 16px;
}

.insights-content {
  flex: 1;
  max-width: 560px;
  min-width: 0;
}

.insights .panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.insights .period {
  font-family: var(--font-discy);
  font-size: 0.75em;
  color: var(--tint-fg, #ffffffae);
  margin-top: -12px;
}

.insights .panel.loading {
  opacity: 0.4;
  transition: opacity 0.2s ease-out;
}

.insights .countdown-value {
  font-family: "Instrument-Serif";
  font-size: 1.6em;
  color: #fff;
}

.insights .tiles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 10px;
}

.insights .subsection {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px 0;
  border-top: 1px solid #ffffff1a;
}

.insights .subsection h2 {
  font-size: 0.9em;
}

.insights .empty,
.insights .notice {
  font-size: 0.8em;
  color: var(--tint-fg, #ffffffae);
}

.insights .year-switch {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.insights .year-switch button {
  background: none;
  border: 1px solid #ffffff1a;
  color: #ffffffae;
  font-family: var(--font-discy);
  font-size: 0.7em;
  padding: 4px 12px;
  border-radius: 250px;
}

.insights .year-switch button.active {
  background: #e0a666;
  border-color: #e0a666;
  color: #000;
}

.insights .package-link {
  font-size: 0.85em;
  margin-top: 8px;
}

@media screen and (max-width: 800px) {
  .insights {
    flex-direction: column;
    align-items: stretch;
    gap: 30px;
  }

  .insights-nav {
    position: static;
    flex-direction: row;
    flex-wrap: nowrap;
    width: 100%;
    overflow-x: auto;
    padding-bottom: 4px;
    -webkit-overflow-scrolling: touch;
    align-items: center;
  }

  /* the Header is taller here and its gradient covers the top of the page: leave room so the nav is never blocked */
  .insights-nav {
    margin-top: 1.4em;
    padding-block: 0.6em 4px;
  }

  .insights-nav h2 { display: none; }
  .insights-nav button { flex-shrink: 0; }
  .insights-nav .mix-link { flex-shrink: 0; white-space: nowrap; }

  .insights-content {
    width: 100%;
    max-width: 100%;
  }
}
</style>
