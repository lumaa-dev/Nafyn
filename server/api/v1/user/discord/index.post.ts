import { connectDiscord } from "~~/server/core/discordPresence";
import { DiscordApiError } from "~~/server/utils/discordApi";

defineRouteMeta({
    openAPI: {
        description: "Finish connecting a Discord account with the `code` and `state` Discord's authorization page came back with (see /api/v1/user/discord/authorize). Connecting again replaces the account; a Discord account connected to another Nafyn account moves to this one",
        tags: ["user"],
        operationId: "connectDiscord",
        requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object", required: ["code", "state"], properties: { code: { type: "string" }, state: { type: "string" } } } } }
        },
        responses: {
            "200": { description: "", content: { "application/json": { schema: { $ref: "#/components/schemas/DiscordConnection" } } } },
            "400": { description: "Missing, expired or already used code or state, or one of another account", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "403": { description: "The listening history is off", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "502": { description: "Discord couldn't be reached, or refuses this server's Discord app", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "503": { description: "This server has no Discord app", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

const EXPIRED = "This Discord authorization has expired, start again";

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    const body = await readBody(event).catch(() => null) as { code?: unknown, state?: unknown } | null;
    if (typeof body?.code !== "string" || !body.code || body.code.length > 512 || typeof body.state !== "string") {
        throw createError({ statusCode: 400, statusMessage: "code and state are required" });
    }
    await requireDiscordAvailable(userId);

    const state = body.state.startsWith(DISCORD_APP_STATE_PREFIX) ? body.state.slice(DISCORD_APP_STATE_PREFIX.length) : body.state;
    const started = verifyPurposeToken(DISCORD_OAUTH, state);
    // SECURITY: the authorization must have been started by this very account. Otherwise a link carrying somebody
    // else's code would connect *their* Discord account here, and show them what this user listens to.
    if (started?.userId !== userId || typeof started.redirectUri !== "string") throw createError({ statusCode: 400, statusMessage: EXPIRED });

    try {
        await connectDiscord(userId, body.code, started.redirectUri);
    } catch (error) {
        if (error instanceof DiscordApiError && error.isGrantGone) throw createError({ statusCode: 400, statusMessage: EXPIRED });
        console.error("[discord] connecting an account failed:", error instanceof Error ? error.message : error);
        throw createError({ statusCode: 502, statusMessage: "Discord couldn't be reached" });
    }
    return await discordConnection(userId);
});
