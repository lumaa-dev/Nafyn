// what the server is doing for people right now, so work nobody is waiting for can step aside.
//
// Nafyn is one Node process: a request, a music stream, a download and the background jobs (audio analysis, mix
// building, offline evaluation, reel rendering) all share its single event loop and CPU. The background work is
// CPU-bound TypeScript, and a 200 ms block of it is 200 ms in which a track being streamed or a library page being
// loaded stands still. So user-facing work is *counted* here, and the schedulers consult `isUserFacingBusy()`
// before starting heavy things.
import { setImmediate as nextTurn } from "node:timers/promises";

let streams = 0;
const probes = new Set<() => boolean>();

/** Marks one audio stream as open; call the returned function when it ends (idempotent). */
export function beginStream(): () => void {
    streams++;
    let ended = false;
    return () => {
        if (ended) return;
        ended = true;
        streams = Math.max(0, streams - 1);
    };
}

export function activeStreams(): number {
    return streams;
}

/** Registers another source of "somebody is waiting on the server" (the download queue registers itself). */
export function registerBusyProbe(probe: () => boolean): void {
    probes.add(probe);
}

/** Music is being streamed, or a download is in the pipeline. */
export function isUserFacingBusy(): boolean {
    if (streams > 0) return true;
    for (const probe of probes) if (probe()) return true;
    return false;
}

/** Lets the event loop run everything that is waiting (requests, socket writes, timers) before going on. */
export function yieldToEventLoop(): Promise<void> {
    return nextTurn();
}

/**
 * Decides, once per scheduler tick, whether a heavy background job may start: always when nobody is using the
 * server, and anyway after `maxDeferrals` ticks of being put off (a server that plays music all day must still
 * get its mixes built).
 */
export function createDeferral(maxDeferrals: number): { mayRun(): boolean } {
    let deferred = 0;
    return {
        mayRun() {
            if (!isUserFacingBusy() || deferred >= maxDeferrals) {
                deferred = 0;
                return true;
            }
            deferred++;
            return false;
        }
    };
}
