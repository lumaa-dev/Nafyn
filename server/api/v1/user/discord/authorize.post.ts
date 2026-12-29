import { discordAuthorizeUrl } from "~~/server/core/discordPresence";

defineRouteMeta({
    openAPI: {
        description: "Start connecting a Discord account: returns Discord's authorization page. Discord then sends the browser to this server's /discord page with a `code` and a `state`, to be posted to /api/v1/user/discord within 10 minutes. With `app: true` that page hands both to the app instead, as nafyn://discord?code=&state= (or ?error=)",
        tags: ["user"],
        operationId: "authorizeDiscord",
        requestBody: {
            required: false,
            content: { "application/json": { schema: { type: "object", properties: { app: { type: "boolean", description: "The authorization is opened by a Nafyn app, not the web app" } } } } }
        },
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["url"], properties: { url: { type: "string" } } } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "403": { description: "The listening history is off", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "503": { description: "This server has no Discord app", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    const body = await readBody(event).catch(() => null) as { app?: unknown } | null;
    await requireDiscordAvailable(userId);

    // the address has to be one the operator registered with Discord, letter for letter
    const redirectUri = `${publicBaseUrl() ?? originFromEvent(event)}/discord`;
    const state = signPurposeToken(DISCORD_OAUTH, { userId, redirectUri }, "10m");
    const url = discordAuthorizeUrl(redirectUri, body?.app === true ? DISCORD_APP_STATE_PREFIX + state : state);
    return { url };
});
