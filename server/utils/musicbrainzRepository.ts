// The only place in Nafyn that talks to the MusicBrainz web service.
//
//  - one process-wide queue (`mbQueue.ts`: at most one request per second, an interactive lane ahead of a
//    bulk one, turns per user). See `withMusicBrainzContext`.
//  - a descriptive User-Agent with contact info
//  - retry with exponential backoff on 429/5xx/network errors, honouring Retry-After; a 429/503 also pushes
//    the whole queue back, so the other callers don't walk into the same wall one after the other
//  - "busy" (429/503) is waited out, not reported: a caller keeps retrying, spaced by a growing pause, for as
//    long as its lane's budget allows (`maxBusyWaitMs` - someone is waiting - or `maxBulkBusyWaitMs` -
//    pipeline, imports). Only a MusicBrainz still busy at the end of that budget is an error.
//  - most 503s are not about us: MusicBrainz shares one allowance between everybody and answers 503 whenever it is
//    spent (`X-RateLimit-Zone: global`, `Retry-After: 1`), about every other request on a busy day. The next try a
//    second later usually goes through, so those are retried at a steady pace, without the growing pause and
//    without holding the queue back - a growing one turned a one-second hiccup into a 50 s wait
//  - an expired lookup is still answered from the cache for `lookupStaleMs`, and refreshed behind the caller's back
//  - a circuit breaker, so an outage doesn't send every caller into the same timeouts: while it is open,
//    callers wait for its cooldown (and the probe after it) inside the same budget instead of failing at once
//  - request de-duplication (identical in-flight requests share one HTTP call) and a TTL cache
//
// `musicbrainz-api` is used for its TypeScript types only. Its own client resolves an error response
// (404, 503 "server busy") to the JSON body instead of throwing, applies a 15-per-18-seconds limiter of
// its own and a 500 ms timeout, none of which is what a shared, long-running server wants.
//
// Errors are always thrown, as `MusicBrainzError` with the HTTP status: 400 invalid id, 404 unknown id,
// 503 busy/unavailable (also what an open circuit breaker or a saturated queue reports).

import { AsyncLocalStorage } from "node:async_hooks";
import type { MusicBrainzApi } from "musicbrainz-api";
import { MusicBrainzQueue, type Lane, type QueueTicket } from "./mbQueue";

export type QueryParams = Record<string, string | number | undefined>;

export interface TransportResponse {
    status: number,
    /** Seconds from a `Retry-After` header, when present. */
    retryAfter?: number,
    /** A 503 from the allowance MusicBrainz shares between all its users, not from ours. */
    sharedLimit?: boolean,
    body: unknown
}

/** One GET against the web service. Swappable so tests and fixture recording never touch the network. */
export type Transport = (url: string, init: { userAgent: string, timeoutMs: number }) => Promise<TransportResponse>;

export class MusicBrainzError extends Error {
    constructor(message: string, readonly status: number, readonly retryable = false) {
        super(message);
        this.name = "MusicBrainzError";
    }
}

export interface RepositoryOptions {
    baseUrl: string,
    userAgent: string,
    transport: Transport,
    /** Minimum spacing between two requests, across every caller. */
    minIntervalMs: number,
    /** Bucket size of the queue; 1 = strictly one request per `minIntervalMs`, what MusicBrainz asks for. */
    burst: number,
    /** An interactive request that would have to wait longer than this for its turn is refused. */
    maxQueueWaitMs: number,
    /** Same, for the bulk lane (pipeline, imports): nobody is staring at a spinner, so it may wait much longer. */
    maxBulkQueueWaitMs: number,
    timeoutMs: number,
    /** How many times a request that failed outright (network error, timeout, 5xx) is tried again. */
    maxRetries: number,
    retryBaseMs: number,
    /** Longest pause between two tries. */
    maxRetryDelayMs: number,
    /**
     * How long an interactive caller waits for a busy MusicBrainz (429/503 answers, an open circuit breaker)
     * before getting a 503. Kept under the usual 60 s client timeout: nothing is sent while it waits.
     */
    maxBusyWaitMs: number,
    /** Same, for the bulk lane. */
    maxBulkBusyWaitMs: number,
    breakerThreshold: number,
    breakerCooldownMs: number,
    searchTtlMs: number,
    lookupTtlMs: number,
    /** How old a lookup may get and still be answered while a fresh one is fetched in the background. */
    lookupStaleMs: number,
    notFoundTtlMs: number,
    maxCacheEntries: number,
    /** What the cached answers may add up to, in characters of JSON. A release browse alone can be several MB. */
    maxCacheChars: number,
    now: () => number,
    sleep: (ms: number) => Promise<void>
}

