import { MusicBrainzError, withMusicBrainzContext } from "../../utils/musicbrainzRepository";
import { getCatalogDeps, peekAlbumContents } from "../../core/searchCatalog";
import { cachedArtists, cachedWorks, type ArtistHit } from "../../utils/search/cached";
import type { SearchInput } from "../../utils/search/engine";
import type { SearchResult } from "../../utils/search/types";
import type { AlbumContents } from "../../utils/albumContents";
import { artistRelevance, mergeByLikelihood, type RankedEntry } from "../../utils/search/mixed";
import type { SearchEntry } from "../../entity/media/SearchEntry";
import { peekArtistImage } from "../../utils/artistImage";
import { requireAuthToken } from "../../utils/requireAuth";
import { consumeRateLimit } from "../../utils/rateLimit";
import type { MediaInfo } from "../../entity/media/MediaInfo";
import type { ArtistInfo } from "../../entity/media/ArtistInfo";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

// a search that is not stored yet asks MusicBrainz, so an authenticated account could
// otherwise use Nafyn as a free proxy to hammer those upstreams - and get Nafyn's own IP blocked there
const MAX_SEARCHES = 60;

const SEARCH_WINDOW_MS = 60 * 1000;

type Filter = "album" | "track" | "artist" | "all";

defineRouteMeta({
    openAPI: {
        description: "Search MusicBrainz for albums, tracks, and/or artists. `results` is ONE list of all three kinds, the most likely answer first and the least likely last; `albums`, `tracks` and `artists` hold the same rows per kind. Albums and tracks are normalized, filtered (Official releases only - tracks need a digital one - no bootlegs/compilations, and no Deluxe/Remaster/Live/Remix editions or versions unless the query says so - a track is still found on a Deluxe album) and ranked; results with a front cover come first within their kind. At most one result has `bestResult: true`. Free text may name the artist and the title together, in any order, with words left out or misspelled (\"lovejoy one trick\"). Answers are stored: a repeated search is served at once and refreshed in the background when old, and one naming a known title and artist may be answered from the local index before MusicBrainz is asked (nothing is then flagged `bestResult`). When `filter` is `all`, the best result is an album and its tracklist is already known (otherwise it is fetched for a later search), the response is about that album: `artists` is every artist credited on it (featurings included) and `tracks` starts with all of its tracks, in order (flagged `from_album`), followed by the other matching tracks.",
        tags: ["search"],
        operationId: "search",
        parameters: [
            {
                name: "q",
                in: "query",
                required: true,
                description: "Free-text search query. Optional when `title` or `artist` is given. \"Artist - Title\" is tried in both orders.",
                schema: { type: "string" }
            },
            {
                name: "title",
                in: "query",
                required: false,
                description: "Song or album title. Takes precedence over the title part of `q`.",
                schema: { type: "string" }
            },
            {
                name: "artist",
                in: "query",
                required: false,
                description: "Artist name (any language: aliases are matched).",
                schema: { type: "string" }
            },
            {
                name: "upc",
                in: "query",
                required: false,
                description: "UPC-A/EAN-13 barcode (12 or 13 digits, valid check digit) of the album. Strong identity evidence for `albums`; needs `title` and `artist` as fallback. An invalid code is ignored.",
                schema: { type: "string" }
            },
            {
                name: "isrc",
                in: "query",
                required: false,
                description: "ISRC of the track (12 characters, hyphens allowed). Strong identity evidence for `tracks`; needs `title` and `artist` as fallback. An invalid code is ignored.",
                schema: { type: "string" }
            },
            {
                name: "filter",
                in: "query",
                required: false,
                description: "Restrict results to one result type, defaults to `all`",
                schema: { type: "string", enum: ["album", "track", "artist", "all"] }
            },
            {
                name: "limit",
                in: "query",
                required: false,
                description: `Max results per category, defaults to ${DEFAULT_LIMIT}, capped at ${MAX_LIMIT}`,
                schema: { type: "number" }
            },
            {
                name: "offset",
                in: "query",
                required: false,
                description: "Offset into the ranked list, defaults to 0",
                schema: { type: "number" }
            }
        ],
        responses: {
            "200": {
                description: "",
                content: {
                    "application/json": {
                        schema: {
                            type: "object",
                            required: ["results", "albums", "tracks", "artists"],
                            properties: {
                                results: {
                                    type: "array",
                                    description: "Every kind in one ranking, most likely first. Honors `filter` (a single kind when it is not `all`)",
                                    items: { $ref: "#/components/schemas/SearchEntry" }
                                },
                                albums: {
                                    type: "array",
                                    items: { $ref: "#/components/schemas/MediaInfo" }
                                },
                                tracks: {
                                    type: "array",
                                    items: { $ref: "#/components/schemas/MediaInfo" }
                                },
                                artists: {
                                    type: "array",
                                    items: { $ref: "#/components/schemas/ArtistInfo" }
                                }
                            }
                        }
                    }
                }
            },
            "400": {
                description: "Nothing to search for (`q`, `title` or `artist`), or `upc`/`isrc` without both `title` and `artist`",
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/NuxtError" }
                    }
                }
            },
            "401": {
                description: "Not authenticated",
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/NuxtError" }
                    }
                }
            },
            "503": {
                description: "MusicBrainz is unreachable or overloaded",
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/NuxtError" }
                    }
                }
            }
        },
        $global: {
            components: {
                schemas: {
                    SearchEntry: {
                        type: "object",
                        required: ["kind", "relevance", "media", "artist"],
                        properties: {
                            kind: { type: "string", enum: ["track", "album", "artist"] },
                            relevance: { type: "number", description: "0..1 (above 1 with a UPC/ISRC match): how well the row matches the query, comparable across kinds" },
                            media: { type: "object", nullable: true, description: "The track or album (a `MediaInfo`); null for an artist" },
                            artist: { type: "object", nullable: true, description: "The artist (an `ArtistInfo`); null for a track or an album" }
                        }
                    },
                    MediaInfo: {
                        type: "object",
                        required: ["id", "title", "artist", "album", "type", "coverArt", "releaseDate", "inLibrary", "duration", "label"],
                        properties: {
                            id: { type: "string", description: "MusicBrainz ID (recording or release-group)" },
                            title: { type: "string" },
                            artist: {
                                type: ["object", "string"],
                                oneOf: [
                                    { $ref: "#/components/schemas/ArtistInfo" },
                                    { type: "string" }
                                ]
                            },
                            album: {
                                type: "object",
                                nullable: true,
                                properties: {
                                    id: { type: "string", nullable: true },
                                    type: { type: "string", enum: ["album", "ep"], nullable: true },
                                    title: { type: "string", nullable: true }
                                }
                            },
                            type: { type: "string", enum: ["album", "ep", "track"], nullable: true },
                            coverArt: { type: "string", nullable: true },
                            imageColors: { type: "array", items: { type: "string" }, description: "Dominant colors extracted from `coverArt`, most-dominant first; only present on single-item lookups (getTrack/getTrackByIsrc)" },
                            textColor: { type: "string", description: "Black or white, whichever contrasts best (WCAG) against `imageColors[0]`; only present alongside `imageColors`" },
                            releaseDate: { type: "string", format: "date-time", nullable: true },
                            inLibrary: { type: "boolean", nullable: true },
                            duration: { type: "number", description: "Seconds" },
                            label: { type: "string", nullable: true },
                            relations: {
                                type: "object",
                                description: "Cross-service identifiers, only present on some lookups",
                                properties: {
                                    amId: { type: "string", description: "Apple Music identifier" }
                                }
                            },
                            bestResult: {
                                type: "boolean",
                                description: "Only on album/track search results. True on at most one result: the top-ranked one, when it clears the minimum score, has a front cover or an exact UPC/ISRC match, and clearly beats the runner-up. False everywhere when the top results are too close to call."
                            },
                            match: { $ref: "#/components/schemas/SearchMatch" }
                        }
                    },
                    SearchMatch: {
                        type: "object",
                        description: "Score breakdown of an album/track search result",
                        required: ["title", "artist", "relevance", "exactness", "sources", "flags", "hasFrontCover"],
                        properties: {
                            title: { type: "number", description: "Containment score of the title, 0..1 (1 when no title was given)" },
                            artist: { type: "number", description: "Best artist similarity over name, aliases and sort names, 0..1 (1 when no artist was given)" },
                            relevance: { type: "number", description: "Weighted title/artist score plus corroboration and UPC/ISRC bonuses, may exceed 1" },
                            exactness: { type: "number", description: "Levenshtein ratio of the normalized titles, 0..1" },
                            sources: { type: "number", description: "How many independent searches found this result" },
                            hasFrontCover: { type: "boolean", description: "The best qualifying release has a front cover. Results with one rank first." },
                            flags: {
                                type: "array",
                                items: { type: "string", enum: ["upc_match", "isrc_match", "code_contradiction", "artist_only", "swapped_order", "transliterated", "artist_in_query", "from_album", "no_front_cover"] }
                            }
                        }
                    }
                }
            }
        }
    },
});

