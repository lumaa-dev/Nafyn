import { countInbox, markInbox } from "~~/server/core/inbox";
import { notifyUnreadChanged } from "~~/server/core/notifications";
import { requireAuthToken } from "~~/server/utils/requireAuth";

const MAX_IDS = 500;

defineRouteMeta({
    openAPI: {
        description: "Marks some of the caller's notifications read or unread: the ones in `ids`, or with `all` every one (only those created at or before `upTo` when it is given - what the screen showed when it was opened, so one arriving meanwhile stays unread). Every device of the caller then gets the new app icon badge",
        tags: ["notifications"],
        operationId: "markNotifications",
        requestBody: {
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        properties: {
                            ids: { type: "array", items: { type: "string" }, maxItems: MAX_IDS },
                            all: { type: "boolean" },
                            upTo: { type: "number", description: "Unix timestamp (milliseconds), with `all`" },
                            read: { type: "boolean", default: true, description: "false marks them unread" }
                        }
                    }
                }
            }
        },
        responses: {
            "200": {
                description: "",
                content: {
                    "application/json": {
                        schema: {
                            type: "object",
                            required: ["changed", "unread"],
                            properties: { changed: { type: "integer" }, unread: { type: "integer", description: "The caller's unread count afterwards" } }
                        }
                    }
                }
            },
            "400": { description: "Neither `ids` nor `all`, or too many ids", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    const body = await readBody(event).catch(() => null) as { ids?: unknown, all?: unknown, upTo?: unknown, read?: unknown } | null;
    if (!body || typeof body !== "object") {
        throw createError({ statusCode: 400, statusMessage: "Expected a JSON body" });
    }

    const read = body.read !== false;
    const all = body.all === true;
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string" && id.length <= 64) : [];
    if (!all && ids.length === 0) {
        throw createError({ statusCode: 400, statusMessage: "Give the notifications (`ids`) or `all`" });
    }
    if (ids.length > MAX_IDS) {
        throw createError({ statusCode: 400, statusMessage: `At most ${MAX_IDS} notifications at once` });
    }
    const upTo = typeof body.upTo === "number" && Number.isFinite(body.upTo) ? body.upTo : undefined;

    const changed = await markInbox(userId, all ? { all: true, upTo } : { ids }, read);
    if (changed > 0) notifyUnreadChanged(userId);
    return { changed, unread: await countInbox(userId, true) };
});
