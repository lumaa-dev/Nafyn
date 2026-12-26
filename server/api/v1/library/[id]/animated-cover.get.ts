import { findPlayableEntry, getMediaId } from "~~/server/core/library";
import { requireAnimatedCover } from "~~/server/utils/animatedCover";
import { enforceUpstreamLookupLimit } from "~~/server/utils/rateLimit";

defineRouteMeta({
    openAPI: {
        description: "Get the animated cover of a library track's album: silent looping videos, square and vertical",
        tags: ["library"],
        operationId: "getLibraryTrackAnimatedCover",
        parameters: [
            { name: "id", in: "path", required: true, description: "Nafyn media ID", schema: { type: "string" } }
        ],
        responses: {
            "200": { description: "", content: { "application/json": { schema: { $ref: "#/components/schemas/AnimatedCover" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "404": { description: "Not in your library, or it has no animated cover (or an uploaded one, which wins)", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "429": { description: "Too many lookups", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "503": { description: "The answer could not be looked up right now", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        },
        $global: {
            components: {
                schemas: {
                    AnimatedCoverVideo: {
                        type: "object",
                        required: ["hls", "mp4"],
                        properties: {
                            hls: { type: "string", description: "HLS playlist (.m3u8) with every size, for Apple devices" },
                            mp4: { type: "string", description: "H.264 MP4, for everything else" }
                        }
                    },
                    AnimatedCover: {
                        type: "object",
                        required: ["square", "vertical"],
                        description: "Silent looping videos, served by Apple. At least one of the two is there",
                        properties: {
                            square: { type: ["object", "null"], allOf: [{ $ref: "#/components/schemas/AnimatedCoverVideo" }], description: "1:1" },
                            vertical: { type: ["object", "null"], allOf: [{ $ref: "#/components/schemas/AnimatedCoverVideo" }], description: "3:4, for the mobile apps' edge-to-edge covers" }
                        }
                    }
                }
            }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    enforceUpstreamLookupLimit(event, userId);
    const id = getRouterParam(event, "id");
    if (!id) throw createError({ statusCode: 400, statusMessage: "Missing media ID" });

    const media = await getMediaId(id);
    // SECURITY: scoped like the lyrics and the stream, a track the caller can't play is reported as absent
    if (!media || !await findPlayableEntry(userId, media.id)) throw createError({ statusCode: 404, statusMessage: "No media with ID " + id });
    // a cover somebody uploaded was chosen over the album's
    if (media.hasCustomCover) throw createError({ statusCode: 404, statusMessage: "No animated cover" });

    return await requireAnimatedCover({ title: media.title, artist: media.artistName, album: media.album, duration: media.duration });
});
