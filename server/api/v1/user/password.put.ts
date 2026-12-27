import { endOtherSessions } from "~~/server/utils/loginSession";
import { assertValidPassword, changePassword, requireOwnPassword } from "~~/server/utils/password";

defineRouteMeta({
    openAPI: {
        description: "Change the password of the logged-in account",
        tags: ["user"],
        operationId: "changeMyPassword",
        requestBody: {
            content: {
                "application/json": {
                    schema: { type: "object", required: ["currentPassword", "password"], properties: { currentPassword: { type: "string" }, password: { type: "string", description: "The new one: at least 8 characters, at most 72 bytes" }, signOutOthers: { type: "boolean", description: "Also sign every other device out", default: false } } }
                }
            }
        },
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["changed"], properties: { changed: { type: "boolean" } } } } } },
            "400": { description: "Missing field, or a password that is too short or too long", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "403": { description: "Wrong current password", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "429": { description: "Too many attempts", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId, jti } = await requireAuthToken(event);

    const body = await readBody(event).catch(() => null);
    const password = typeof body?.password === "string" ? body.password : "";
    assertValidPassword(password);
    await requireOwnPassword(event, userId, body?.currentPassword);

    await changePassword(userId, password);
    if (body?.signOutOthers === true) await endOtherSessions(userId, jti);
    return { changed: true };
});