function toArtistInfo(artist: ArtistHit): ArtistInfo {
    return {
        name: artist.name,
        musicbrainzId: artist.id,
        description: artist.disambiguation || null,
        image: null
    };
}

// The picture is only used where ArtistBox.vue renders it (the top-level "artists" results), and finding one
// takes up to three upstream calls per artist - far too slow to hold a search for. So the response carries the
// pictures already known and the page asks GET /artist/{aid}/image for the rest.
function withKnownImage(info: ArtistInfo): ArtistInfo {
    const image = info.musicbrainzId ? peekArtistImage(info.musicbrainzId) : null;
    return image ? { ...info, image } : info;
}

function parseReleaseDate(date: string | null): Date | null {
    if (!date) return null;
    const parsed = new Date(date);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function toArtist(result: SearchResult): ArtistInfo {
    return { name: result.artist.name, musicbrainzId: result.artist.id ?? "", description: null, image: null };
}

function toMatch(result: SearchResult) {
    return { ...result.match, hasFrontCover: result.hasFrontCover };
}

function albumToMediaInfo(result: SearchResult): SearchMediaInfo {
    const primaryType = result.primaryType?.toLowerCase();

    return {
        id: result.id,
        title: result.title,
        artist: toArtist(result),
        album: null,
        type: primaryType === "album" || primaryType === "ep" ? primaryType : null,
        coverArt: `https://coverartarchive.org/release-group/${result.id}/front-250`,
        releaseDate: parseReleaseDate(result.releaseDate),
        inLibrary: false,
        duration: 0,
        label: null,
        bestResult: result.bestResult,
        match: toMatch(result)
    };
}

function trackToMediaInfo(result: SearchResult): SearchMediaInfo {
    const albumType = result.primaryType?.toLowerCase();

    return {
        id: result.id,
        title: result.title,
        artist: toArtist(result),
        album: {
            title: result.releaseTitle,
            id: result.albumId,
            type: albumType === "album" || albumType === "ep" ? albumType : null
        },
        type: "track",
        coverArt: result.releaseId ? `https://coverartarchive.org/release/${result.releaseId}/front-250` : null,
        releaseDate: parseReleaseDate(result.releaseDate),
        inLibrary: false,
        duration: result.length ? Math.round(result.length / 1000) : 0,
        label: null,
        bestResult: result.bestResult,
        match: toMatch(result)
    };
}

type SearchMediaInfo = Omit<MediaInfo, "relations"> & { bestResult: boolean, match: ReturnType<typeof toMatch> };

// a track of the album that came back as the best result, shaped like any other track result
function albumTrackToMediaInfo(track: AlbumContents["tracks"][number], album: AlbumContents, best: SearchResult): SearchMediaInfo {
    return {
        id: track.id,
        title: track.title,
        artist: { name: track.artist.name, musicbrainzId: track.artist.id ?? "", description: null, image: null },
        album: { title: album.albumTitle, id: album.albumId, type: album.albumType },
        type: "track",
        coverArt: `https://coverartarchive.org/release/${album.releaseId}/front-250`,
        releaseDate: parseReleaseDate(track.releaseDate ?? album.releaseDate),
        inLibrary: false,
        duration: track.length ? Math.round(track.length / 1000) : 0,
        label: null,
        bestResult: false,
        match: { ...toMatch(best), title: 1, artist: 1, exactness: 1, sources: 1, flags: ["from_album"] }
    };
}

/**
 * The best-result album's tracks and artists, or null when there is none to speak of (no confident album, or its
 * tracklist is not known yet - the plain results are then still a good answer).
 */
async function albumOfBestResult(albums: SearchResult[]): Promise<{ album: AlbumContents, best: SearchResult } | null> {
    const best = albums.find((result) => result.bestResult);
    if (!best) return null;
    const album = await peekAlbumContents(best.id);
    return album ? { album, best } : null;
}

function round(value: number): number {
    return Math.round(value * 10_000) / 10_000;
}

function param(value: unknown): string {
    return (typeof value === "string" ? value.trim() : "").slice(0, 200);
}

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);

    const rateLimit = consumeRateLimit(`search:${userId}`, MAX_SEARCHES, SEARCH_WINDOW_MS);
    if (!rateLimit.allowed) {
        setResponseHeader(event, "Retry-After", rateLimit.retryAfterSeconds);
        throw createError({ statusCode: 429, statusMessage: "Too many searches, slow down" });
    }

    const query = getQuery(event);
    const input: SearchInput = {
        q: param(query?.q),
        title: param(query?.title),
        artist: param(query?.artist),
        upc: param(query?.upc),
        isrc: param(query?.isrc)
    };
    const filter: Filter = query?.filter === "album" || query?.filter === "track" || query?.filter === "artist" ? query.filter : "all";

    if (!input.q && !input.title && !input.artist) {
        throw createError({ statusCode: 400, statusMessage: "Missing search query: give `q`, `title` or `artist`" });
    }
    // a code is evidence, not the whole request: when it fails to match, title + artist are what gets searched
    if ((input.upc || input.isrc) && (!input.title || !input.artist)) {
        throw createError({ statusCode: 400, statusMessage: "`upc` and `isrc` need `title` and `artist` as a fallback" });
    }

    // clamped on both ends: a negative or fractional limit went straight to MusicBrainz and came back a 500
    const limit = Math.min(Math.max(Math.trunc(Number(query?.limit)) || DEFAULT_LIMIT, 1), MAX_LIMIT);
    const offset = Math.min(Math.max(Math.trunc(Number(query?.offset)) || 0, 0), 10_000);

    const catalog = getCatalogDeps();
    const deps = catalog.search;
    const artistText = input.artist || input.q || input.title || "";
    const works = async (kind: "album" | "track") => (await cachedWorks(kind, input, catalog)).slice(offset, offset + limit);

    try {
        // turns in MusicBrainz' queue are taken per account
        const [albums, tracks, artists] = await withMusicBrainzContext({ key: userId }, () => Promise.all([
            filter === "all" || filter === "album" ? works("album") : null,
            filter === "all" || filter === "track" ? works("track") : null,
            filter === "all" || filter === "artist" ? cachedArtists(artistText, limit, offset, catalog) : null
        ]));

        // an album is the answer: what is on it is the answer too (first page only, `offset` pages through the rest)
        const content = filter === "all" && albums && offset === 0 ? await albumOfBestResult(albums) : null;

        const albumInfos: SearchMediaInfo[] = albums ? albums.map(albumToMediaInfo) : [];
        let trackInfos: SearchMediaInfo[] = tracks ? tracks.map(trackToMediaInfo) : [];
        let artistInfos: ArtistInfo[];
        let onAlbum: SearchMediaInfo[] = [];
        // the artists in the order they are ranked, each with how well it matches
        let rankedArtists: Array<RankedEntry<ArtistInfo>>;
        if (content) {
            onAlbum = content.album.tracks.map((track) => albumTrackToMediaInfo(track, content.album, content.best));
            const seen = new Set(onAlbum.map((track) => track.id));
            // the album's tracks are never cut by `limit`; the other matches fill what is left of it
            trackInfos = [...onAlbum, ...trackInfos.filter((track) => !seen.has(track.id))].slice(0, Math.max(limit, onAlbum.length));
            artistInfos = content.album.artists.map((artist) =>
                withKnownImage({ name: artist.name, musicbrainzId: artist.id, description: artist.disambiguation, image: null }));
            // the album's own people: right behind the album and its tracks
            rankedArtists = artistInfos.map((artist) => ({ kind: "artist", relevance: content.best.match.relevance * 0.9, item: artist }));
        } else {
            const hits = artists ?? [];
            artistInfos = hits.map(toArtistInfo).map(withKnownImage);
            rankedArtists = hits
                .map((hit, index) => ({ kind: "artist" as const, relevance: artistRelevance(artistText, hit, deps.config), item: artistInfos[index]! }))
                // a typed name pulls in lots of look-alikes from MusicBrainz' artist search: in the list, only the real matches
                .filter((entry) => filter === "artist" || entry.relevance >= deps.config.minRelevance);
            // stable: look-alikes that score the same keep MusicBrainz' own order
            rankedArtists.sort((a, b) => Math.round(b.relevance * 1000) - Math.round(a.relevance * 1000));
            artistInfos = rankedArtists.map((entry) => entry.item);
        }

        const rowOf = (media: SearchMediaInfo): RankedEntry<SearchEntry> => ({
            kind: media.type === "track" ? "track" : "album",
            relevance: media.match.relevance,
            item: { kind: media.type === "track" ? "track" : "album", relevance: media.match.relevance, media, artist: null }
        });
        const artistRow = (entry: RankedEntry<ArtistInfo>): RankedEntry<SearchEntry> => ({
            kind: "artist",
            relevance: entry.relevance,
            item: { kind: "artist", relevance: round(entry.relevance), media: null, artist: entry.item }
        });

        const onAlbumIds = new Set(onAlbum.map((track) => track.id));
        const bestAlbum = content ? albumInfos.find((album) => album.id === content.best.id) ?? null : null;
        const merged = mergeByLikelihood(
            albumInfos.filter((album) => album !== bestAlbum).map(rowOf),
            trackInfos.filter((track) => !onAlbumIds.has(track.id)).map(rowOf),
            rankedArtists.map(artistRow)
        );
        // the best album is the answer, and what is on it is the answer too: they lead, whatever else matched
        const lead: Array<RankedEntry<SearchEntry>> = bestAlbum ? [rowOf(bestAlbum), ...onAlbum.map(rowOf)] : [];

        return {
            results: [...lead, ...merged].map((entry) => ({ ...entry.item, relevance: round(entry.item.relevance) })),
            albums: albumInfos,
            tracks: trackInfos,
            artists: artistInfos
        };
    } catch (error) {
        if (error instanceof MusicBrainzError) {
            setResponseHeader(event, "Retry-After", 30);
            throw createError({ statusCode: 503, statusMessage: "MusicBrainz is unavailable, try again later" });
        }
        throw error;
    }
});
