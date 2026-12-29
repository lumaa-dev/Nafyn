defineRouteMeta({
    openAPI: {
        description: "The current user's Discord connection: while it exists and the listening history is on, the song playing on the account's active device (Nafyn Unity) is their Discord Rich Presence. `username` is null while no account is connected",
        tags: ["user"],
        operationId: "getDiscordConnection",
        responses: {
            "200": { description: "", content: { "application/json": { schema: { $ref: "#/components/schemas/DiscordConnection" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        },
        $global: {
            components: {
                schemas: {
                    DiscordConnection: {
                        type: "object",
                        required: ["available", "historyEnabled", "unityEnabled", "username", "display"],
                        properties: {
                            available: { type: "boolean", description: "This server has a Discord app, so accounts can be connected" },
                            historyEnabled: { type: "boolean", description: "The listening history is on: without it nothing can be connected, and a connected account shows nothing" },
                            unityEnabled: { type: "boolean", description: "Nafyn Unity is on, which is how the server knows what is playing: without it nothing is shown" },
                            username: { type: "string", nullable: true, description: "The connected Discord account, null when none" },
                            display: { type: "string", enum: ["track", "album", "artist", "nafyn"], description: "What follows \"Listening to\" in the Discord status: the track's title, the album's title, the artist's name, or \"Nafyn\"" }
                        }
                    }
                }
            }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    return await discordConnection(userId);
});
