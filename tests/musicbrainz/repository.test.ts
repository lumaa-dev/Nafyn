import { describe, expect, test } from "bun:test";
import {
    MusicBrainzError, MusicBrainzRepository, withMusicBrainzContext,
    type Transport, type TransportResponse
} from "../../server/utils/musicbrainzRepository";

// `sleep` records the wait. With `realTime: false` it does not move the clock, which is what a burst of
// concurrent callers looks like to the limiter: everyone arrives at the same instant.
function harness(responses: Array<TransportResponse | Error>, options: Partial<ConstructorParameters<typeof MusicBrainzRepository>[0]> = {}, realTime = true) {
    let clock = 0;
    const urls: string[] = [];
    const sleeps: number[] = [];
    let next = 0;
    const transport: Transport = async (url) => {
        urls.push(url);
        const response = responses[Math.min(next++, responses.length - 1)]!;
        if (response instanceof Error) throw response;
        return response;
    };
    const repo = new MusicBrainzRepository({
        userAgent: "test/1.0 ( test@example.com )",
        transport,
        now: () => clock,
        sleep: async (ms) => { sleeps.push(ms); if (realTime) clock += ms; },
        burst: 1, // strict spacing unless a test asks for a burst
        ...options
    });
    return { repo, urls, sleeps, advance: (ms: number) => { clock += ms; }, get clock() { return clock; } };
}

const ok = (body: unknown = { ok: true }): TransportResponse => ({ status: 200, body });
const busy = (): TransportResponse => ({ status: 503, body: { error: "The MusicBrainz web server is currently busy." } });

