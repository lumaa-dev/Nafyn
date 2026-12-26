import type { IRecording, RecordingIncludes } from "musicbrainz-api";
import { getMusicBrainzRepository, TRACK_LOOKUP_INC } from "~~/server/utils/musicbrainz";
import { MusicBrainzError } from "~~/server/utils/musicbrainzRepository";
import { pickCanonicalRelease } from "~~/server/utils/release";
import { requireAnimatedCover } from "~~/server/utils/animatedCover";
import { assertMbid } from "~~/server/utils/ids";
import { enforceUpstreamLookupLimit } from "~~/server/utils/rateLimit";

defineRouteMeta({
    openAPI: {
        description: "Get the animated cover of the album a track is on: silent looping videos, square and vertical",
        tags: ["track"],
        operationId: "getTrackAnimatedCover",
        parameters: [
            { name: "tid", in: "path", required: true, description: "MusicBrainz recording ID", schema: { type: "string" } }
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
    const tid = assertMbid(getRouterParam(event, "tid"), "track ID");

    // the same lookup and release as GET /api/v1/track/{tid}, so it is answered from the cache
    const recording: IRecording = await getMusicBrainzRepository().lookup("recording", tid, TRACK_LOOKUP_INC as RecordingIncludes[]).catch((error) => {
        if (error instanceof MusicBrainzError && error.status !== 400 && error.status !== 404) {
            throw createError({ statusCode: 503, statusMessage: "MusicBrainz is unavailable" });
        }
        throw createError({ statusCode: 404, statusMessage: "No track with ID " + tid });
    });

    return await requireAnimatedCover({
        title: recording.title,
        artist: recording["artist-credit"]?.[0]?.artist?.name ?? "",
        album: pickCanonicalRelease(recording.releases)?.title ?? null,
        duration: recording.length ? recording.length / 1000 : 0
    });
});
