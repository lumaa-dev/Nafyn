// the recommender's scheduled work, one tick a minute (server/plugins/recommendationJobs.ts):
//   - close attribution windows and learn from them (every tick)
//   - measure audio of a few new library files (every tick, bounded)
//   - refresh the mixes of one due user (every tick; a refresh can take minutes, MusicBrainz' bulk lane)
//   - the daily offline evaluation and gate
//   - retention: decision logs, stale catalogue cache (hourly)
import { createDeferral, isUserFacingBusy } from "../utils/activity";
import { finalizeDecisions, pruneDecisions } from "./recBandit";
import { analyzePendingMedia } from "./recAudio";
import { nextDueUser, refreshUserMixes } from "./recMixes";
import { runDailyEvaluation } from "./recOffline";
import { pruneExternalCache } from "../utils/listenbrainz";
import { getRecConfig } from "../utils/recConfig";

const AUDIO_PER_TICK = 6;
// the heavy parts (audio analysis, mix building, the daily evaluation) are CPU-bound and run on the same event loop
// as playback and requests: while music streams or a download runs they wait, at most an hour (60 ticks)
const heavyWork = createDeferral(60);
let lastRetention = 0;
let refreshing: Promise<unknown> | null = null;

export async function tickRecommendations(): Promise<void> {
    if (!getRecConfig().enabled) return;
    const finalized = await finalizeDecisions();
    if (finalized > 0) console.info(`[recommendations] learned from ${finalized} closed decisions`);

    // the cheap bookkeeping above always runs; the CPU-heavy work below only when nobody is waiting on the server
    // (audio analysis still creeps along with one file a tick, so a busy server's library does get measured)
    const mayRunHeavy = heavyWork.mayRun();
    await analyzePendingMedia(mayRunHeavy || !isUserFacingBusy() ? AUDIO_PER_TICK : 1);

    // a mix refresh runs in the background so it never holds the tick (and its finalization) for minutes
    if (!refreshing && mayRunHeavy) {
        const userId = await nextDueUser();
        if (userId) {
            refreshing = refreshUserMixes(userId)
                .then((r) => r && console.info(`[recommendations] mixes refreshed for a user: ${r.mixes} mixes, ${r.suggestions} suggestions, ${Math.round(r.elapsedMs / 1000)} s`))
                .catch((error) => console.error("[recommendations] mix refresh failed:", error))
                .finally(() => {
                    refreshing = null;
                });
        }
    }

    if (mayRunHeavy) await runDailyEvaluation();

    if (Date.now() - lastRetention > 3_600_000) {
        lastRetention = Date.now();
        const pruned = await pruneDecisions();
        if (pruned > 0) console.info(`[recommendations] removed ${pruned} expired ranking decisions`);
        await pruneExternalCache();
    }
}