describe("MusicBrainzRepository", () => {
    test("one global limiter spaces requests", async () => {
        const h = harness([ok()], { minIntervalMs: 1000 }, false);
        await Promise.all([h.repo.request("/a"), h.repo.request("/b"), h.repo.request("/c")]);
        expect(h.sleeps).toEqual([1000, 2000]);
        expect(h.urls).toHaveLength(3);
    });

    test("after a quiet spell a burst leaves at once, then the average spacing holds", async () => {
        const h = harness([ok()], { minIntervalMs: 1000, burst: 3 }, false);
        await Promise.all(["/a", "/b", "/c", "/d", "/e"].map((path) => h.repo.request(path)));
        // the first three go straight out; the 4th and 5th wait for the average rate to catch up
        expect(h.sleeps).toEqual([1000, 2000]);
        expect(h.urls).toHaveLength(5);
    });

    test("the request URL is stable (sorted params, json format) and carries the query", async () => {
        const h = harness([ok()]);
        await h.repo.request("/release-group", { query: 'artist:"x"', limit: 5 });
        expect(h.urls[0]).toBe("https://musicbrainz.org/ws/2/release-group?fmt=json&limit=5&query=artist%3A%22x%22");
    });

    test("a descriptive User-Agent is sent", async () => {
        let seen = "";
        const repo = new MusicBrainzRepository({ userAgent: "Nafyn/1 ( me@x.org )", transport: async (_url, init) => { seen = init.userAgent; return ok(); }, minIntervalMs: 0 });
        await repo.request("/x");
        expect(seen).toBe("Nafyn/1 ( me@x.org )");
    });

    test("retries 503 with exponential backoff, then succeeds", async () => {
        const h = harness([busy(), busy(), ok({ done: true })], { minIntervalMs: 0, retryBaseMs: 1000 });
        expect(await h.repo.request("/x")).toEqual({ done: true });
        expect(h.urls).toHaveLength(3);
        expect(h.sleeps).toEqual([1000, 2000]);
    });

    test("honours Retry-After when it is longer than the backoff", async () => {
        const h = harness([{ status: 429, retryAfter: 7, body: { error: "slow down" } }, ok()], { minIntervalMs: 0, retryBaseMs: 1000 });
        await h.repo.request("/x");
        expect(h.sleeps).toEqual([7000]);
    });

    test("a 503 of the allowance everybody shares is retried at a steady pace and holds nobody back", async () => {
        const shared: TransportResponse = { ...busy(), retryAfter: 1, sharedLimit: true };
        const h = harness([shared, shared, shared, shared, ok({ done: true })], { minIntervalMs: 1000, retryBaseMs: 1000 });
        expect(await h.repo.request("/x")).toEqual({ done: true });
        expect(h.sleeps).toEqual([1000, 1000, 1000, 1000]);
    });

    test("an expired lookup is answered at once and refreshed in the background; a search is not", async () => {
        const h = harness([ok({ v: 1 }), ok({ v: 2 }), ok({ v: 3 }), ok({ v: 4 })], { minIntervalMs: 0, lookupTtlMs: 1000, lookupStaleMs: 10_000, searchTtlMs: 1000 });
        const lookup = () => h.repo.lookup("artist", "x") as Promise<unknown>;
        expect(await lookup()).toEqual({ v: 1 });
        h.advance(2000);
        expect(await lookup()).toEqual({ v: 1 });
        await Bun.sleep(0);
        expect(await lookup()).toEqual({ v: 2 });
        expect(h.urls).toHaveLength(2);
        h.advance(20_000);
        expect(await lookup()).toEqual({ v: 3 });

        await h.repo.request("/s");
        h.advance(2000);
        await h.repo.request("/s");
        expect(h.urls).toHaveLength(5);
    });

    test("network errors are retried, 404 and 400 are not", async () => {
        const net = harness([new Error("socket hang up"), ok()], { minIntervalMs: 0 });
        await net.repo.request("/x");
        expect(net.urls).toHaveLength(2);

        const missing = harness([{ status: 404, body: { error: "Not Found" } }], { minIntervalMs: 0 });
        await expect(missing.repo.request("/recording/x")).rejects.toMatchObject({ name: "MusicBrainzError", status: 404 });
        expect(missing.urls).toHaveLength(1);

        const invalid = harness([{ status: 400, body: { error: "Invalid mbid." } }], { minIntervalMs: 0 });
        await expect(invalid.repo.request("/recording/x")).rejects.toMatchObject({ status: 400 });
    });

    test("a busy MusicBrainz is waited out for the lane's whole budget, then reported as a 503", async () => {
        const h = harness([busy()], { minIntervalMs: 0, maxRetries: 0, retryBaseMs: 1000, maxRetryDelayMs: 4000, maxBusyWaitMs: 20_000 });
        await expect(h.repo.request("/x")).rejects.toMatchObject({ status: 503 });
        // pauses 1 + 2 + 4 + 4 + 4 + 4 = 19 s; the next 4 s pause would pass the 20 s budget
        expect(h.urls).toHaveLength(7);
        expect(h.clock).toBeLessThanOrEqual(20_000);
    });

    test("busy answers do not use up the retries of a request that keeps failing outright", async () => {
        const failing = harness([new Error("socket hang up")], { minIntervalMs: 0, maxRetries: 2, retryBaseMs: 100 });
        await expect(failing.repo.request("/x")).rejects.toMatchObject({ status: 503 });
        expect(failing.urls).toHaveLength(3);

        const h = harness([busy(), busy(), busy(), busy(), busy(), ok({ done: true })], { minIntervalMs: 0, maxRetries: 1, retryBaseMs: 100 });
        expect(await h.repo.request("/x")).toEqual({ done: true });
        expect(h.urls).toHaveLength(6);
    });

    test("the bulk lane waits a busy MusicBrainz out far longer than the interactive one", async () => {
        const options = { minIntervalMs: 0, maxRetries: 0, retryBaseMs: 1000, maxRetryDelayMs: 10_000, maxBusyWaitMs: 5000, maxBulkBusyWaitMs: 120_000 };
        const interactive = harness([busy(), busy(), busy(), busy(), busy(), busy(), busy(), busy(), ok()], options);
        await expect(interactive.repo.request("/x")).rejects.toMatchObject({ status: 503 });
        const bulk = harness([busy(), busy(), busy(), busy(), busy(), busy(), busy(), busy(), ok({ done: true })], options);
        expect(await withMusicBrainzContext({ lane: "bulk", key: "k" }, () => bulk.repo.request("/x"))).toEqual({ done: true });
    });

    test("responses are cached for the TTL, per URL", async () => {
        const h = harness([ok({ n: 1 }), ok({ n: 2 })], { minIntervalMs: 0, searchTtlMs: 1000 });
        expect(await h.repo.request("/x", { query: "a" })).toEqual({ n: 1 });
        expect(await h.repo.request("/x", { query: "a" })).toEqual({ n: 1 });
        expect(h.urls).toHaveLength(1);
        h.advance(1500);
        expect(await h.repo.request("/x", { query: "a" })).toEqual({ n: 2 });
        expect(await h.repo.request("/x", { query: "b" })).toEqual({ n: 2 });
    });

    test("callers get their own copy of a cached response", async () => {
        const h = harness([ok({ list: [1] })], { minIntervalMs: 0 });
        const first = await h.repo.request<{ list: number[] }>("/x");
        first.list.push(99);
        expect(await h.repo.request("/x")).toEqual({ list: [1] });
    });

    test("identical in-flight requests share one HTTP call", async () => {
        const h = harness([ok()], { minIntervalMs: 0 });
        await Promise.all([h.repo.request("/x"), h.repo.request("/x"), h.repo.request("/x")]);
        expect(h.urls).toHaveLength(1);
    });

    test("a 404 is cached negatively", async () => {
        const h = harness([{ status: 404, body: { error: "Not Found" } }], { minIntervalMs: 0 });
        await expect(h.repo.request("/recording/z")).rejects.toBeInstanceOf(MusicBrainzError);
        await expect(h.repo.request("/recording/z")).rejects.toMatchObject({ status: 404 });
        expect(h.urls).toHaveLength(1);
    });

    test("circuit breaker: opens after consecutive failures; callers wait for the cooldown instead of failing", async () => {
        const down = new Error("connect ECONNREFUSED");
        const h = harness([down, down, down, ok({ back: true })], { minIntervalMs: 0, maxRetries: 0, breakerThreshold: 3, breakerCooldownMs: 30_000, maxBusyWaitMs: 50_000 });
        for (let i = 0; i < 3; i++) await expect(h.repo.request(`/x${i}`)).rejects.toMatchObject({ status: 503 });
        expect(h.urls).toHaveLength(3);

        // open: no HTTP call before the cooldown is over, then the request goes through
        const before = h.clock;
        expect(await h.repo.request("/y")).toEqual({ back: true });
        expect(h.urls).toHaveLength(4);
        expect(h.clock - before).toBeGreaterThanOrEqual(30_000);

        // a cooldown longer than the caller's budget is still reported at once
        const short = harness([down], { minIntervalMs: 0, maxRetries: 0, breakerThreshold: 1, breakerCooldownMs: 60_000, maxBusyWaitMs: 10_000 });
        await expect(short.repo.request("/a")).rejects.toBeDefined();
        await expect(short.repo.request("/b")).rejects.toMatchObject({ status: 503, message: expect.stringContaining("circuit") });
        expect(short.urls).toHaveLength(1);

        const recovered = harness([down, ok()], { minIntervalMs: 0, maxRetries: 0, breakerThreshold: 1, breakerCooldownMs: 1000 });
        await expect(recovered.repo.request("/a")).rejects.toBeDefined();
        recovered.advance(1500);
        expect(await recovered.repo.request("/b")).toEqual({ ok: true });
        expect(await recovered.repo.request("/c")).toEqual({ ok: true });
    });

    test("a request that would wait too long for its turn is refused", async () => {
        const h = harness([ok()], { minIntervalMs: 1000, maxQueueWaitMs: 2500 }, false);
        const results = await Promise.allSettled([1, 2, 3, 4, 5].map((n) => h.repo.request(`/x${n}`)));
        expect(results.filter((r) => r.status === "rejected")).toHaveLength(2);
    });

    test("lookup/browse/search keep the musicbrainz-api call shapes callers use", async () => {
        const h = harness([ok({ id: "1" })], { minIntervalMs: 0 });
        await h.repo.lookup("recording", "abc", ["artist-credits", "releases"]);
        await h.repo.browse("release", { "release-group": "def" }, ["media"]);
        await h.repo.search("recording", { query: "isrc:X", limit: 1 });
        expect(h.urls).toEqual([
            "https://musicbrainz.org/ws/2/recording/abc?fmt=json&inc=artist-credits%20releases",
            "https://musicbrainz.org/ws/2/release?fmt=json&inc=media&release-group=def",
            "https://musicbrainz.org/ws/2/recording?fmt=json&limit=1&query=isrc%3AX"
        ]);
    });

    test("interactive requests go before queued bulk ones", async () => {
        const h = harness([ok()], { minIntervalMs: 1000 }, false);
        const first = h.repo.request("/first");
        const bulk = [1, 2, 3].map((n) => withMusicBrainzContext({ lane: "bulk", key: "importer" }, () => h.repo.request(`/bulk${n}`)));
        const page = withMusicBrainzContext({ lane: "interactive", key: "browser" }, () => h.repo.request("/page"));
        await Promise.all([first, page, ...bulk]);
        expect(h.urls.map((url) => url.split("?")[0]!.split("/").pop())).toEqual(["first", "page", "bulk1", "bulk2", "bulk3"]);
    });

    test("inside a lane, keys take turns", async () => {
        const h = harness([ok()], { minIntervalMs: 1000 }, false);
        const first = h.repo.request("/first");
        const a = [1, 2, 3].map((n) => withMusicBrainzContext({ lane: "bulk", key: "a" }, () => h.repo.request(`/a${n}`)));
        const b = [1, 2].map((n) => withMusicBrainzContext({ lane: "bulk", key: "b" }, () => h.repo.request(`/b${n}`)));
        await Promise.all([first, ...a, ...b]);
        expect(h.urls.map((url) => url.split("?")[0]!.split("/").pop())).toEqual(["first", "a1", "b1", "a2", "b2", "a3"]);
    });

    test("the bulk lane may queue far longer than the interactive one", async () => {
        const h = harness([ok()], { minIntervalMs: 1000, maxQueueWaitMs: 2500, maxBulkQueueWaitMs: 60_000 }, false);
        const results = await Promise.allSettled([1, 2, 3, 4, 5].map((n) => withMusicBrainzContext({ lane: "bulk", key: "k" }, () => h.repo.request(`/x${n}`))));
        expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    });

    test("an interactive caller joining a queued bulk fetch moves it to the front", async () => {
        const h = harness([ok()], { minIntervalMs: 1000 }, false);
        const first = h.repo.request("/first");
        const bulk = [1, 2].map((n) => withMusicBrainzContext({ lane: "bulk", key: "importer" }, () => h.repo.request(`/bulk${n}`)));
        const shared = withMusicBrainzContext({ lane: "bulk", key: "importer" }, () => h.repo.request("/shared"));
        const joined = withMusicBrainzContext({ lane: "interactive", key: "browser" }, () => h.repo.request("/shared"));
        await Promise.all([first, ...bulk, shared, joined]);
        expect(h.urls.map((url) => url.split("?")[0]!.split("/").pop())).toEqual(["first", "shared", "bulk1", "bulk2"]);
    });

    test("a 503 from MusicBrainz holds the whole queue back, not just the caller", async () => {
        const h = harness([busy(), ok(), ok()], { minIntervalMs: 1000, retryBaseMs: 100 });
        await Promise.all([h.repo.request("/a"), h.repo.request("/b")]);
        // /a got the 503 at t=0: nobody leaves before t=2000 (two intervals), /b included
        expect(h.clock).toBeGreaterThanOrEqual(3000);
    });

    test("the cache is bounded by the size of what it holds, not only by the number of answers", async () => {
        let calls = 0;
        const repo = new MusicBrainzRepository({
            userAgent: "x", minIntervalMs: 0, maxCacheChars: 4000,
            transport: async () => { calls++; return { status: 200, body: { text: "x".repeat(900) } }; }
        });
        for (let i = 0; i < 6; i++) await repo.request(`/release/${i}`);
        expect(calls).toBe(6);
        await repo.request("/release/5");
        expect(calls).toBe(6);
        await repo.request("/release/0");
        expect(calls).toBe(7);
    });
});
