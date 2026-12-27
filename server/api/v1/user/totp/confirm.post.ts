import { useTotpCode } from "~~/server/core/totp";
import { enforceRateLimit } from "~~/server/utils/rateLimit";
import { normalizeTotpCode } from "~~/server/utils/totp";

defineRouteMeta({
    openAPI: {
        description: "Finish setting two-factor codes up with a first code from the authenticator app: from then on, logging in with the password asks for one",
        tags: ["user"],
        operationId: "confirmMyTwoFactorSetup",
        requestBody: {
            content: {
                "application/json": {
                    schema: { type: "object", required: ["code"], properties: { code: { type: "string", description: "The 6 digits the app shows" } } }
                }
            }
        },
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["enabled"], properties: { enabled: { type: "boolean" } } } } } },
            "400": { description: "Wrong code, or no setup in progress", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "429": { description: "Too many attempts", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    enforceRateLimit(event, `totp-confirm:${userId}`, 10, 15 * 60 * 1000);

    const body = await readBody(event).catch(() => null);
    const code = normalizeTotpCode(body?.code);
    if (!code || !await useTotpCode(userId, code, true)) {
        throw createError({ statusCode: 400, statusMessage: "Wrong two-factor code" });
    }
    return { enabled: true };
});
