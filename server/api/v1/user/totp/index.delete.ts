import { deleteTotp } from "~~/server/core/totp";
import { requireOwnPassword } from "~~/server/utils/password";

defineRouteMeta({
    openAPI: {
        description: "Turn two-factor codes off. Needs the account's password",
        tags: ["user"],
        operationId: "deleteMyTwoFactor",
        requestBody: {
            content: {
                "application/json": {
                    schema: { type: "object", required: ["password"], properties: { password: { type: "string" } } }
                }
            }
        },
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["enabled"], properties: { enabled: { type: "boolean" } } } } } },
            "400": { description: "Missing password", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "403": { description: "Wrong password", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "429": { description: "Too many attempts", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    const body = await readBody(event).catch(() => null);
    await requireOwnPassword(event, userId, body?.password);

    await deleteTotp(userId);
    return { enabled: false };
});