export const defaultTransport: Transport = async (url, { userAgent, timeoutMs }) => {
    const response = await fetch(url, {
        headers: { "User-Agent": userAgent, Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs)
    });
    const retryAfter = Number(response.headers.get("retry-after"));
    const body: unknown = await response.json().catch(() => null);
    return {
        status: response.status,
        retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
        sharedLimit: response.status === 503 && response.headers.get("x-ratelimit-zone")?.toLowerCase() === "global",
        body
    };
};

export const DEFAULT_REPOSITORY_OPTIONS: Omit<RepositoryOptions, "userAgent"> = {
    baseUrl: "https://musicbrainz.org/ws/2",
    transport: defaultTransport,
    minIntervalMs: 1100,
    burst: 1,
    maxQueueWaitMs: 45_000,
    maxBulkQueueWaitMs: 15 * 60_000,
    timeoutMs: 15_000,
    maxRetries: 3,
    retryBaseMs: 1000,
    maxRetryDelayMs: 10_000,
    maxBusyWaitMs: 50_000,
    maxBulkBusyWaitMs: 15 * 60_000,
    breakerThreshold: 5,
    breakerCooldownMs: 30_000,
    searchTtlMs: 10 * 60_000,
    lookupTtlMs: 15 * 60_000,
    lookupStaleMs: 12 * 60 * 60_000,
    notFoundTtlMs: 5 * 60_000,
    maxCacheEntries: 800,
    maxCacheChars: 64 * 1024 * 1024,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
};

interface CacheEntry {
    expires: number,
    /** Past `expires` and before this, the answer is served once more while it is being refreshed. */
    staleUntil: number,
    /** The answer as JSON text: several times smaller in memory than the objects, and every caller gets its own copy. */
    json?: string,
    notFound?: boolean
}

