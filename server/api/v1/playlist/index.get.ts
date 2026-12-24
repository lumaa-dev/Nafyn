import { getPlaylistsForUser, countPlaylistsForUser } from "~~/server/core/playlists";
import { parsePagination, paginated } from "~~/server/utils/pagination";

defineRouteMeta({
    openAPI: {
        description: "List playlists owned by, or shared with, the requesting user, paginated",
        tags: ["playlist"],
        operationId: "getPlaylists",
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
                            required: ["items", "page", "limit", "total", "hasMore"],
                            properties: {
                                items: { type: "array", items: { $ref: "#/components/schemas/PlaylistRow" } },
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
                    PlaylistRow: {
                        type: "object",
                        required: ["id", "ownerId", "title", "description", "privacy", "image", "sortMode", "createdAt", "updatedAt"],
                        properties: {
                            id: { type: "string" },
                            ownerId: { type: "string" },
                            title: { type: "string" },
                            description: { type: "string", nullable: true },
                            privacy: { type: "string", enum: ["public", "private"] },
                            image: { type: "string", nullable: true, description: "Cache-busting version stamp; the actual image is served from GET /playlist/{pid}/image" },
                            sortMode: { type: "string", enum: ["manual", "title", "artist", "addedBy", "duration"] },
                            createdAt: { type: "number", description: "Unix timestamp (milliseconds)" },
                            updatedAt: { type: "number", description: "Unix timestamp (milliseconds)" }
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

    const [items, total] = await Promise.all([
        getPlaylistsForUser(userId, pagination.limit, pagination.offset),
        countPlaylistsForUser(userId)
    ]);
    return paginated(items, total, pagination);
});
