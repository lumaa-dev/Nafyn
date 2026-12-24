import { countSubscriptions, listSubscriptions } from "~~/server/core/releaseSubscriptions";
import { paginated, parsePagination } from "~~/server/utils/pagination";

defineRouteMeta({
    openAPI: {
        description: "List the unreleased albums/tracks the currently authenticated user follows, upcoming first. Delivered ones stay listed (with `notifiedAt` set) for 30 days",
        tags: ["subscriptions"],
        operationId: "listReleaseSubscriptions",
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
                                items: { type: "array", items: { $ref: "#/components/schemas/ReleaseSubscription" } },
                                page: { type: "integer" },
                                limit: { type: "integer" },
                                total: { type: "integer", description: "Total number of items across every page" },
                                hasMore: { type: "boolean", description: "Whether a further page exists" }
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
                    ReleaseSubscription: {
                        type: "object",
                        required: ["id", "musicbrainzId", "type", "title", "artistName", "coverArt", "releaseDate", "timezone", "releaseAt", "notifiedAt", "createdAt"],
                        properties: {
                            id: { type: "string" },
                            musicbrainzId: { type: "string" },
                            type: { type: "string", enum: ["album", "track"] },
                            title: { type: "string", nullable: true },
                            artistName: { type: "string", nullable: true },
                            coverArt: { type: "string", nullable: true },
                            releaseDate: { type: "string", format: "date" },
                            timezone: { type: "string", description: "IANA timezone the release moment is computed in" },
                            releaseAt: { type: "number", description: "Unix timestamp (milliseconds) of local midnight on releaseDate" },
                            notifiedAt: { type: "number", nullable: true },
                            createdAt: { type: "number" }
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
        listSubscriptions(userId, pagination.limit, pagination.offset),
        countSubscriptions(userId)
    ]);
    return paginated(items, total, pagination);
});
