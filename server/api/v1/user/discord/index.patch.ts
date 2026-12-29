import { getDiscordAccount, setDiscordDisplay } from "~~/server/core/discordPresence";
import { isDiscordDisplay } from "~~/server/utils/discordApi";

defineRouteMeta({
    openAPI: {
        description: "Choose what follows \"Listening to\" in the Discord status. Applies at once to what is playing",
        tags: ["user"],
        operationId: "updateDiscordConnection",
        requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object", required: ["display"], properties: { display: { type: "string", enum: ["track", "album", "artist", "nafyn"] } } } } }
        },
        responses: {
            "200": { description: "", content: { "application/json": { schema: { $ref: "#/components/schemas/DiscordConnection" } } } },
            "400": { description: "Missing or unknown `display`", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "404": { description: "No Discord account connected", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    const body = await readBody(event).catch(() => null) as { display?: unknown } | null;
    if (!isDiscordDisplay(body?.display)) throw createError({ statusCode: 400, statusMessage: "display must be track, album, artist or nafyn" });
    if (!await getDiscordAccount(userId)) throw createError({ statusCode: 404, statusMessage: "No Discord account connected" });

    await setDiscordDisplay(userId, body.display);
    return await discordConnection(userId);
});
