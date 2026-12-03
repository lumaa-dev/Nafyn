import { queueReel } from "~~/server/core/insightsReel";
import { pickReelLocale } from "~~/server/utils/reel/copy";
import { parseYear } from "~~/server/utils/insightsPeriod";
import { consumeRateLimit } from "~~/server/utils/rateLimit";

// rendering is the single most expensive thing this process does, so a user gets a handful of requests per
// hour rather than as many as they can click
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;

defineRouteMeta({
    openAPI: {
        description: "Request the optional server-rendered MP4 of the requesting user's highlight reel for a year: a 9:16 video in the style of Apple Music Replay - a card for the year, the top artist, album and song, the artist of each month and a summary, with picture bands rushing between them and short excerpts of the top tracks underneath. Rendering is opt-in and queued - reels are produced one at a time. Poll GET /api/v1/insights/reel/{year} for progress; a request for a reel already queued or rendering is a no-op.",
        tags: ["insights"],
        operationId: "requestHighlightReelVideo",
        parameters: [
            { name: "year", in: "path", required: true, schema: { type: "integer" } },
            { name: "locale", in: "query", required: false, description: "Language of the video's text, `en` or `fr`. Defaults to the Accept-Language header, then English.", schema: { type: "string", enum: ["en", "fr"] } }
        ],
        responses: {
            "200": {
                description: "",
                content: {
                    "application/json": {
                        schema: {
                            type: "object",
                            required: ["reelStatus"],
                            properties: { reelStatus: { type: "string", enum: ["queued", "rendering", "ready", "failed"] } }
                        }
                    }
                }
            },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "404": { description: "No year-end snapshot to build a reel from yet", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "429": { description: "Too many render requests", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    const year = parseYear(getRouterParam(event, "year"));

    const limit = consumeRateLimit(`insights:reel:${userId}`, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS);
    if (!limit.allowed) {
        setResponseHeader(event, "Retry-After", limit.retryAfterSeconds);
        throw createError({ statusCode: 429, statusMessage: "Too many render requests" });
    }

    // the video's language: asked for, else the caller's Accept-Language (the apps send the device's), else English
    const asked = getQuery(event).locale;
    const locale = pickReelLocale(typeof asked === "string" && asked ? asked : getRequestHeader(event, "accept-language"));

    return { reelStatus: await queueReel(userId, year, locale) };
});
