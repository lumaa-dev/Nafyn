import { getNotificationSettings } from "~~/server/core/featured";

defineRouteMeta({
    openAPI: {
        description: "The caller's account-wide notification preferences (the same on every device). `featured`: be notified when someone features a track on Discover (on by default).",
        tags: ["user"],
        operationId: "getNotificationSettings",
        responses: {
            "200": { description: "", content: { "application/json": { schema: { $ref: "#/components/schemas/NotificationSettings" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        },
        $global: {
            components: {
                schemas: {
                    NotificationSettings: {
                        type: "object",
                        required: ["featured"],
                        properties: {
                            featured: { type: "boolean", description: "Notified (inbox + push) when someone features a track" }
                        }
                    }
                }
            }
        }
    }
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    return await getNotificationSettings(userId);
});
