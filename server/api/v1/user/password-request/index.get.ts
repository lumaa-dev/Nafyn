import { listActiveSessions, touchSession } from "~~/server/core/sessions";
import { pendingPasswordRequest, promptedSession } from "~~/server/utils/passwordRequests";

defineRouteMeta({
    openAPI: {
        description: "The prompt this device has to show, if any: someone who can't log in to this account asked to change its password (POST /api/v1/auth/password/request). Only the latest-used active session gets it, every other one gets null",
        tags: ["user"],
        operationId: "getMyPasswordRequest",
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["request"], properties: { request: { type: ["object", "null"], required: ["id", "device", "createdAt", "expiresAt"], properties: { id: { type: "string" }, device: { type: "string", description: "What asked, e.g. `Safari on iPhone`" }, createdAt: { type: "number" }, expiresAt: { type: "number" } } } } } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId, jti } = await requireAuthToken(event);

    const request = pendingPasswordRequest(userId);
    if (!request) return { request: null };
    // this device is in use right now, whatever the session cache last wrote down
    await touchSession(jti);
    if (promptedSession(request, await listActiveSessions(userId)) !== jti) return { request: null };

    const { id, device, createdAt, expiresAt } = request;
    return { request: { id, device, createdAt, expiresAt } };
});
