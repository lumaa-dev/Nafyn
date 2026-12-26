import { getAlbumOfUser, getAlbumSongsOfUser } from "~~/server/core/library";
import { requireAnimatedCover } from "~~/server/utils/animatedCover";
import { enforceUpstreamLookupLimit } from "~~/server/utils/rateLimit";

defineRouteMeta({
    openAPI: {
        description: "Get the animated cover of an album the user owns tracks of: silent looping videos, square and vertical",
        tags: ["library"],
        operationId: "getLibraryAlbumAnimatedCover",
        parameters: [
            { name: "id", in: "path", required: true, description: "Album ID", schema: { type: "string" } }
        ],
        responses: {
            "200": { description: "", content: { "application/json": { schema: { $ref: "#/components/schemas/AnimatedCover" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "404": { description: "Not in your library, or it has no animated cover (or an uploaded one, which wins)", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "429": { description: "Too many lookups", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "503": { description: "The answer could not be looked up right now", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    enforceUpstreamLookupLimit(event, userId);
    const id = getRouterParam(event, "id");
    if (!id) throw createError({ statusCode: 400, statusMessage: "Missing album ID" });

    const album = await getAlbumOfUser(userId, id);
    const track = album ? (await getAlbumSongsOfUser(userId, id))[0] : undefined;
    if (!album || !track) throw createError({ statusCode: 404, statusMessage: "No owned album with ID " + id });
    // a cover somebody uploaded was chosen over the album's
    if (album.coverMediaId) throw createError({ statusCode: 404, statusMessage: "No animated cover" });

    return await requireAnimatedCover({ title: track.title, artist: album.artistName, album: album.title, duration: track.duration });
});
