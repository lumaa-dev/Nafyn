import { listActiveSessions } from "~~/server/core/sessions";
import { totpEnabledAt } from "~~/server/core/totp";
import { getUserByUsername } from "~~/server/core/users";
import { enforceRateLimit, isWhitelisted } from "~~/server/utils/rateLimit";
import { getClientIP } from "~~/server/utils/clientIp";

defineRouteMeta({
    openAPI: {
        description: "How the password of an account can be changed by someone who can't log in: `session` = from the device where the account was used last (POST /api/v1/auth/password/request), `totp` = with a two-factor code (POST /api/v1/auth/password/reset). None for an account with neither, and for a name nobody has",
        tags: ["auth"],
        operationId: "getPasswordChangeMethods",
        requestBody: {
            content: {
                "application/json": {
                    schema: { type: "object", required: ["username"], properties: { username: { type: "string" } } }
                }
            }
        },
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["methods"], properties: { methods: { type: "array", items: { type: "string", enum: ["session", "totp"] } } } } } } },
            "400": { description: "Missing username", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "429": { description: "Too many attempts", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const ip = getClientIP(event);
    if (!await isWhitelisted(ip)) enforceRateLimit(event, `password-options:${ip}`, 20, 15 * 60 * 1000);

    const body = await readBody(event).catch(() => null);
    const username = typeof body?.username === "string" ? body.username.trim() : "";
    if (!username) throw createError({ statusCode: 400, statusMessage: "Missing username" });

    const user = await getUserByUsername(username);
    const methods: ("session" | "totp")[] = [];
    if (user) {
        const [sessions, twoFactor] = await Promise.all([listActiveSessions(user.id), totpEnabledAt(user.id)]);
        if (sessions.length > 0) methods.push("session");
        if (twoFactor !== null) methods.push("totp");
    }
    return { methods };
});
