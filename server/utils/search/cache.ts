// Stale-while-revalidate over the search store. Whatever is held is answered at once and refreshed behind the
// caller's back; MusicBrainz is only waited for when there is nothing to show. The store is an optimisation:
// every failure of it is logged and ignored, a search never fails because of it.

import type { SearchStore } from "./store";

export interface SearchCacheOptions {
    /** Younger than this, an answer is served as is. */
    freshMs: number,
    /** Younger than this, it is served and refreshed in the background. */
    staleMs: number,
    /** How long "nothing found" is believed: it is the answer most likely to change. */
    emptyMs: number,
    now: () => number,
    /** Runs a refresh nobody waits for (the server puts it in MusicBrainz' bulk lane). */
    background: (task: () => Promise<void>) => void,
    log: (message: string) => void
}

export const DEFAULT_SEARCH_CACHE_OPTIONS: SearchCacheOptions = {
    freshMs: 6 * 60 * 60_000,
    staleMs: 7 * 24 * 60 * 60_000,
    emptyMs: 10 * 60_000,
    now: () => Date.now(),
    background: (task) => void task(),
    log: () => {}
};

export interface Loaded<T> {
    value: T,
    /** Part of MusicBrainz could not be asked: answer with it, do not keep it. */
    partial?: boolean
}

export interface CacheRequest<T> {
    key: string,
    load: () => Promise<Loaded<T>>,
    isEmpty: (value: T) => boolean,
    /**
     * An answer from the local index, or null. `sure` asks only for one good enough to give without waiting for
     * MusicBrainz; otherwise anything relevant will do (MusicBrainz is unreachable).
     */
    local?: (sure: boolean) => Promise<T | null>
}

export class SearchCache {
    private readonly options: SearchCacheOptions;
    private readonly loading = new Map<string, Promise<unknown>>();

    constructor(private readonly store: SearchStore, options: Partial<SearchCacheOptions> = {}) {
        this.options = { ...DEFAULT_SEARCH_CACHE_OPTIONS, ...options };
    }

    private async guarded<T>(what: string, task: () => Promise<T>): Promise<T | null> {
        try {
            return await task();
        } catch (error) {
            this.options.log(`[search:cache] ${what} failed: ${(error as Error).message}`);
            return null;
        }
    }

    // one load per key at a time, whether someone waits for it or not; a good answer is kept
    private refresh<T>(request: CacheRequest<T>): Promise<T> {
        const running = this.loading.get(request.key);
        if (running) return running as Promise<T>;
        const promise = (async () => {
            const { value, partial } = await request.load();
            if (!partial) await this.guarded("write", () => this.store.write(request.key, value, this.options.now()));
            return value;
        })().finally(() => this.loading.delete(request.key));
        this.loading.set(request.key, promise);
        return promise;
    }

    private revalidate<T>(request: CacheRequest<T>): void {
        this.options.background(async () => {
            await this.guarded("refresh", () => this.refresh(request));
        });
    }

    async get<T>(request: CacheRequest<T>): Promise<T> {
        const stored = await this.guarded("read", () => this.store.read(request.key));
        if (stored) {
            const value = stored.payload as T;
            const age = this.options.now() - stored.fetchedAt;
            const empty = request.isEmpty(value);
            if (age < (empty ? this.options.emptyMs : this.options.freshMs)) return value;
            if (!empty && age < this.options.staleMs) {
                this.revalidate(request);
                return value;
            }
        }

        const sure = request.local ? await this.guarded("local search", () => request.local!(true)) : null;
        if (sure !== null) {
            this.revalidate(request);
            return sure;
        }

        try {
            return await this.refresh(request);
        } catch (error) {
            // MusicBrainz is unreachable: something old or incomplete beats an error
            if (stored && !request.isEmpty(stored.payload as T)) return stored.payload as T;
            const fallback = request.local ? await this.guarded("local search", () => request.local!(false)) : null;
            if (fallback !== null) return fallback;
            throw error;
        }
    }

    /** What is held, or null - never waits for the load, which runs behind and answers a later call. */
    async peek<T>(request: CacheRequest<T>): Promise<T | null> {
        const stored = await this.guarded("read", () => this.store.read(request.key));
        const age = stored ? this.options.now() - stored.fetchedAt : Infinity;
        if (age >= this.options.freshMs) this.revalidate(request);
        return stored && age < this.options.staleMs ? stored.payload as T : null;
    }
}
