// Discord Rich Presence over the server's own life (server/core/discordPresence.ts): what a crash left on people's
// Discord accounts is taken away at the next start, what is shown is taken away before the server stops.
import { clearLeftoverPresences, hideAllPresences } from "~~/server/core/discordPresence";

// a stopping container is killed after about ten seconds
const STOP_BUDGET_MS = 3000;

export default defineNitroPlugin((nitroApp) => {
    // `nuxt build` boots the server bundle to prerender @nuxt/content's dump: no database, no timers, no logs there
    if (import.meta.prerender) return;

    // a little after boot, like the schedulers: a device that is still playing has reconnected by then
    const timer = setTimeout(() => {
        clearLeftoverPresences().catch((error) => console.error("[discord] could not clear leftover presences:", error));
    }, 15_000);
    timer.unref?.();

    let stopped: Promise<unknown> | null = null;
    const stop = () => stopped ??= Promise.race([
        hideAllPresences(),
        new Promise((resolve) => setTimeout(resolve, STOP_BUDGET_MS))
    ]);
    // Nitro calls `close` last, once every open request ended - which a song being streamed can hold up for longer than
    // the container has. So the work starts with the signal, and `close` only waits for it.
    nitroApp.hooks.hook("close", async () => { await stop(); });
    if (!import.meta.dev) for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, stop);
});
