import { beginTotpSetup } from "~~/server/core/totp";
import { getUserById } from "~~/server/core/users";
import { requireOwnPassword } from "~~/server/utils/password";
import { totpUri } from "~~/server/utils/totp";

defineRouteMeta({
    openAPI: {
        description: "Start setting two-factor codes up: the secret for the authenticator app, also as an `otpauth://` address (the content of the QR code). Nothing changes until POST /api/v1/user/totp/confirm gets a first code. Needs the account's password",
        tags: ["user"],
        operationId: "beginMyTwoFactorSetup",
        requestBody: {
            content: {
                "application/json": {
                    schema: { type: "object", required: ["password"], properties: { password: { type: "string" } } }
                }
            }
        },
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["secret", "uri"], properties: { secret: { type: "string", description: "Base32, as typed by hand" }, uri: { type: "string" } } } } } },
            "400": { description: "Missing password", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "403": { description: "Wrong password", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "409": { description: "Two-factor codes are already on", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "429": { description: "Too many attempts", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    const body = await readBody(event).catch(() => null);
    await requireOwnPassword(event, userId, body?.password);

    const user = await getUserById(userId);
    if (!user) throw createError({ statusCode: 401, statusMessage: "Not authenticated" });
    const secret = await beginTotpSetup(userId);
    if (!secret) throw createError({ statusCode: 409, statusMessage: "Two-factor codes are already on" });

    // which instance it is, for someone with an account on several (a ":" would end the name)
    const host = getRequestHost(event, { xForwardedHost: true }).split(":")[0];
    return { secret, uri: totpUri(secret, user.username, `Nafyn (${host})`) };
});
