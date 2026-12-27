import { getNeverPlayedOfUser } from "~~/server/core/library";
import { isHistoryEnabled } from "~~/server/core/insightsSettings";

const MAX_TRACKS = 10;

defineRouteMeta({
    openAPI: {
        description: "Up to 10 tracks of the requesting user's own library (tracks of shared playlists are left out) they have never played, picked at random once a day: Discover's \"Never listened\". Empty while the account's listening history is off, since nothing says then what was played",
        tags: ["library"],
        operationId: "getNeverPlayedTracks",
        responses: {
            "200": {
                description: "",
                content: { "application/json": { schema: { type: "array", maxItems: 10, items: { $ref: "#/components/schemas/MediaRow" } } } }
            },
            "401": {
                description: "Not authenticated",
                content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } }
            }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    if (!await isHistoryEnabled(userId)) return [];
    return await getNeverPlayedOfUser(userId, MAX_TRACKS, new Date().toISOString().slice(0, 10));
});
