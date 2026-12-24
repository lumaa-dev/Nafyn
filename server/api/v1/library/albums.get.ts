import { getAlbumsOfUser, countAlbumsOfUser } from "~~/server/core/library";
import { parseLibraryListQuery } from "~~/server/utils/libraryListQuery";
import { parsePagination, paginated } from "~~/server/utils/pagination";

defineRouteMeta({
    openAPI: {
        description: "List every album the requesting user owns at least one track from, aggregated from their library, paginated",
        tags: ["library"],
        operationId: "getLibraryAlbums",
        parameters: [
            {
                name: "page",
                in: "query",
                required: false,
                description: "1-indexed page number, defaults to 1",
                schema: { type: "integer", minimum: 1, default: 1 }
            },
            {
                name: "limit",
                in: "query",
                required: false,
                description: "Items per page, defaults to 50, capped at 200",
                schema: { type: "integer", minimum: 1, maximum: 200, default: 50 }
            },
            {
                name: "q",
                in: "query",
                required: false,
                description: "Search text: every word has to be found in the title, artist or album",
                schema: { type: "string", maxLength: 100 }
            },
            {
                name: "sort",
                in: "query",
                required: false,
                description: "`added` (recently added, default), `title` (A-Z), `artist` (A-Z) or `released` (newest release first)",
                schema: { type: "string", enum: ["added", "title", "artist", "released"], default: "added" }
            }
        ],
        responses: {
            "200": {
                description: "",
                content: {
                    "application/json": {
                        schema: {
                            type: "object",
                            required: ["items", "page", "limit", "total", "hasMore"],
                            properties: {
                                items: { type: "array", items: { $ref: "#/components/schemas/AlbumRow" } },
                                page: { type: "integer" },
                                limit: { type: "integer" },
                                total: { type: "integer", description: "Total number of items across every page" },
                                hasMore: { type: "boolean", description: "Whether a further page exists" }
                            }
                        }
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
            }
        },
        $global: {
            components: {
                schemas: {
                    AlbumRow: {
                        type: "object",
                        required: ["id", "mbId", "title", "artistName", "artistMbid", "coverArt", "releaseDate", "duration", "trackCount", "addedAt"],
                        properties: {
                            id: { type: "string", description: "MusicBrainz release-group ID" },
                            mbId: { type: "string", description: "MusicBrainz recording ID of one of the album's owned tracks" },
                            title: { type: "string" },
                            artistName: { type: "string" },
                            artistMbid: { type: "string", nullable: true },
                            coverArt: { type: "string", nullable: true },
                            releaseDate: { type: "number", nullable: true, description: "Unix timestamp (seconds)" },
                            duration: { type: "number", description: "Combined seconds of all owned tracks from this album" },
                            trackCount: { type: "number", description: "Number of owned tracks from this album" },
                            addedAt: { type: "number", description: "Unix timestamp (milliseconds) the earliest owned track from this album was added" }
                        }
                    }
                }
            }
        }
    },
});

export default defineEventHandler(async (event) => {
  const { sub: userId } = await requireAuthToken(event);
  const pagination = parsePagination(event);
  const options = parseLibraryListQuery(event);

  const [items, total] = await Promise.all([
    getAlbumsOfUser(userId, pagination.limit, pagination.offset, options),
    countAlbumsOfUser(userId, options)
  ]);
  return paginated(items, total, pagination);
})
