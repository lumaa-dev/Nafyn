import { countInbox } from "~~/server/core/inbox";
import { requireAuthToken } from "~~/server/utils/requireAuth";

defineRouteMeta({
    openAPI: {
        description: "How many of the caller's notifications are unread (the badge on the notifications button and the app icon)",
        tags: ["notifications"],
        operationId: "getUnreadNotificationCount",
        responses: {
            "200": {
                description: "",
                content: { "application/json": { schema: { type: "object", required: ["unread"], properties: { unread: { type: "integer" } } } } }
            },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    return { unread: await countInbox(userId, true) };
});
