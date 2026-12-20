import { getCurrentFeatured } from "~~/server/core/featured";
import { getPermissionsById } from "~~/server/core/users";
import { hasPermission, Permission } from "~~/server/entity/Permission";

defineRouteMeta({
    openAPI: {
        description: "The featured track at the top of Discover - one at a time, the newest - for the caller: whether they already have it, requested it, or can request it. `canFeature` says whether the caller may feature a track themselves (CREATE_NOTIFICATIONS). Not tied to personalized recommendations: shown even when those are off.",
        tags: ["featured"],
        operationId: "getFeaturedTrack",
        responses: {
            "200": {
                description: "",
                content: {
                    "application/json": {
                        schema: {
                            type: "object",
                            required: ["canFeature"],
                            properties: {
                                current: { $ref: "#/components/schemas/FeaturedTrack", nullable: true, description: "null when nothing was ever featured" },
                                canFeature: { type: "boolean" }
                            }
                        }
                    }
                }
            },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        },
        $global: {
            components: {
                schemas: {
                    FeaturedSuggester: {
                        type: "object",
                        required: ["id", "username"],
                        properties: {
                            id: { type: "string" },
                            username: { type: "string" },
                            displayName: { type: "string", nullable: true },
                            avatar: { type: "string", nullable: true, description: "Version token of GET /api/v1/user/{id}/avatar; null = no avatar" }
                        }
                    },
                    FeaturedTrack: {
                        type: "object",
                        required: ["id", "title", "createdAt", "media", "inLibrary", "requested", "requestable"],
                        properties: {
                            id: { type: "string" },
                            title: { type: "string", description: "Written by whoever featured it. The subtitle is always \"Suggested by <suggestedBy>\", written by the client" },
                            banner: { type: "string", nullable: true, description: "Version token of GET /api/v1/featured/{id}/banner (1800x600 webp); null = show the track's cover, blurred" },
                            createdAt: { type: "integer", format: "int64" },
                            suggestedBy: { $ref: "#/components/schemas/FeaturedSuggester", nullable: true, description: "null once that account was deleted" },
                            media: { $ref: "#/components/schemas/MediaRow", description: "The shared track: play it with GET /api/v1/library/{media.id}/stream (any logged-in account may)" },
                            inLibrary: { type: "boolean", description: "The caller already has this song (same identity match as POST /api/v1/request)" },
                            libraryId: { type: "string", nullable: true, description: "The caller's own copy, when they have one" },
                            requested: { type: "boolean", description: "The caller has a request for it waiting or in the pipeline" },
                            requestable: { type: "boolean", description: "False for a manual import (no MusicBrainz recording to request)" }
                        }
                    }
                }
            }
        }
    }
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    const [current, permissions] = await Promise.all([getCurrentFeatured(userId), getPermissionsById(userId)]);
    return { current, canFeature: hasPermission(permissions ?? 0, Permission.CREATE_NOTIFICATIONS) };
});
