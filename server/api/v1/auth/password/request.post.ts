import { notifyPasswordRequest } from "~~/server/core/notifications";
import { listActiveSessions } from "~~/server/core/sessions";
import { getUserByUsername } from "~~/server/core/users";
import { enforceRateLimit, isWhitelisted } from "~~/server/utils/rateLimit";
import { getClientIP } from "~~/server/utils/clientIp";
import { createPasswordRequest, latestUsed } from "~~/server/utils/passwordRequests";
import { labelUserAgent } from "~~/server/utils/userAgent";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_ACCOUNT = 3;

defineRouteMeta({
    openAPI: {
        description: "Forgotten password, for an account that is still logged in somewhere: asks its latest-used active session for a new password. That device shows a prompt (GET /api/v1/user/password-request) for ten minutes; follow what becomes of it with GET /api/v1/auth/password/request/{id}",
        tags: ["auth"],
        operationId: "requestPasswordChange",
        requestBody: {
            content: {
                "application/json": {
                    schema: { type: "object", required: ["username"], properties: { username: { type: "string" } } }
                }
            }
        },
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["id", "expiresAt"], properties: { id: { type: "string" }, expiresAt: { type: "number", description: "Unix timestamp (milliseconds)" } } } } } },
            "400": { description: "Missing username", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "409": { description: "No active session to ask", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "429": { description: "Too many attempts", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const ip = getClientIP(event);
    if (!await isWhitelisted(ip)) enforceRateLimit(event, `password-request:${ip}`, 10, WINDOW_MS);

    const body = await readBody(event).catch(() => null);
    const username = typeof body?.username === "string" ? body.username.trim() : "";
    if (!username) throw createError({ statusCode: 400, statusMessage: "Missing username" });

    const user = await getUserByUsername(username);
    const session = user ? latestUsed(await listActiveSessions(user.id)) : null;
    if (!user || !session) {
        throw createError({ statusCode: 409, statusMessage: "This account isn't logged in anywhere" });
    }
    // nobody may keep prompting somebody else's devices
    enforceRateLimit(event, `password-request-user:${user.id}`, MAX_PER_ACCOUNT, WINDOW_MS);

    const device = labelUserAgent(getHeader(event, "user-agent"));
    const request = createPasswordRequest(user.id, session.id, device);
    notifyPasswordRequest(user.id, session.id, device);
    return { id: request.id, expiresAt: request.expiresAt };
});
