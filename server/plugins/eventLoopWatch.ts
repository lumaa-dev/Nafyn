// tells the operator when the server stops answering: Nafyn is one Node process, and anything CPU-bound that runs
// for a while (a mix being built, a reel frame, a big JSON response) holds up every request and every audio
// stream until it is done. A timer that should fire every 250 ms and fires 1000 ms late says exactly that, and the
// log line says when, so it can be matched against what the scheduler logs ("[recommendations] ...", "[insights] ...").
// NAFYN_LOOP_WATCH=false turns it off.
const INTERVAL_MS = 250;
const WARN_AFTER_MS = 500;
const LOG_EVERY_MS = 30_000;

export default defineNitroPlugin(() => {
    if (import.meta.prerender || process.env.NAFYN_LOOP_WATCH === "false") return;

    let expected = performance.now() + INTERVAL_MS;
    let worst = 0;
    let blocks = 0;
    let lastLog = 0;

    const timer = setInterval(() => {
        const now = performance.now();
        const late = now - expected;
        expected = now + INTERVAL_MS;

        if (late > WARN_AFTER_MS) {
            blocks++;
            worst = Math.max(worst, late);
            if (now - lastLog > LOG_EVERY_MS) {
                lastLog = now;
                console.warn(`[perf] the event loop was blocked for ${Math.round(late)} ms (${blocks} block${blocks === 1 ? "" : "s"} since the last report, the longest ${Math.round(worst)} ms)`);
                blocks = 0;
                worst = 0;
            }
        }
    }, INTERVAL_MS);
    timer.unref?.();
});
