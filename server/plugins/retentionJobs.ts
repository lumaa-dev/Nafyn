// retention sweeps for the data stores that have no feature-level reason to grow forever
// (GDPR art. 5(1)(e), storage limitation).
//
// `recently_played` is the one that needed this: the shelf only ever displays the 20 most recent entries
// per user, but every row ever written stayed in the table - a per-account record of what was played and
// when, kept indefinitely, that nothing reads past the first 20. The insights store has its own sweep
// (server/core/insightsJobs.ts, "retention-prune"), so it is not touched here.
//
// Same in-process-interval rationale as the other schedulers: no queue, no Redis. Unlike the insights jobs
// there is no claim protocol, because both sweeps are plain idempotent deletes - two replicas running the
// same one at the same time just means the second finds nothing left to do.
//
// Nitro runs plugins in alphabetical filename order, so db.ts (which creates the tables) has always
// finished before this one starts.
import { pruneRecentlyPlayedOlderThan } from "~~/server/core/recentlyPlayed";
import { getSetting } from "~~/server/core/appSettings";
import { pruneNotifiedSubscriptions } from "~~/server/core/releaseSubscriptions";
import { pruneFinishedImports } from "~~/server/core/imports";
import { pruneSearchStore } from "~~/server/core/searchStore";
import { pruneInbox, INBOX_RETENTION_DAYS } from "~~/server/core/inbox";
import { sweepApnTokens } from "~~/server/utils/apn";
import { sweepCoverCache } from "~~/server/utils/coverArtCache";
import { sweepSeekableCache } from "~~/server/utils/seekableAudio";
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";

const TICK_INTERVAL_MS = 60 * 60 * 1000;

// six months. Well past any "recently" the shelf could mean, and it is capped at 20 displayed entries
// anyway. Overridable per install via the `retention.recentlyPlayedDays` app_settings row; 0 disables the
// sweep, which an operator should only do with a reason they can state.
const DEFAULT_RECENTLY_PLAYED_DAYS = 180;

async function recentlyPlayedRetentionDays(): Promise<number> {
    const raw = await getSetting("retention.recentlyPlayedDays");
    if (raw === null || raw === undefined || raw === "") return DEFAULT_RECENTLY_PLAYED_DAYS;

    const parsed = Number.parseInt(String(raw), 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_RECENTLY_PLAYED_DAYS;
}

// an Apple device the app hasn't re-registered from in this long is almost certainly gone; the app refreshes
// its tokens on every launch
const APN_DEVICE_STALE_DAYS = 180;
// a delivered release subscription stays listed (as "out now") in Settings -> Notifications for this long
const NOTIFIED_SUBSCRIPTION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

// the cached Cover Art Archive images (.data/art) are re-fetchable, so they are only ever capped, oldest first
const COVER_CACHE_MAX_BYTES = 500 * 1024 * 1024;

// the seekable copies the mobile apps stream (.data/stream) are rebuilt on demand
const STREAM_CACHE_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const STREAM_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// downloads are staged in .data/tmp and removed on every exit of the pipeline; a crash or kill mid-download is
// the one way a file is left there, and nothing else would ever look. Anything this old is not in use.
const TMP_DIR = join(process.cwd(), ".data", "tmp");
const TMP_MAX_AGE_MS = 60 * 60 * 1000;

async function sweepTmp(): Promise<number> {
    let names: string[];
    try {
        names = await readdir(TMP_DIR);
    } catch {
        return 0;
    }

    let removed = 0;
    for (const name of names) {
        const path = join(TMP_DIR, name);
        try {
            const info = await stat(path);
            if (info.isFile() && Date.now() - info.mtimeMs > TMP_MAX_AGE_MS) {
                await rm(path, { force: true });
                removed++;
            }
        } catch {
            // gone already
        }
    }
    return removed;
}

async function tick(): Promise<void> {
    const removed = await pruneRecentlyPlayedOlderThan(await recentlyPlayedRetentionDays());
    if (removed > 0) console.info(`[retention] removed ${removed} stale recently-played rows`);

    // push tokens of logins that no longer exist, devices long gone, update tokens of finished activities
    await sweepApnTokens(APN_DEVICE_STALE_DAYS);
    const subscriptions = await pruneNotifiedSubscriptions(NOTIFIED_SUBSCRIPTION_RETENTION_MS);
    if (subscriptions > 0) console.info(`[retention] removed ${subscriptions} delivered release subscriptions`);
    // a finished playlist import is only a report of how it went; IMPORT_RETENTION_DAYS (30) is plenty to read it
    const imports = await pruneFinishedImports();
    if (imports > 0) console.info(`[retention] removed ${imports} finished playlist imports`);

    // notifications inbox: six months is far past anything anyone scrolls back to
    const notifications = await pruneInbox(INBOX_RETENTION_DAYS);
    if (notifications > 0) console.info(`[retention] removed ${notifications} old notifications`);

    // stored searches and indexed catalogue entries nobody has come back to; all of it is re-fetchable
    const searches = await pruneSearchStore();
    if (searches > 0) console.info(`[retention] removed ${searches} old search cache rows`);

    const tmpFiles = await sweepTmp();
    if (tmpFiles > 0) console.info(`[retention] removed ${tmpFiles} abandoned download temp files`);
    const covers = await sweepCoverCache(COVER_CACHE_MAX_BYTES);
    if (covers > 0) console.info(`[retention] evicted ${covers} cached covers`);
    const copies = await sweepSeekableCache(STREAM_CACHE_MAX_BYTES, STREAM_CACHE_MAX_AGE_MS);
    if (copies > 0) console.info(`[retention] evicted ${copies} seekable stream copies`);
}

export default defineNitroPlugin(() => {
    // `nuxt build` boots the server bundle to prerender @nuxt/content's dump: no database, no timers, no logs there
    // (it used to migrate whatever MySQL .env pointed at, and the open pool kept the build from ever exiting)
    if (import.meta.prerender) return;
    if (process.env.NAFYN_RETENTION_SCHEDULER === "false") {
        console.info("[retention] scheduler disabled by NAFYN_RETENTION_SCHEDULER=false");
        return;
    }

    let ticking = false;

    const run = async () => {
        if (ticking) return;
        ticking = true;

        try {
            await tick();
        } catch (error) {
            console.error("[retention] scheduler tick failed:", error);
        } finally {
            ticking = false;
        }
    };

    // one pass shortly after boot, so an install that is restarted more often than the interval still
    // prunes; the tables are small enough that this costs nothing at startup
    const initial = setTimeout(run, 30_000);
    initial.unref?.();

    const timer = setInterval(run, TICK_INTERVAL_MS);
    timer.unref?.();
});
