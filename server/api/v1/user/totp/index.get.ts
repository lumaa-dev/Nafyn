import { totpEnabledAt } from "~~/server/core/totp";

defineRouteMeta({
    openAPI: {
        description: "Whether the logged-in account has two-factor codes on, and since when",
        tags: ["user"],
        operationId: "getMyTwoFactor",
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["enabled", "enabledAt"], properties: { enabled: { type: "boolean" }, enabledAt: { type: ["number", "null"], description: "Unix timestamp (milliseconds)" } } } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub: userId } = await requireAuthToken(event);
    const enabledAt = await totpEnabledAt(userId);
    return { enabled: enabledAt !== null, enabledAt };
});
