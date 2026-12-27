// what every way of logging in ends with, and what ends a login
import type { H3Event } from "h3";
import { randomUUID } from "node:crypto";
import type { NafynUser } from "../entity/NafynUser";
import { createSession, listActiveSessions, revokeSession } from "../core/sessions";
import { deleteApnDataForSession } from "./apn";
import { getClientIP } from "./clientIp";
import { signAuthToken } from "./jwt";
import { markSessionRevoked } from "./sessionCache";
import { closeUnityConnectionsForSession } from "./unityRegistry";

const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000; // mirrors signAuthToken's own "7d" expiresIn

/** opens a session for whoever sent this request, and answers with its token */
export async function openSession(event: H3Event, user: NafynUser): Promise<{ user: NafynUser, token: string }> {
    const jti = randomUUID();
    await createSession(user.id, jti, getHeader(event, "user-agent") ?? null, getClientIP(event), Date.now() + SESSION_LIFETIME_MS);
    return { user, token: signAuthToken(user.id, jti) };
}

/** signs one device out; false when the account has no such session */
export async function endSession(userId: string, id: string): Promise<boolean> {
    if (!await revokeSession(userId, id)) return false;
    markSessionRevoked(id);
    closeUnityConnectionsForSession(userId, id);
    // the device behind this login stops receiving pushes with it
    await deleteApnDataForSession(id);
    return true;
}

export async function endOtherSessions(userId: string, keep: string): Promise<void> {
    for (const session of await listActiveSessions(userId)) {
        if (session.id !== keep) await endSession(userId, session.id);
    }
}
