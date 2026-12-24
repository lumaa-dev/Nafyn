import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { createFeatured, getCurrentFeatured, normalizeFeaturedTitle, FEATURED_TITLE_MAX } from "~~/server/core/featured";
import { findLibraryEntry, getMediaId } from "~~/server/core/library";
import { notifyFeaturedTrack } from "~~/server/core/notifications";
import { getPermissionsById } from "~~/server/core/users";
import { hasPermission, Permission } from "~~/server/entity/Permission";
import { featuredBannerFilePath, saveFeaturedBanner, validateFeaturedBanner } from "~~/server/utils/featuredBanner";
import { readMultipartForm } from "~~/server/utils/requestBody";

defineRouteMeta({
    openAPI: {
        description: "Features a track from the caller's own library at the top of everyone's Discover page, replacing the current one, and adds it to the Featured Tracks playlist. Requires CREATE_NOTIFICATIONS. Nothing featured can be removed or reordered afterwards, by anyone. Every account except the caller and those who turned featured-track notifications off is notified. Multipart (`image` is the optional banner, at least 900x300, cropped to 1800x600) or JSON without a banner.",
        tags: ["featured"],
        operationId: "createFeaturedTrack",
        requestBody: {
            content: {
                "multipart/form-data": {
                    schema: {
                        type: "object",
                        required: ["mediaId", "title"],
                        properties: {
                            mediaId: { type: "string", description: "A track of the caller's library (media id)" },
                            title: { type: "string", description: `1 to ${FEATURED_TITLE_MAX} characters` },
                            image: { type: "string", format: "binary", description: "Optional banner; without it clients blur the track's cover" }
                        }
                    }
                },
                "application/json": {
                    schema: {
                        type: "object",
                        required: ["mediaId", "title"],
                        properties: {
                            mediaId: { type: "string" },
                            title: { type: "string", description: `1 to ${FEATURED_TITLE_MAX} characters` }
                        }
                    }
                }
            }
        },
        responses: {
            "200": { description: "The new featured track", content: { "application/json": { schema: { $ref: "#/components/schemas/FeaturedTrack" } } } },
            "400": { description: "Missing/too long title, missing track, or an unusable image", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "403": { description: "Missing CREATE_NOTIFICATIONS", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "404": { description: "The track is not in the caller's library", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "413": { description: "Banner image over 16 MB", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    }
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    if (!hasPermission(await getPermissionsById(userId) ?? 0, Permission.CREATE_NOTIFICATIONS)) {
        throw createError({ statusCode: 403, statusMessage: "Unsufficient permissions" });
    }

    let rawMediaId: unknown;
    let rawTitle: unknown;
    let image: Buffer | null = null;
    if ((getHeader(event, "content-type") ?? "").includes("multipart/form-data")) {
        const form = await readMultipartForm(event) ?? [];
        const field = (name: string) => form.find((part) => part.name === name && !part.filename)?.data.toString("utf8");
        rawMediaId = field("mediaId");
        rawTitle = field("title");
        const file = form.find((part) => part.name === "image");
        if (file?.data?.length) image = file.data;
    } else {
        const body = await readBody(event).catch(() => null) as { mediaId?: unknown, title?: unknown } | null;
        rawMediaId = body?.mediaId;
        rawTitle = body?.title;
    }

    const title = normalizeFeaturedTitle(rawTitle);
    if (!title) throw createError({ statusCode: 400, statusMessage: `A title of 1 to ${FEATURED_TITLE_MAX} characters is required` });
    if (typeof rawMediaId !== "string" || !rawMediaId) throw createError({ statusCode: 400, statusMessage: "Missing mediaId" });

    const media = await getMediaId(rawMediaId);
    if (!media || !await findLibraryEntry(userId, media.id)) throw createError({ statusCode: 404, statusMessage: "Track not found in your library" });

    // the banner is checked and written under the row's id before the row exists: a feature is never half-made
    const id = randomUUID();
    let banner: string | null = null;
    if (image) {
        const type = validateFeaturedBanner(image);
        await saveFeaturedBanner(id, image, type);
        banner = Date.now().toString();
    }

    try {
        await createFeatured(userId, media.id, title, { id, banner });
    } catch (error) {
        if (banner) await rm(featuredBannerFilePath(id), { force: true });
        throw error;
    }

    notifyFeaturedTrack({
        featuredId: id,
        creatorId: userId,
        title,
        trackTitle: media.title,
        artist: media.artistName,
        musicbrainzId: media.source === "manual" ? null : media.musicbrainzId,
        // a push needs a public image: the archive cover, never an uploaded one (behind Nafyn's auth)
        coverArt: media.coverArt
    });

    return await getCurrentFeatured(userId);
});
