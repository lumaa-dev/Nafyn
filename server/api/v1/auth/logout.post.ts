import { endSession } from "~~/server/utils/loginSession";

defineRouteMeta({
    openAPI: {
        description: "Revoke the currently authenticated session (the one making this request), signing this device out server-side",
        tags: ["auth"],
        operationId: "logout",
        responses: {
            "200": {
                description: ""
            },
            "401": {
                description: "Not authenticated",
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
    const { sub: userId, jti } = await requireAuthToken(event);

    await endSession(userId, jti);

    return { loggedOut: true };
});
