// every media row across every user's library, view-only for MANAGE_MUSIC users (streaming still enforces per-owner access)
import { getAllMediaWithOwners, countAllMedia } from "~~/server/core/library";
import { listUsers, getPermissionsById } from "~~/server/core/users";
import { hasPermission, Permission } from "~~/server/entity/Permission";
import { parsePagination, paginated } from "~~/server/utils/pagination";

defineRouteMeta({
    openAPI: {
        description: "List every media row across every user's library, with who has it, paginated. Requires MANAGE_MUSIC",
        tags: ["library"],
        operationId: "getAllLibraryMedia",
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
                name: "user",
                in: "query",
                required: false,
                description: "Only what this account (an ID, see GET /api/v1/library/owners) has in its library",
                schema: { type: "string" }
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
                                items: {
                                    type: "array",
                                    items: {
                                        type: "object",
                                        allOf: [
                                            { $ref: "#/components/schemas/MediaRow" },
                                            {
                                                type: "object",
                                                required: ["owners"],
                                                properties: {
                                                    owners: {
                                                        type: "array",
                                                        items: {
                                                            type: "object",
                                                            required: ["userId", "username", "displayName", "avatar"],
                                                            properties: {
                                                                userId: { type: "string" },
                                                                username: { type: "string" },
                                                                displayName: { type: ["string", "null"] },
                                                                avatar: { type: ["string", "null"], description: "Version of the profile picture (GET /api/v1/user/{id}/avatar), null = none" }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        ]
                                    }
                                },
                                page: { type: "integer" },
                                limit: { type: "integer" },
                                total: { type: "integer" },
                                hasMore: { type: "boolean" }
                            }
                        }
                    }
                }
            },
            "401": {
                description: "Not authenticated, or missing MANAGE_MUSIC permission",
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/NuxtError" }
                    }
                }
            }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);

    if (!hasPermission(await getPermissionsById(userId) ?? 0, Permission.MANAGE_MUSIC)) {
        throw createError({ statusCode: 401, statusMessage: "Unsufficient permissions" });
    }

    const pagination = parsePagination(event);
    const { user } = getQuery(event);
    const ownedBy = typeof user === "string" && user ? user : null;
    const [media, total, allUsers] = await Promise.all([
        getAllMediaWithOwners(pagination.limit, pagination.offset, ownedBy),
        countAllMedia(ownedBy),
        listUsers()
    ]);
    const usersById = new Map(allUsers.map((u) => [u.id, u]));

    const items = media.map(({ ownerIds, ...row }) => ({
        ...row,
        owners: ownerIds.map((id) => {
            const owner = usersById.get(id);
            return { userId: id, username: owner?.username ?? "unknown", displayName: owner?.displayName ?? null, avatar: owner?.avatar ?? null };
        })
    }));

    return paginated(items, total, pagination);
});
