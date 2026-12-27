// the rules a password follows, and asking for it again before something that a stolen session must not be able to do
import bcrypt from "bcrypt";
import type { H3Event } from "h3";
import { getPasswordHashById, setPasswordHash } from "../core/users";
import { enforceRateLimit, resetRateLimit } from "./rateLimit";

const MIN_PASSWORD_LENGTH = 8;
// bcrypt only ever reads the first 72 bytes of its input and silently ignores the rest, so a longer password
// would be accepted but only partly checked. Refuse it rather than pretend.
const MAX_PASSWORD_BYTES = 72;
const COST = 12;

const MAX_ATTEMPTS = 5;
const WINDOW_MS = 15 * 60 * 1000;

export function assertValidPassword(password: string): void {
    if (password.length < MIN_PASSWORD_LENGTH) {
        throw createError({ statusCode: 400, statusMessage: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` });
    }
    if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
        throw createError({ statusCode: 400, statusMessage: `Password must be at most ${MAX_PASSWORD_BYTES} bytes` });
    }
}

// async: hashSync at cost 12 blocks the whole event loop (every other user's request) for a few hundred ms
export function hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, COST);
}

export async function changePassword(userId: string, password: string): Promise<void> {
    assertValidPassword(password);
    await setPasswordHash(userId, await hashPassword(password));
}

/** throws unless `password` is the account's own, with a limit on how often it can be tried */
export async function requireOwnPassword(event: H3Event, userId: string, password: unknown): Promise<void> {
    if (typeof password !== "string" || !password) {
        throw createError({ statusCode: 400, statusMessage: "Missing password" });
    }
    const key = `own-password:${userId}`;
    enforceRateLimit(event, key, MAX_ATTEMPTS, WINDOW_MS);
    const hash = await getPasswordHashById(userId);
    // 403, not 401: the session is fine, and a client signs out on a 401
    if (!hash || !await bcrypt.compare(password, hash)) {
        throw createError({ statusCode: 403, statusMessage: "Wrong password" });
    }
    resetRateLimit(key);
}
