import { signPurposeToken } from "~~/server/utils/jwt";
import { PASSKEY_TICKET } from "~~/server/utils/webauthn";

defineRouteMeta({
    openAPI: {
        description: "For the apps: a ticket that lets the instance's own web page add a passkey to this account. The app opens `/passkey#ticket=<ticket>` in the system's browser, where a passkey of this address can be made; the page sends the ticket instead of a login token to the two passkeys/register routes. Good for five minutes, and for nothing else",
        tags: ["user"],
        operationId: "createPasskeyTicket",
        responses: {
            "200": { description: "", content: { "application/json": { schema: { type: "object", required: ["ticket"], properties: { ticket: { type: "string" } } } } } },
            "401": { description: "Not authenticated", content: { "application/json": { schema: { $ref: "#/components/schemas/NuxtError" } } } }
        }
    },
});

export default defineEventHandler(async (event) => {
    const { sub, jti } = await requireAuthToken(event);
    return { ticket: signPurposeToken(PASSKEY_TICKET, { userId: sub, session: jti }, "5m") };
});
