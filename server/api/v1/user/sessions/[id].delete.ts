import { endSession } from "~~/server/utils/loginSession";

defineRouteMeta({
    openAPI: {
        description: "Revoke one of the currently authenticated user's own login sessions, signing that device out immediately",
        tags: ["user"],
        operationId: "deleteMySession",
        parameters: [
            {
                name: "id",
                in: "path",
                required: true,
                description: "Session ID",
                schema: { type: "string" }
            }
        ],
        responses: {
            "200": {
                description: ""
            },
            "400": {
                description: "Missing session ID",
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/NuxtError" }
                    }
                }
            },
            "401": {
                description: "Not authenticated",
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/NuxtError" }
                    }
                }
            },
            "404": {
                description: "No session with that ID owned by the requesting user",
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/NuxtError" }
                    }
                }
            }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);

    const id = getRouterParam(event, "id");
    if (!id) {
        throw createError({ statusCode: 400, statusMessage: "Missing session ID" });
    }

    if (!await endSession(userId, id)) {
        throw createError({ statusCode: 404, statusMessage: "No session with that ID" });
    }

    return { removed: true };
});
