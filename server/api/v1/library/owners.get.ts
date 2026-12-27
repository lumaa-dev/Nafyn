import { getStorageByUser } from "~~/server/core/library";
import { getPermissionsById, getUsersByIds } from "~~/server/core/users";
import { hasPermission, Permission } from "~~/server/entity/Permission";

defineRouteMeta({
    openAPI: {
        description: "The accounts that have at least one track in their library (id, username, display name, avatar, track count), sorted by name: the choices of GET /api/v1/library/all's `user` filter. Needs MANAGE_MUSIC",
        tags: ["library"],
        operationId: "getLibraryOwners",
        responses: {
            "200": {
                description: "",
                content: {
                    "application/json": {
                        schema: {
                            type: "array",
                            items: {
                                type: "object",
                                properties: {
                                    id: { type: "string" },
                                    username: { type: "string" },
                                    displayName: { type: ["string", "null"] },
                                    avatar: { type: ["string", "null"] },
                                    tracks: { type: "integer" }
                                },
                                required: ["id", "username", "displayName", "avatar", "tracks"]
                            }
                        }
                    }
                }
            },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "403": { description: "Missing MANAGE_MUSIC", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    if (!hasPermission(await getPermissionsById(userId) ?? 0, Permission.MANAGE_MUSIC)) {
        throw createError({ statusCode: 403, statusMessage: "Missing permission" });
    }

    const tracks = new Map((await getStorageByUser()).map((row) => [row.userId, row.tracks]));
    const users = await getUsersByIds([...tracks.keys()]);
    return users
        .map((user) => ({ id: user.id, username: user.username, displayName: user.displayName, avatar: user.avatar, tracks: tracks.get(user.id) ?? 0 }))
        .sort((a, b) => (a.displayName || a.username).localeCompare(b.displayName || b.username));
});
