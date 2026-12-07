import { getPermissionsById, listUsers } from "~~/server/core/users";
import { hasPermission, Permission } from "~~/server/entity/Permission";
import { requireAuthToken } from "~~/server/utils/requireAuth";

defineRouteMeta({
    openAPI: {
        description: "Every account a hand-written notification can be sent to (the caller's own included), by username. Requires CREATE_NOTIFICATIONS",
        tags: ["notifications"],
        operationId: "getNotificationRecipients",
        responses: {
            "200": {
                description: "",
                content: {
                    "application/json": {
                        schema: {
                            type: "array",
                            items: {
                                type: "object",
                                required: ["id", "username"],
                                properties: {
                                    id: { type: "string" },
                                    username: { type: "string" },
                                    displayName: { type: "string", nullable: true },
                                    avatar: { type: "string", nullable: true, description: "Avatar version token; the picture is GET /user/{id}/avatar" }
                                }
                            }
                        }
                    }
                }
            },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "403": { description: "Missing CREATE_NOTIFICATIONS", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    if (!hasPermission(await getPermissionsById(userId) ?? 0, Permission.CREATE_NOTIFICATIONS)) {
        throw createError({ statusCode: 403, statusMessage: "Unsufficient permissions" });
    }
    // nothing but what a name picker needs: never permissions or linked accounts
    return (await listUsers()).map((user) => ({ id: user.id, username: user.username, displayName: user.displayName, avatar: user.avatar }));
});
