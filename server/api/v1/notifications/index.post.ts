import { sendCustomNotification } from "~~/server/core/notifications";
import { getPermissionsById, getUsersByIds } from "~~/server/core/users";
import { hasPermission, Permission } from "~~/server/entity/Permission";
import { requireAuthToken } from "~~/server/utils/requireAuth";

const CUSTOM_NOTIFICATION_TITLE_MAX = 80;
const CUSTOM_NOTIFICATION_BODY_MAX = 500;
const MAX_RECIPIENTS = 500;

defineRouteMeta({
    openAPI: {
        description: "Sends a hand-written notification - a title and a body, nothing attached, leading nowhere - to one or more accounts: it lands in their notifications and is pushed to their devices. Requires CREATE_NOTIFICATIONS. Recipients come from GET /notifications/recipients",
        tags: ["notifications"],
        operationId: "sendNotification",
        requestBody: {
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        required: ["recipients", "title", "body"],
                        properties: {
                            recipients: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_RECIPIENTS, description: "User IDs" },
                            title: { type: "string", minLength: 1, maxLength: CUSTOM_NOTIFICATION_TITLE_MAX },
                            body: { type: "string", minLength: 1, maxLength: CUSTOM_NOTIFICATION_BODY_MAX }
                        }
                    }
                }
            }
        },
        responses: {
            "200": {
                description: "",
                content: { "application/json": { schema: { type: "object", required: ["sent"], properties: { sent: { type: "integer", description: "How many accounts received it" } } } } }
            },
            "400": { description: "Missing or too long title/body, no recipient, or an unknown recipient", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "403": { description: "Missing CREATE_NOTIFICATIONS", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

function text(value: unknown, field: string, max: number): string {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (trimmed.length === 0) throw createError({ statusCode: 400, statusMessage: `${field} is required` });
    // counted in characters as people see them, not UTF-16 units
    if (Array.from(trimmed).length > max) throw createError({ statusCode: 400, statusMessage: `${field} must be ${max} characters or fewer` });
    return trimmed;
}

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    if (!hasPermission(await getPermissionsById(userId) ?? 0, Permission.CREATE_NOTIFICATIONS)) {
        throw createError({ statusCode: 403, statusMessage: "Unsufficient permissions" });
    }

    const body = await readBody(event).catch(() => null) as { recipients?: unknown, title?: unknown, body?: unknown } | null;
    if (!body || typeof body !== "object") {
        throw createError({ statusCode: 400, statusMessage: "Expected a JSON body" });
    }

    const title = text(body.title, "title", CUSTOM_NOTIFICATION_TITLE_MAX);
    const message = text(body.body, "body", CUSTOM_NOTIFICATION_BODY_MAX);
    const recipients = [...new Set(Array.isArray(body.recipients) ? body.recipients.filter((id): id is string => typeof id === "string") : [])];
    if (recipients.length === 0) throw createError({ statusCode: 400, statusMessage: "Choose at least one recipient" });
    if (recipients.length > MAX_RECIPIENTS) throw createError({ statusCode: 400, statusMessage: `At most ${MAX_RECIPIENTS} recipients at once` });

    const known = await getUsersByIds(recipients);
    if (known.length !== recipients.length) throw createError({ statusCode: 400, statusMessage: "Unknown recipient" });

    return { sent: await sendCustomNotification(userId, recipients, title, message) };
});