// special characters of the Lucene query syntax MusicBrainz search uses
const LUCENE_SPECIAL = /[+\-!(){}[\]^"~*?:\\/&|]/g;

/** Escapes every Lucene operator, for a bare (unquoted) term. */
export function escapeLucene(term: string): string {
    // in capitals these are boolean operators ("NOT Gonna Get Us" would exclude "gonna"), in lower case they are words
    if (term === "AND" || term === "OR" || term === "NOT") return term.toLowerCase();
    return term.replace(LUCENE_SPECIAL, "\\$&");
}

/** A quoted phrase: inside quotes only the quote and the backslash are special. */
export function luceneQuote(phrase: string): string {
    return `"${phrase.replace(/[\\"]/g, "\\$&")}"`;
}

/** Bare terms, all required: `a b` -> `a AND b`, each escaped. */
export function luceneTerms(text: string): string {
    return text.split(/\s+/).filter(Boolean).map(escapeLucene).join(" AND ");
}

/**
 * Bare terms, any of them (`a b` -> `a OR b`), the longer ones fuzzy: recall for text that mixes an artist and
 * a title, where the ranking (more terms matched, higher) does the sorting.
 */
export function luceneAnyTerms(text: string, minFuzzyLength = 5): string {
    return text.split(/\s+/).filter(Boolean)
        .map((term) => (Array.from(term).length >= minFuzzyLength && /^[\p{Script=Latin}\p{N}']+$/u.test(term) ? `${escapeLucene(term)}~` : escapeLucene(term)))
        .join(" OR ");
}

/**
 * One field, strongest match first: the exact phrase (^10), every word (^5), and - unless `fuzzy` is off - every
 * word within one edit, so a typo or a punctuation difference still returns candidates instead of nothing.
 */
export function luceneBoosted(field: string, text: string, { boost = 1, fuzzy = true }: { boost?: number, fuzzy?: boolean } = {}): string {
    const words = text.split(/\s+/).filter(Boolean);
    const clauses = [
        `${field}:${luceneQuote(words.join(" "))}^${10 * boost}`,
        `${field}:(${words.map(escapeLucene).join(" AND ")})^${5 * boost}`
    ];
    const near = words.map((word) => (Array.from(word).length >= 4 && /^[\p{Script=Latin}\p{N}']+$/u.test(word) ? `${escapeLucene(word)}~1` : escapeLucene(word)));
    if (fuzzy && near.some((word) => word.endsWith("~1"))) clauses.push(`${field}:(${near.join(" AND ")})`);
    return `(${clauses.join(" OR ")})`;
}

export interface MusicBrainzContext {
    lane: Lane,
    /** Who the request is for (a user id); turns are taken round-robin per key inside a lane. */
    key: string
}

const DEFAULT_CONTEXT: MusicBrainzContext = { lane: "interactive", key: "anonymous" };
const contextStore = new AsyncLocalStorage<MusicBrainzContext>();

/**
 * Runs `fn` with every MusicBrainz request it makes (however deep) queued in `lane` under `key`. Background work
 * (the download pipeline, playlist imports) runs as `bulk`; anything someone is waiting on stays `interactive`.
 */
export function withMusicBrainzContext<T>(context: Partial<MusicBrainzContext>, fn: () => T): T {
    return contextStore.run({ ...DEFAULT_CONTEXT, ...contextStore.getStore(), ...context }, fn);
}

export function currentMusicBrainzContext(): MusicBrainzContext {
    return contextStore.getStore() ?? DEFAULT_CONTEXT;
}

export class MusicBrainzRepository {
    private readonly options: RepositoryOptions;
    private readonly cache = new Map<string, CacheEntry>();
    private cachedChars = 0;
    private readonly inFlight = new Map<string, { promise: Promise<string>, ticket: QueueTicket }>();

    // shared by every caller of this repository
    private readonly queue: MusicBrainzQueue;

    // circuit breaker
    private consecutiveFailures = 0;
    private openUntil = 0;
    private probing = false;

    constructor(options: Partial<RepositoryOptions> & Pick<RepositoryOptions, "userAgent">) {
        this.options = { ...DEFAULT_REPOSITORY_OPTIONS, ...options };
        this.queue = new MusicBrainzQueue({
            ...this.options,
            refused: () => new MusicBrainzError("MusicBrainz request queue is full, try again later", 503, true)
        });
    }

    // ------------------------------------------------------------ public API (musicbrainz-api compatible)

    lookup: MusicBrainzApi["lookup"] = ((entity: string, mbid: string, inc: string[] = []) =>
        this.get(`/${entity}/${encodeURIComponent(mbid)}`, { inc: inc.join(" ") || undefined }, this.options.lookupTtlMs, this.options.lookupStaleMs)) as MusicBrainzApi["lookup"];

    browse: MusicBrainzApi["browse"] = ((entity: string, query: Record<string, unknown> = {}, inc?: string[]) => {
        const params: QueryParams = {};
        for (const [key, value] of Object.entries(query)) {
            if (value === undefined) continue;
            params[key] = Array.isArray(value) ? value.join("|") : (value as string | number);
        }
        if (inc?.length) params.inc = inc.join(" ");
        return this.get(`/${entity}`, params, this.options.lookupTtlMs, this.options.lookupStaleMs);
    }) as MusicBrainzApi["browse"];

    search: MusicBrainzApi["search"] = ((entity: string, query: { query?: string, limit?: number, offset?: number, inc?: string[] }) =>
        this.get(`/${entity}`, {
            query: typeof query.query === "string" ? query.query : undefined,
            limit: query.limit,
            offset: query.offset,
            inc: query.inc?.join(" ")
        }, this.options.searchTtlMs)) as MusicBrainzApi["search"];

    /** Typed escape hatch for the search engine, which reads only the fields it needs. */
    request<T>(path: string, params: QueryParams = {}, ttlMs = this.options.searchTtlMs): Promise<T> {
        return this.get(path, params, ttlMs) as Promise<T>;
    }

    // ------------------------------------------------------------ internals

    private buildUrl(path: string, params: QueryParams): string {
        const pairs: string[] = [];
        for (const [key, value] of Object.entries({ ...params, fmt: "json" }).sort(([a], [b]) => a.localeCompare(b))) {
            if (value === undefined || value === "") continue;
            pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
        }
        const query = pairs.join("&");
        return `${this.options.baseUrl}${path}${query ? `?${query}` : ""}`;
    }

    private async get(path: string, params: QueryParams, ttlMs: number, staleMs = ttlMs): Promise<unknown> {
        const url = this.buildUrl(path, params);
        const now = this.options.now();

        const cached = this.cache.get(url);
        if (cached && cached.staleUntil > now) {
            // refresh recency
            this.cache.delete(url);
            this.cache.set(url, cached);
            if (cached.notFound) throw new MusicBrainzError("MusicBrainz: not found", 404);
            if (cached.expires <= now && !this.inFlight.has(url)) {
                // nobody waits for this one; if it fails, the old answer simply stays until `staleUntil`
                this.start(url, { lane: "bulk", key: "refresh" }, ttlMs, staleMs).promise.catch(() => undefined);
            }
            return JSON.parse(cached.json!);
        }

        const context = currentMusicBrainzContext();
        let entry = this.inFlight.get(url);
        if (entry) {
            if (context.lane === "interactive" && entry.ticket.lane === "bulk") this.queue.promote(entry.ticket);
        } else {
            entry = this.start(url, { lane: context.lane, key: context.key }, ttlMs, staleMs);
        }
        // every caller gets its own copy: the callers edit what they receive
        return JSON.parse(await entry.promise);
    }

    private start(url: string, ticket: QueueTicket, ttlMs: number, staleMs: number): { promise: Promise<string>, ticket: QueueTicket } {
        const promise = this.fetchWithRetry(url, ticket)
            .then((value) => {
                const json = JSON.stringify(value) ?? "null";
                const now = this.options.now();
                this.remember(url, { expires: now + ttlMs, staleUntil: now + Math.max(ttlMs, staleMs), json });
                return json;
            })
            .catch((error) => {
                if (error instanceof MusicBrainzError && error.status === 404) {
                    const expires = this.options.now() + this.options.notFoundTtlMs;
                    this.remember(url, { expires, staleUntil: expires, notFound: true });
                }
                throw error;
            })
            .finally(() => this.inFlight.delete(url));
        const entry = { promise, ticket };
        this.inFlight.set(url, entry);
        return entry;
    }

    private remember(url: string, entry: CacheEntry): void {
        this.forget(url);
        const size = entry.json?.length ?? 0;
        // one answer must not push out everything else
        if (size > this.options.maxCacheChars / 4) return;
        this.cache.set(url, entry);
        this.cachedChars += size;

        // whatever has expired goes first, then the least recently used
        const now = this.options.now();
        for (const [key, cached] of this.cache) {
            if (cached.staleUntil <= now) this.forget(key);
        }
        while (this.cache.size > this.options.maxCacheEntries || this.cachedChars > this.options.maxCacheChars) {
            const oldest = this.cache.keys().next().value;
            if (oldest === undefined) break;
            this.forget(oldest);
        }
    }

    private forget(url: string): void {
        this.cachedChars -= this.cache.get(url)?.json?.length ?? 0;
        this.cache.delete(url);
    }

    /**
     * Waits until the circuit breaker lets a request through: through the cooldown, then behind the one probe
     * of the half-open state. Gives up (503) only when that would take past `deadline`. True when this caller
     * is the probe.
     */
    private async waitForBreaker(deadline: number): Promise<boolean> {
        for (;;) {
            const now = this.options.now();
            if (this.openUntil === 0) return false;
            if (now < this.openUntil) {
                if (this.openUntil > deadline) {
                    throw new MusicBrainzError("MusicBrainz is unavailable (circuit open), try again later", 503, true);
                }
                await this.options.sleep(this.openUntil - now);
                continue;
            }
            // cooldown over: exactly one probe goes through (half-open), the others wait for its answer
            if (!this.probing) {
                this.probing = true;
                return true;
            }
            const poll = Math.max(this.options.minIntervalMs, 250);
            if (now + poll > deadline) {
                throw new MusicBrainzError("MusicBrainz is unavailable (circuit probing), try again later", 503, true);
            }
            await this.options.sleep(poll);
        }
    }

    private recordSuccess(): void {
        this.consecutiveFailures = 0;
        this.openUntil = 0;
        this.probing = false;
    }

    private recordFailure(): void {
        this.consecutiveFailures++;
        if (this.probing || this.consecutiveFailures >= this.options.breakerThreshold) {
            this.openUntil = this.options.now() + this.options.breakerCooldownMs;
        }
        this.probing = false;
    }

    private async fetchWithRetry(url: string, ticket: QueueTicket): Promise<unknown> {
        const startedAt = this.options.now();
        // the lane is read on every turn: an interactive caller joining a bulk fetch promotes it
        const deadline = () => startedAt + (ticket.lane === "bulk" ? this.options.maxBulkBusyWaitMs : this.options.maxBusyWaitMs);

        let lastError: MusicBrainzError | null = null;
        let lastRetryAfter: number | undefined;
        let failures = 0;
        // tries that make the next pause longer: all of them but the ones refused by the shared allowance
        let slowdowns = 0;
        let sharedLimit = false;
        for (let attempt = 0; ; attempt++) {
            if (attempt > 0) {
                const backoff = sharedLimit
                    ? this.options.retryBaseMs
                    : Math.min(this.options.retryBaseMs * 2 ** (slowdowns - 1), this.options.maxRetryDelayMs);
                const wait = Math.max(backoff, (lastRetryAfter ?? 0) * 1000);
                // a MusicBrainz still busy past the budget is reported; until then, the caller waits
                if (this.options.now() + wait > deadline()) break;
                await this.options.sleep(wait);
            }
            const probe = await this.waitForBreaker(deadline());
            try {
                await this.queue.takeTurn(ticket);
            } catch (error) {
                // a probe that never went out must not leave everyone else waiting for its answer
                if (probe) this.probing = false;
                throw error;
            }

            lastRetryAfter = undefined;
            sharedLimit = false;
            let busy = false;
            try {
                const response = await this.options.transport(url, { userAgent: this.options.userAgent, timeoutMs: this.options.timeoutMs });
                lastRetryAfter = response.retryAfter;

                if (response.status >= 200 && response.status < 300) {
                    this.recordSuccess();
                    return response.body;
                }

                const message = (response.body as { error?: string } | null)?.error ?? `HTTP ${response.status}`;
                // the request itself is wrong or points at nothing: not an outage, not worth retrying
                if (response.status === 400 || response.status === 404) {
                    this.recordSuccess();
                    throw new MusicBrainzError(`MusicBrainz: ${message}`, response.status);
                }
                if (response.status === 429 || response.status === 503) {
                    sharedLimit = response.sharedLimit === true;
                    if (!sharedLimit) this.queue.backOff(response.retryAfter);
                    busy = true;
                }
                lastError = new MusicBrainzError(`MusicBrainz: ${message}`, response.status === 429 ? 429 : 503, true);
            } catch (error) {
                if (error instanceof MusicBrainzError && !error.retryable) throw error;
                lastError = error instanceof MusicBrainzError
                    ? error
                    : new MusicBrainzError(`MusicBrainz request failed: ${(error as Error).message}`, 503, true);
            }

            if (!sharedLimit) slowdowns++;
            // "busy" is MusicBrainz answering and asking for patience: it is waited out for the whole budget.
            // A request that failed outright (network, timeout, another 5xx) is only tried `maxRetries` times more.
            if (!busy && ++failures > this.options.maxRetries) break;
            // the half-open probe failed: the breaker opens again, and everyone (this caller too) waits for it
            if (probe) this.recordFailure();
        }

        this.recordFailure();
        throw lastError ?? new MusicBrainzError("MusicBrainz request failed", 503, true);
    }
}
