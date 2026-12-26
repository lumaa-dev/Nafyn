import { getMusicBrainzRepository } from "~~/server/utils/musicbrainz";
import { MusicBrainzError } from "~~/server/utils/musicbrainzRepository";
import { getAlbumContents } from "~~/server/utils/albumContents";
import { requireAnimatedCover } from "~~/server/utils/animatedCover";
import { assertMbid } from "~~/server/utils/ids";
import { enforceUpstreamLookupLimit } from "~~/server/utils/rateLimit";

defineRouteMeta({
    openAPI: {
        description: "Get the animated cover of an album: silent looping videos, square and vertical",
        tags: ["album"],
        operationId: "getAlbumAnimatedCover",
        parameters: [
            { name: "aid", in: "path", required: true, description: "MusicBrainz release-group ID", schema: { type: "string" } }
        ],
        responses: {
            "200": { description: "", content: { "application/json": { schema: { $ref: "#/components/schemas/AnimatedCover" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "404": { description: "No such item, or it has no animated cover", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "429": { description: "Too many lookups", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "503": { description: "The answer could not be looked up right now", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    enforceUpstreamLookupLimit(event, userId);
    const aid = assertMbid(getRouterParam(event, "aid"), "album ID");

    // the same lookups as GET /api/v1/album/{aid}, so they are answered from the cache
    const album = await getAlbumContents(getMusicBrainzRepository(), aid).catch((error) => {
        if (error instanceof MusicBrainzError && error.status !== 400 && error.status !== 404) {
            throw createError({ statusCode: 503, statusMessage: "MusicBrainz is unavailable" });
        }
        throw createError({ statusCode: 404, statusMessage: "No album with ID " + aid });
    });
    const track = album?.tracks[0];
    if (!album || !track) throw createError({ statusCode: 404, statusMessage: "No animated cover" });

    return await requireAnimatedCover({
        title: track.title,
        artist: album.artists[0]?.name ?? track.artist.name,
        album: album.albumTitle,
        duration: track.length ? track.length / 1000 : 0
    });
});
