// The album / track / artist searches as the search page asks them: through the store. Wired to MySQL and the
// server's MusicBrainz repository by `server/core/searchCatalog.ts`; tests wire it to the in-memory store.

import { createHash } from "node:crypto";
import { escapeLucene, luceneBoosted } from "../musicbrainzRepository";
import type { SearchCache } from "./cache";
import { rankStored, searchAlbums, searchTracks, type SearchDeps, type SearchInput } from "./engine";
import { albumDocument, artistDocument, searchTokens, trackDocument, type SearchDocument, type SearchStore } from "./store";
import type { ArtistSearch, RawArtistHit, RawRecording, RawReleaseGroup, SearchResult } from "./types";

/** Bump when scoring, filters or the result shape change: stored answers of the old engine are then ignored. */
const SEARCH_ENGINE_VERSION = 2;

/** Every result of a search is kept, so a later page is cut from the same ranking. */
const ALL_RESULTS = 500;
const LOCAL_CANDIDATES = 200;
/** A local answer this good, naming both the title and the artist, is given without waiting for MusicBrainz. */
const LOCAL_SURE_SCORE = 0.95;

export type ArtistHit = RawArtistHit & { disambiguation?: string };

export interface CatalogDeps {
    search: SearchDeps,
    cache: SearchCache,
    store: SearchStore
}

function cacheKey(parts: unknown[], deps: CatalogDeps): string {
    return createHash("sha256").update(JSON.stringify([SEARCH_ENGINE_VERSION, deps.search.config, ...parts])).digest("hex");
}

function plain(value: string | undefined): string {
    return (value ?? "").normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function index(deps: CatalogDeps, documents: SearchDocument[]): void {
    void deps.store.index(documents).catch((error) => deps.search.log?.(`[search:cache] indexing failed: ${(error as Error).message}`));
}

// does the request say which part is the title and which the artist? Only then can a local hit be trusted: for a
// bare word the local index may hold one of many works, and showing it alone would pass for the whole answer
function namesBoth(input: SearchInput, top: SearchResult): boolean {
    if (input.title && input.artist) return true;
    if (!input.q) return false;
    return /\s[-–—]\s/.test(input.q) || top.match.flags.includes("artist_in_query");
}

export async function cachedWorks(kind: "album" | "track", input: SearchInput, deps: CatalogDeps): Promise<SearchResult[]> {
    const searchDeps: SearchDeps = {
        ...deps.search,
        onEntities: (found) => index(deps, found.kind === "album"
            ? found.entities.map((entity) => albumDocument(entity, deps.search.config))
            : found.entities.map((entity) => trackDocument(entity, deps.search.config)))
    };
    return deps.cache.get<SearchResult[]>({
        key: cacheKey([kind, plain(input.q), plain(input.title), plain(input.artist), plain(input.upc), plain(input.isrc)], deps),
        isEmpty: (results) => results.length === 0,
        load: async () => {
            const search = kind === "album" ? searchAlbums : searchTracks;
            const page = await search(input, searchDeps, ALL_RESULTS);
            return { value: page.results, partial: page.partial };
        },
        local: async (sure) => {
            // a code names one exact thing, which only MusicBrainz can say
            if (input.upc || input.isrc) return null;
            const tokens = searchTokens([input.q, input.title, input.artist], deps.search.config);
            const entities = await deps.store.find(kind, tokens, LOCAL_CANDIDATES);
            const results = await rankStored(kind, input, entities as Array<RawReleaseGroup | RawRecording>, deps.search);
            const top = results[0];
            if (!top) return null;
            if (sure && (top.match.relevance < LOCAL_SURE_SCORE || top.match.flags.includes("artist_only") || !namesBoth(input, top))) return null;
            return results;
        }
    });
}

/** The artist search's query: the name or an alias, exact first, each word on its own as the fallback. */
export function artistQuery(text: string): string {
    const words = text.split(/\s+/).filter(Boolean);
    const any = words.map(escapeLucene).join(" ");
    return [luceneBoosted("artist", words.join(" ")), luceneBoosted("alias", words.join(" "), { boost: 0.5 }), `artist:(${any})`, `sortname:(${any})`].join(" OR ");
}

export async function cachedArtists(text: string, limit: number, offset: number, deps: CatalogDeps): Promise<ArtistHit[]> {
    if (!text.trim()) return [];
    return deps.cache.get<ArtistHit[]>({
        key: cacheKey(["artist", plain(text), limit, offset], deps),
        isEmpty: (artists) => artists.length === 0,
        load: async () => {
            const response = await deps.search.repo.request<ArtistSearch>("/artist", { query: artistQuery(text), limit, offset });
            const artists = (response.artists ?? []) as ArtistHit[];
            if (artists.length > 0) index(deps, artists.map((artist) => artistDocument(artist, deps.search.config)));
            return { value: artists };
        },
        // a name alone may belong to several artists, so a local one never stands in for the search - except
        // when MusicBrainz cannot be reached
        local: async (sure) => {
            if (sure || offset > 0) return null;
            const found = await deps.store.find("artist", searchTokens([text], deps.search.config), limit) as ArtistHit[];
            return found.length > 0 ? found : null;
        }
    });
}
