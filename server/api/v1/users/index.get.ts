import { listUsers, countUsers, getPermissionsById, getOwnerId } from "~~/server/core/users";
import { canManageUser, hasPermission, Permission } from "~~/server/entity/Permission";
import { parsePagination, paginated } from "~~/server/utils/pagination";

defineRouteMeta({
    openAPI: {
        description: "List every user account, paginated. Requires MANAGE_ACCOUNTS. Each account carries `manageable`: whether the caller may edit or delete it (PATCH/DELETE /users/{id}) - clients use it instead of re-deriving the rule",
        tags: ["users"],
        operationId: "getUsers",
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
                                items: { type: "array", items: { $ref: "#/components/schemas/ManagedUser" } },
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
                description: "Not authenticated, or missing MANAGE_ACCOUNTS permission",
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
                    ManagedUser: {
                        allOf: [
                            { $ref: "#/components/schemas/NafynUser" },
                            {
                                type: "object",
                                required: ["manageable"],
                                properties: {
                                    manageable: { type: "boolean", description: "Whether the caller may edit or delete this account" }
                                }
                            }
                        ]
                    }
                }
            }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    const actorPerms = await getPermissionsById(userId) ?? 0;

    if (!hasPermission(actorPerms, Permission.MANAGE_ACCOUNTS)) {
        throw createError({ statusCode: 401, statusMessage: "Unsufficient permissions" });
    }

    const pagination = parsePagination(event);
    const [users, total, ownerId] = await Promise.all([
        listUsers(pagination.limit, pagination.offset),
        countUsers(),
        getOwnerId()
    ]);
    // the Owner rank stays internal: only its consequence for the caller (which rows they may edit) goes out
    const items = users.map((user) => ({
        ...user,
        manageable: canManageUser(userId, actorPerms, user.id, typeof user.permissions === "number" ? user.permissions : 0, ownerId)
    }));
    return paginated(items, total, pagination);
});
