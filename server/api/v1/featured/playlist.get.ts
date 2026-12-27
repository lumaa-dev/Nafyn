import { getFeaturedPlaylist, FEATURED_PLAYLIST_ID } from "~~/server/core/featured";
import { paginated, parsePagination } from "~~/server/utils/pagination";

defineRouteMeta({
    openAPI: {
        description: "The Featured Tracks playlist: every track ever featured, newest feature first, each once (a track featured again moves to the top). Read-only by design - it is not a row in the playlists table, so no playlist endpoint (and no admin) can rename, reorder, add to, empty or delete it. Every entry can be played by any logged-in account.",
        tags: ["featured"],
        operationId: "getFeaturedPlaylist",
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
            }
        ],
        responses: {
            "200": {
                description: "",
                content: {
                    "application/json": {
                        schema: {
                            type: "object",
                            required: ["id", "duration", "items", "page", "limit", "total", "hasMore"],
                            properties: {
                                id: { type: "string", example: "featured", description: "Virtual identifier" },
                                duration: { type: "integer", description: "Length of the whole playlist, in seconds" },
                                items: { type: "array", items: { $ref: "#/components/schemas/FeaturedEntry" } },
                                page: { type: "integer" },
                                limit: { type: "integer" },
                                total: { type: "integer" },
                                hasMore: { type: "boolean" }
                            }
                        }
                    }
                }
            },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        },
        $global: {
            components: {
                schemas: {
                    FeaturedEntry: {
                        type: "object",
                        required: ["position", "featuredId", "featuredAt", "title", "media", "inLibrary"],
                        properties: {
                            position: { type: "integer", description: "0-based, newest feature first" },
                            featuredId: { type: "string" },
                            featuredAt: { type: "integer", format: "int64" },
                            title: { type: "string", description: "The title it was featured with" },
                            suggestedBy: { $ref: "#/components/schemas/FeaturedSuggester", nullable: true },
                            media: { $ref: "#/components/schemas/MediaRow" },
                            inLibrary: { type: "boolean", description: "This very track is in the caller's library" }
                        }
                    }
                }
            }
        }
    }
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    const pagination = parsePagination(event, 100);
    const { entries, total, duration } = await getFeaturedPlaylist(userId, pagination.limit, pagination.offset);
    return { id: FEATURED_PLAYLIST_ID, duration, ...paginated(entries, total, pagination) };
});
