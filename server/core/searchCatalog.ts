// What GET /api/v1/search reads from: the cached searches of utils/search/cached.ts over the MySQL store.
import { mysqlSearchStore } from "./searchStore";
import { getSearchDeps } from "../utils/catalogSearch";
import { getMusicBrainzRepository } from "../utils/musicbrainz";
import { withMusicBrainzContext } from "../utils/musicbrainzRepository";
import { getAlbumContents, type AlbumContents } from "../utils/albumContents";
import { SearchCache } from "../utils/search/cache";
import type { CatalogDeps } from "../utils/search/cached";

let deps: CatalogDeps | null = null;

export function getCatalogDeps(): CatalogDeps {
    if (!deps) {
        deps = {
            search: getSearchDeps(),
            store: mysqlSearchStore,
            cache: new SearchCache(mysqlSearchStore, {
                // nobody waits for a refresh: it goes behind every request somebody does wait for
                background: (task) => void withMusicBrainzContext({ lane: "bulk", key: "search-refresh" }, task),
                log: (message) => console.warn(message)
            })
        };
    }
    return deps;
}

/**
 * The tracklist of an album if it is already known, else null while it is fetched for next time: resolving it
 * takes a release browse, which a search never waits for.
 */
export function peekAlbumContents(releaseGroupId: string): Promise<AlbumContents | null> {
    return getCatalogDeps().cache.peek<AlbumContents | null>({
        key: `album:${releaseGroupId}`,
        isEmpty: (album) => album === null,
        load: async () => ({ value: await getAlbumContents(getMusicBrainzRepository(), releaseGroupId) })
    });
}
