import { passwordRequestStatus } from "~~/server/utils/passwordRequests";

defineRouteMeta({
    openAPI: {
        description: "What became of a password request: `pending`, `completed` (log in with the new password), `dismissed` on the other device, or `expired`. The ID is only known to whoever made the request",
        tags: ["auth"],
        operationId: "getPasswordRequestStatus",
        parameters: [{ name: "id", in: "path", required: true, description: "ID from POST /api/v1/auth/password/request", schema: { type: "string" } }],
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["status"], properties: { status: { type: "string", enum: ["pending", "completed", "dismissed", "expired"] } } } } } }
        }
    },
});

export default defineEventHandler((event) => {
    return { status: passwordRequestStatus(getRouterParam(event, "id") ?? "") };
});
