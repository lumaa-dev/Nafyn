import { setNotificationSettings } from "~~/server/core/featured";

defineRouteMeta({
    openAPI: {
        description: "Update the caller's account-wide notification preferences (synced to every device of the account).",
        tags: ["user"],
        operationId: "updateNotificationSettings",
        requestBody: {
            content: { "application/json": { schema: { type: "object", properties: { featured: { type: "boolean" } } } } }
        },
        responses: {
            "200": { description: "", content: { "application/json": { schema: { $ref: "#/components/schemas/NotificationSettings" } } } },
            "400": { description: "No changes provided", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    }
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    const body = await readBody(event).catch(() => null) as { featured?: unknown } | null;
    const featured = typeof body?.featured === "boolean" ? body.featured : undefined;
    if (featured === undefined) {
        throw createError({ statusCode: 400, statusMessage: "No changes provided" });
    }
    return await setNotificationSettings(userId, { featured });
});
