import { finishPasswordRequest, pendingPasswordRequest } from "~~/server/utils/passwordRequests";

defineRouteMeta({
    openAPI: {
        description: "Dismiss a password request: whoever asked is told so, and the password stays",
        tags: ["user"],
        operationId: "dismissMyPasswordRequest",
        parameters: [{ name: "id", in: "path", required: true, description: "ID from GET /api/v1/user/password-request", schema: { type: "string" } }],
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["dismissed"], properties: { dismissed: { type: "boolean" } } } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } },
            "404": { description: "No such request, or it was answered or expired", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);

    const request = pendingPasswordRequest(userId);
    if (!request || request.id !== getRouterParam(event, "id") || !finishPasswordRequest(request.id, "dismissed")) {
        throw createError({ statusCode: 404, statusMessage: "This request has expired" });
    }
    return { dismissed: true };
});
