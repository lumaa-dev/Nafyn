// "I forgot my password" for someone still logged in somewhere: the request made on the login page shows up as a
// prompt on the account's latest-used active session, where the new password is typed. Whoever asked only ever learns
// what became of the request.
//
// Kept in memory like the passkey challenges: a request lives ten minutes, and losing it to a restart means asking
// again. Pure apart from that map (`bun test`).
import { randomUUID } from "node:crypto";

export type PasswordRequestStatus = "pending" | "completed" | "dismissed" | "expired";

export interface PasswordRequest {
    id: string,
    userId: string,
    /** the latest-used active session when the request was made */
    sessionId: string,
    /** what asked, e.g. "Safari on iPhone" */
    device: string,
    createdAt: number,
    expiresAt: number,
    status: Exclude<PasswordRequestStatus, "expired">
}

const TTL_MS = 10 * 60 * 1000;
// how long the session the request was made for has to show signs of life before another one is asked
const TAKEOVER_AFTER_MS = 20 * 1000;
const MAX_REQUESTS = 10_000;

const requests = new Map<string, PasswordRequest>();
const byUser = new Map<string, string>();

function forget(request: PasswordRequest): void {
    requests.delete(request.id);
    if (byUser.get(request.userId) === request.id) byUser.delete(request.userId);
}

/** One per account: a new request takes the place of the one before it. */
export function createPasswordRequest(userId: string, sessionId: string, device: string, now = Date.now()): PasswordRequest {
    const previous = pendingPasswordRequest(userId, now);
    if (previous) forget(previous);
    for (const old of requests.values()) {
        if (old.expiresAt > now && requests.size < MAX_REQUESTS) break;
        forget(old);
    }

    const request: PasswordRequest = { id: randomUUID(), userId, sessionId, device, createdAt: now, expiresAt: now + TTL_MS, status: "pending" };
    requests.set(request.id, request);
    byUser.set(userId, request.id);
    return request;
}

export function passwordRequestStatus(id: string, now = Date.now()): PasswordRequestStatus {
    const request = requests.get(id);
    if (!request) return "expired";
    return request.status === "pending" && request.expiresAt <= now ? "expired" : request.status;
}

export function pendingPasswordRequest(userId: string, now = Date.now()): PasswordRequest | null {
    const request = requests.get(byUser.get(userId) ?? "");
    return request && request.status === "pending" && request.expiresAt > now ? request : null;
}

/** false when it was already answered (or replaced, or too old) */
export function finishPasswordRequest(id: string, status: "completed" | "dismissed", now = Date.now()): boolean {
    const request = requests.get(id);
    if (!request || request.status !== "pending" || request.expiresAt <= now) return false;
    request.status = status;
    return true;
}

export function forgetPasswordRequests(userId: string): void {
    for (const request of requests.values()) if (request.userId === userId) forget(request);
}

/**
 * The session that is prompted: the latest-used one when the request was made. A browser tab closed days ago can be
 * that one, though, so when it shows no sign of life the session used most recently takes over.
 */
export function promptedSession(request: PasswordRequest, active: { id: string, lastSeenAt: number }[], now = Date.now()): string | null {
    const target = active.find((session) => session.id === request.sessionId);
    if (target && (target.lastSeenAt >= request.createdAt || now - request.createdAt < TAKEOVER_AFTER_MS)) return target.id;
    return latestUsed(active)?.id ?? null;
}

export function latestUsed<T extends { lastSeenAt: number }>(sessions: T[]): T | null {
    return sessions.reduce<T | null>((latest, session) => !latest || session.lastSeenAt > latest.lastSeenAt ? session : latest, null);
}
