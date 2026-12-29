import { disconnectDiscord } from "~~/server/core/discordPresence";

defineRouteMeta({
    openAPI: {
        description: "Disconnect the Discord account: its Rich Presence disappears, Nafyn gives the authorization back to Discord and forgets the account",
        tags: ["user"],
        operationId: "disconnectDiscord",
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", properties: { removed: { type: "boolean" } } } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    return { removed: await disconnectDiscord(userId) };
});
