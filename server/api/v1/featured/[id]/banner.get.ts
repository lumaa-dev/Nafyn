import { createReadStream, existsSync } from "node:fs";
import { getFeaturedById } from "~~/server/core/featured";
import { streamResponse } from "~~/server/utils/streamResponse";
import { featuredBannerFilePath } from "~~/server/utils/featuredBanner";
import { requireAuthTokenAllowQuery } from "~~/server/utils/requireAuth";
import { assertUuid } from "~~/server/utils/ids";

defineRouteMeta({
    openAPI: {
        description: "The banner image of a featured track (1800x600 webp), for any logged-in account. `<img>` elements can't set headers, so the token may be passed as `?token=`. Append the `banner` token as `?v=` to bust caches.",
        tags: ["featured"],
        operationId: "getFeaturedBanner",
        parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "token", in: "query", required: false, schema: { type: "string" } }
        ],
        responses: {
            "200": { description: "", content: { "image/webp": { schema: { type: "string", format: "binary" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "404": { description: "No such featured track, or it has no banner", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    }
});

export default defineEventHandler(async (event) => {
    await requireAuthTokenAllowQuery(event);
    const id = assertUuid(getRouterParam(event, "id"), "featured track ID");
    const row = await getFeaturedById(id);
    const path = featuredBannerFilePath(id);
    if (!row?.banner || !existsSync(path)) {
        throw createError({ statusCode: 404, statusMessage: "No banner" });
    }
    setHeader(event, "Content-Type", "image/webp");
    // a new banner is a new featured track (new id): this one never changes
    setHeader(event, "Cache-Control", "private, max-age=31536000, immutable");
    return streamResponse(event, createReadStream(path));
});
