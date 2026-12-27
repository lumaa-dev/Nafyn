// One-time codes that carry a login from the web page of a passkey login (app/pages/passkey.vue) to the app that
// opened it. The apps can't ask for the passkey themselves: that needs the instance's address built into the app, and
// Nafyn runs at any address. So the page logs in, and hands this code over through `nafyn://`.
//
// Another app could register that scheme and catch the code. It is worth nothing without the verifier only the real
// app knows, whose SHA-256 it gave the page beforehand (PKCE, RFC 7636, S256). In memory: a code lives two minutes.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

interface LoginCode {
    userId: string,
    challenge: string,
    expiresAt: number
}

const TTL_MS = 2 * 60 * 1000;
const MAX_CODES = 10_000;

const codes = new Map<string, LoginCode>();

/** base64url of a SHA-256 */
export function isCodeChallenge(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function createLoginCode(userId: string, challenge: string, now = Date.now()): string {
    for (const [code, entry] of codes) {
        if (entry.expiresAt > now && codes.size < MAX_CODES) break;
        codes.delete(code);
    }
    const code = randomBytes(32).toString("base64url");
    codes.set(code, { userId, challenge, expiresAt: now + TTL_MS });
    return code;
}

/** whose login the code is, null when it is unknown, used, too old, or the verifier is not the right one. Works once. */
export function takeLoginCode(code: string, verifier: string, now = Date.now()): string | null {
    const entry = codes.get(code);
    codes.delete(code);
    if (!entry || entry.expiresAt <= now) return null;
    const actual = createHash("sha256").update(verifier).digest();
    const expected = Buffer.from(entry.challenge, "base64url");
    return expected.length === actual.length && timingSafeEqual(expected, actual) ? entry.userId : null;
}
