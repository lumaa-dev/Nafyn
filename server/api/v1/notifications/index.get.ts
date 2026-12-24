import { countInbox, listInbox } from "~~/server/core/inbox";
import { requireAuthToken } from "~~/server/utils/requireAuth";
import { parsePagination, paginated } from "~~/server/utils/pagination";

defineRouteMeta({
    openAPI: {
        description: "The caller's notifications, newest first, paginated: every push they were sent (request and release events) and every hand-written notification, each with its read state. `unread` is the caller's whole unread count (the app icon badge). Listing never marks anything read - see POST /notifications/read",
        tags: ["notifications"],
        operationId: "getNotifications",
        parameters: [
            {
                name: "page",
                in: "query",
                required: false,
                description: "1-indexed page number, defaults to 1",
                schema: { type: "integer", minimum: 1, default: 1 }
            }, {
                name: "limit",
                in: "query",
                required: false,
                description: "Items per page, defaults to 50, capped at 200",
                schema: { type: "integer", minimum: 1, maximum: 200, default: 50 }
            },
            {
                name: "filter",
                in: "query",
                required: false,
                description: "`unread` lists unread notifications only; `all` (default) lists every one",
                schema: { type: "string", enum: ["all", "unread"], default: "all" }
            }
        ],
        responses: {
            "200": {
                description: "",
                content: {
                    "application/json": {
                        schema: {
                            type: "object",
                            required: ["items", "page", "limit", "total", "hasMore", "unread"],
                            properties: {
                                items: { type: "array", items: { $ref: "#/components/schemas/InboxNotification" } },
                                page: { type: "integer" },
                                limit: { type: "integer" },
                                total: { type: "integer" },
                                hasMore: { type: "boolean" },
                                unread: { type: "integer", description: "Unread notifications of the caller, whatever the filter" }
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
                    InboxNotification: {
                        type: "object",
                        required: ["id", "kind", "title", "body", "args", "createdAt", "read"],
                        properties: {
                            id: { type: "string" },
                            kind: { type: "string", enum: ["request.created", "request.accepted", "request.denied", "request.completed", "request.failed", "release.out", "custom"] },
                            title: { type: "string", description: "English text (as written, for `custom`)" },
                            body: { type: "string" },
                            titleKey: { type: "string", nullable: true, description: "Localization key the apps ship for this push (`NAFYN_*_TITLE`); null for `custom`" },
                            bodyKey: { type: "string", nullable: true },
                            args: { type: "array", items: { type: "string" }, description: "Arguments of the localized strings, in order" },
                            imageUrl: { type: "string", nullable: true, description: "A cover or artist picture, secondary to the text" },
                            link: {
                                type: "object",
                                nullable: true,
                                description: "Where opening the notification leads: an album or track page (MusicBrainz id), or the requests list",
                                properties: {
                                    type: { type: "string", enum: ["album", "track", "requests"] },
                                    id: { type: "string" }
                                }
                            },
                            sender: {
                                type: "object",
                                nullable: true,
                                description: "Who wrote a `custom` notification (null once that account is deleted)",
                                properties: { id: { type: "string" }, username: { type: "string" }, displayName: { type: "string", nullable: true } }
                            },
                            createdAt: { type: "number", description: "Unix timestamp (milliseconds)" },
                            read: { type: "boolean" },
                            readAt: { type: "number", nullable: true }
                        }
                    }
                }
            }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    const unreadOnly = getQuery(event).filter === "unread";
    const pagination = parsePagination(event);

    const [items, total, unread] = await Promise.all([
        listInbox(userId, { unreadOnly, limit: pagination.limit, offset: pagination.offset }),
        countInbox(userId, unreadOnly),
        countInbox(userId, true)
    ]);
    return { ...paginated(items, total, pagination), unread };
});
