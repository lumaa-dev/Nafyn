// the app's half of a passkey login made on the web page it opened (server/utils/loginCodes.ts)
import { getUserById } from "~~/server/core/users";
import { enforceRateLimit, isWhitelisted } from "~~/server/utils/rateLimit";
import { getClientIP } from "~~/server/utils/clientIp";
import { takeLoginCode } from "~~/server/utils/loginCodes";
import { openSession } from "~~/server/utils/loginSession";

defineRouteMeta({
    openAPI: {
        description: "Trade the one-time code of a passkey login (POST /api/v1/auth/passkey/login with a `codeChallenge`) and its PKCE verifier for a login of the app sending this. A code works once, within two minutes",
        tags: ["auth"],
        operationId: "exchangeLoginCode",
        requestBody: {
            content: {
                "application/json": {
                    schema: { type: "object", required: ["code", "codeVerifier"], properties: { code: { type: "string" }, codeVerifier: { type: "string", description: "What the S256 challenge was made from" } } }
                }
            }
        },
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["user", "token"], properties: { user: { $ref: "#/components/schemas/NafynUser" }, token: { type: "string" } } } } } },
            "400": { description: "Unknown, used or expired code, or the wrong verifier", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "429": { description: "Too many attempts", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const ip = getClientIP(event);
    if (!await isWhitelisted(ip)) enforceRateLimit(event, `login-exchange:${ip}`, 20, 15 * 60 * 1000);

    const body = await readBody(event).catch(() => null);
    const userId = typeof body?.code === "string" && typeof body?.codeVerifier === "string"
        ? takeLoginCode(body.code, body.codeVerifier)
        : null;
    const user = userId ? await getUserById(userId) : null;
    if (!user) {
        throw createError({ statusCode: 400, statusMessage: "This login has expired, try again" });
    }

    return await openSession(event, user);
});
