import { listActiveSessions } from "~~/server/core/sessions";
import { endOtherSessions } from "~~/server/utils/loginSession";
import { assertValidPassword, changePassword } from "~~/server/utils/password";
import { finishPasswordRequest, pendingPasswordRequest, promptedSession } from "~~/server/utils/passwordRequests";

defineRouteMeta({
    openAPI: {
        description: "Answer a password request with the account's new password. Only from the device it was shown on, and once",
        tags: ["user"],
        operationId: "answerMyPasswordRequest",
        parameters: [{ name: "id", in: "path", required: true, description: "ID from GET /api/v1/user/password-request", schema: { type: "string" } }],
        requestBody: {
            content: {
                "application/json": {
                    schema: { type: "object", required: ["password"], properties: { password: { type: "string", description: "The new one: at least 8 characters, at most 72 bytes" }, signOutOthers: { type: "boolean", description: "Also sign every other device out", default: false } } }
                }
            }
        },
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["changed"], properties: { changed: { type: "boolean" } } } } } },
            "400": { description: "A password that is too short or too long", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "404": { description: "No such request for this device, or it was answered or expired", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId, jti } = await requireAuthToken(event);

    const body = await readBody(event).catch(() => null);
    const password = typeof body?.password === "string" ? body.password : "";
    assertValidPassword(password);

    const request = pendingPasswordRequest(userId);
    if (!request || request.id !== getRouterParam(event, "id")
        || promptedSession(request, await listActiveSessions(userId)) !== jti
        || !finishPasswordRequest(request.id, "completed")) {
        throw createError({ statusCode: 404, statusMessage: "This request has expired" });
    }

    await changePassword(userId, password);
    if (body?.signOutOthers === true) await endOtherSessions(userId, jti);
    return { changed: true };
});
