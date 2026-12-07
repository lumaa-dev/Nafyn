import { describe, expect, test } from "bun:test";
import { SearchCache, type SearchCacheOptions } from "../../../server/utils/search/cache";
import { artistQuery, cachedWorks, type CatalogDeps } from "../../../server/utils/search/cached";
import { MemorySearchStore, searchTokens } from "../../../server/utils/search/store";
import { DEFAULT_SEARCH_CONFIG } from "../../../server/utils/search/config";
import { escapeLucene, luceneBoosted } from "../../../server/utils/musicbrainzRepository";
import { album, stubDeps, type World } from "./stub";

const world: World = { groups: [album("rg", "Quiet Harbour", "The Lanterns")] };

// a store, a clock, and refreshes that only run when the test says so
function harness(options: Partial<SearchCacheOptions> = {}) {
    const store = new MemorySearchStore();
    const clock = { now: 1_000_000 };
    const tasks: Array<() => Promise<void>> = [];
    const search = stubDeps(world, { covered: ["rg"] });
    const cache = new SearchCache(store, { now: () => clock.now, background: (task) => tasks.push(task), ...options });
    const deps: CatalogDeps = { search, store, cache };
    const runBackground = async () => { for (const task of tasks.splice(0)) await task(); };
    return { deps, store, cache, clock, tasks, calls: search.repo.calls, runBackground };
}

const HOUR = 60 * 60_000;
const input = { title: "Quiet Harbour", artist: "The Lanterns" };

describe("stored searches", () => {
    test("a repeated search is answered from the store, however it is capitalised", async () => {
        const h = harness();
        const first = await cachedWorks("album", input, h.deps);
        const asked = h.calls.length;
        const again = await cachedWorks("album", { title: "quiet  harbour", artist: "the lanterns" }, h.deps);
        expect(again.map((r) => r.id)).toEqual(first.map((r) => r.id));
        expect(h.calls.length).toBe(asked);
        expect(h.tasks).toHaveLength(0);
    });

    test("an old answer is served at once and refreshed behind", async () => {
        const h = harness();
        await cachedWorks("album", input, h.deps);
        const asked = h.calls.length;
        h.clock.now += 7 * HOUR;
        expect(await cachedWorks("album", input, h.deps)).toHaveLength(1);
        expect(h.calls.length).toBe(asked);
        expect(h.tasks).toHaveLength(1);
        await h.runBackground();
        expect(h.calls.length).toBeGreaterThan(asked);
    });

    test("an unseen query naming a known title and artist is answered from the index, with nobody flagged", async () => {
        const h = harness();
        await cachedWorks("album", input, h.deps);
        const asked = h.calls.length;
        const [hit] = await cachedWorks("album", { q: "lanterns quiet harbour" }, h.deps);
        expect(hit?.id).toBe("rg");
        expect(hit?.bestResult).toBe(false);
        expect(h.calls.length).toBe(asked);
        expect(h.tasks).toHaveLength(1);
    });

    test("a bare title waits for MusicBrainz: the index may hold one work of many", async () => {
        const h = harness();
        await cachedWorks("album", input, h.deps);
        const asked = h.calls.length;
        await cachedWorks("album", { q: "quiet harbour" }, h.deps);
        expect(h.calls.length).toBeGreaterThan(asked);
    });

    test("MusicBrainz down: the index answers, and only a search it knows nothing about fails", async () => {
        const h = harness();
        await cachedWorks("album", input, h.deps);
        h.deps.search.repo.request = async () => { throw new Error("down"); };
        expect((await cachedWorks("album", { q: "quiet harbour" }, h.deps)).map((r) => r.id)).toEqual(["rg"]);
        expect(cachedWorks("album", { q: "something else entirely" }, h.deps)).rejects.toThrow("down");
    });

    test("a store that fails never fails the search", async () => {
        const h = harness();
        const fail = async () => { throw new Error("no database"); };
        Object.assign(h.store, { read: fail, write: fail, index: fail, find: fail });
        expect(await cachedWorks("album", input, h.deps)).toHaveLength(1);
    });
});

describe("peek", () => {
    test("returns nothing the first time, then what the background fetch found", async () => {
        const h = harness();
        const request = { key: "album:x", isEmpty: () => false, load: async () => ({ value: "tracks" }) };
        expect(await h.cache.peek(request)).toBeNull();
        await h.runBackground();
        expect(await h.cache.peek(request)).toBe("tracks");
    });
});

describe("tokens and queries", () => {
    test("tokens are plain ASCII in every script, and no word is too short to index", () => {
        const tokens = searchTokens(["U 二十歳の恋 Группа"], DEFAULT_SEARCH_CONFIG);
        expect(tokens.length).toBeGreaterThan(3);
        for (const token of tokens) expect(token).toMatch(/^nf[a-z0-9]{1,}$/);
        expect(tokens.every((token) => token.length >= 3)).toBe(true);
    });

    test("the boosted query: phrase, all words, one-edit fallback", () => {
        expect(luceneBoosted("releasegroup", "quiet harbour"))
            .toBe('(releasegroup:"quiet harbour"^10 OR releasegroup:(quiet AND harbour)^5 OR releasegroup:(quiet~1 AND harbour~1))');
        expect(luceneBoosted("artist", "u2", { fuzzy: false })).toBe('(artist:"u2"^10 OR artist:(u2)^5)');
    });

    test("operators typed as words are words, special characters are escaped", () => {
        expect(escapeLucene("NOT")).toBe("not");
        expect(artistQuery("AC/DC")).toContain("AC\\/DC");
    });
});
