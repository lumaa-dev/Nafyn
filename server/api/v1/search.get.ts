import { MusicBrainzError, withMusicBrainzContext } from "../../utils/musicbrainzRepository";
import { getMusicBrainzRepository } from "../../utils/musicbrainz";
import { parseSearchKind, searchMusicBrainz } from "../../utils/musicbrainzSearch";
import { peekArtistImage } from "../../utils/artistImage";
import { requireAuthToken } from "../../utils/requireAuth";
import { consumeRateLimit } from "../../utils/rateLimit";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

// every search asks MusicBrainz, so an authenticated account could otherwise use Nafyn as a free proxy to hammer it -
// and get Nafyn's own IP blocked there
const MAX_SEARCHES = 60;

const SEARCH_WINDOW_MS = 60 * 1000;

defineRouteMeta({
    openAPI: {
        description: "Search MusicBrainz for ONE kind of result: albums, artists or tracks. The text is sent to MusicBrainz as typed (its plain-text search) and the answer is returned in MusicBrainz' order, nothing added, removed or moved. The rows are in `results`, and once more in the list of their kind (`albums`, `artists` or `tracks`); the other two are empty. When `q` is an ISRC (hyphens allowed), the rows are the tracks carrying that code, whatever `filter` says.",
        tags: ["search"],
        operationId: "search",
        parameters: [
            {
                name: "q",
                in: "query",
                required: true,
                description: "What to search for, as typed (at most 200 characters)",
                schema: { type: "string" }
            },
            {
                name: "filter",
                in: "query",
                required: false,
                description: "The kind of result: a MusicBrainz release-group, artist or recording. Defaults to `album`, also for an unknown value",
                schema: { type: "string", enum: ["album", "artist", "track"], default: "album" }
            },
            {
                name: "limit",
                in: "query",
                required: false,
                description: "Max results, defaults to 20, capped at 50",
                schema: { type: "number" }
            },
            {
                name: "offset",
                in: "query",
                required: false,
                description: "How many results to skip, defaults to 0",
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
                                    description: "The rows, in MusicBrainz' order",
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
                description: "Nothing to search for (`q`)",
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
                            relevance: { type: "number", description: "MusicBrainz' own score for the row, 0..1" },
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
                            imageColors: {
                                type: "array",
                                items: { type: "string" },
                                description: "Dominant colors extracted from `coverArt`, most-dominant first; only present on single-item lookups (getTrack/getTrackByIsrc)"
                            },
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
                            }
                        }
                    }
                }
            }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);

    const rateLimit = consumeRateLimit(`search:${userId}`, MAX_SEARCHES, SEARCH_WINDOW_MS);
    if (!rateLimit.allowed) {
        setResponseHeader(event, "Retry-After", rateLimit.retryAfterSeconds);
        throw createError({ statusCode: 429, statusMessage: "Too many searches, slow down" });
    }

    const query = getQuery(event);
    const text = typeof query.q === "string" ? query.q.trim().slice(0, 200) : "";
    if (!text) {
        throw createError({ statusCode: 400, statusMessage: "Missing search query: give `q`" });
    }
    const kind = parseSearchKind(query.filter);

    // clamped on both ends: a negative or fractional limit went straight to MusicBrainz and came back a 500
    const limit = Math.min(Math.max(Math.trunc(Number(query.limit)) || DEFAULT_LIMIT, 1), MAX_LIMIT);
    const offset = Math.min(Math.max(Math.trunc(Number(query.offset)) || 0, 0), 10_000);

    try {
        // turns in MusicBrainz' queue are taken per account
        const results = await withMusicBrainzContext({ key: userId }, () => searchMusicBrainz(getMusicBrainzRepository(), kind, text, limit, offset));

        // finding an artist's picture takes up to three upstream calls, far too slow to hold a search for: the response
        // carries the pictures already known and the page asks GET /artist/{aid}/image for the rest
        for (const { artist } of results) {
            if (artist) artist.image = peekArtistImage(artist.musicbrainzId) ?? null;
        }

        return {
            results,
            albums: results.flatMap((entry) => entry.kind === "album" ? [entry.media!] : []),
            tracks: results.flatMap((entry) => entry.kind === "track" ? [entry.media!] : []),
            artists: results.flatMap((entry) => entry.artist ? [entry.artist] : [])
        };
    } catch (error) {
        if (error instanceof MusicBrainzError) {
            // not something MusicBrainz can search for
            if (error.status === 400) return { results: [], albums: [], tracks: [], artists: [] };
            setResponseHeader(event, "Retry-After", 30);
            throw createError({ statusCode: 503, statusMessage: "MusicBrainz is unavailable, try again later" });
        }
        throw error;
    }
});
