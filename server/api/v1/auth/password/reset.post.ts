import { useTotpCode } from "~~/server/core/totp";
import { getUserByUsername } from "~~/server/core/users";
import { getClientIP } from "~~/server/utils/clientIp";
import { openSession } from "~~/server/utils/loginSession";
import { assertValidPassword, changePassword } from "~~/server/utils/password";
import { enforceRateLimit, isWhitelisted, resetRateLimit } from "~~/server/utils/rateLimit";
import { normalizeTotpCode } from "~~/server/utils/totp";

// SECURITY: here the six digits are all there is between anyone and the account, so an account takes ten wrong ones a
// day, wherever they come from. That is about one chance in a hundred over a year of trying every day.
const MAX_CODES_PER_ACCOUNT = 10;
const CODES_WINDOW_MS = 24 * 60 * 60 * 1000;

defineRouteMeta({
    openAPI: {
        description: "Forgotten password, for an account with two-factor codes: a current code sets a new password, and logs in",
        tags: ["auth"],
        operationId: "resetPasswordWithCode",
        requestBody: {
            content: {
                "application/json": {
                    schema: { type: "object", required: ["username", "code", "password"], properties: { username: { type: "string" }, code: { type: "string", description: "The 6 digits of the authenticator app" }, password: { type: "string", description: "The new password" } } }
                }
            }
        },
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["user", "token"], properties: { user: { $ref: "#/components/schemas/NafynUser" }, token: { type: "string" } } } } } },
            "400": { description: "Missing field, or a password that is too short or too long", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "401": { description: "Wrong code, or no two-factor codes on this account", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "429": { description: "Too many attempts", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const ip = getClientIP(event);
    if (!await isWhitelisted(ip)) enforceRateLimit(event, `password-reset:${ip}`, 20, 15 * 60 * 1000);

    const body = await readBody(event).catch(() => null);
    const username = typeof body?.username === "string" ? body.username.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    if (!username || !body?.code || !password) {
        throw createError({ statusCode: 400, statusMessage: "Missing username, code or password" });
    }
    // before the code is used up
    assertValidPassword(password);

    const user = await getUserByUsername(username);
    if (user) enforceRateLimit(event, `totp-reset:${user.id}`, MAX_CODES_PER_ACCOUNT, CODES_WINDOW_MS);
    const code = normalizeTotpCode(body.code);
    if (!user || !code || !await useTotpCode(user.id, code)) {
        throw createError({ statusCode: 401, statusMessage: "Wrong two-factor code" });
    }

    resetRateLimit(`totp-reset:${user.id}`);
    await changePassword(user.id, password);
    return await openSession(event, user);
});
