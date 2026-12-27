// Two-factor codes (TOTP) of an account: optional, one authenticator secret per account. With it on, logging in with
// the password also asks for the current code, and the code can stand in for a forgotten password
// (api/v1/auth/password/reset.post.ts). A passkey login never asks for one: a passkey already is two factors.
//
// The server needs the secret itself to check a code, so it can't be hashed like a password. It is encrypted with a
// key derived from JWT_SECRET: a stolen database alone is not enough to make codes. The other side of that: changing
// JWT_SECRET makes every stored secret unreadable, and those accounts have to be reset by the operator (README).
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { getUsersDb } from "./db";
import { deriveKey } from "../utils/jwt";
import { matchTotp, newTotpSecret } from "../utils/totp";

interface TotpRow {
    userId: string,
    secret: string,
    // NULL while the setup has not been confirmed with a first code: nothing asks for codes until then
    enabledAt: number | null,
    lastStep: number
}

function encrypt(plain: string, userId: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", deriveKey("totp"), iv).setAAD(Buffer.from(userId));
    const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

function decrypt(stored: string, userId: string): string {
    const bytes = Buffer.from(stored, "base64");
    const decipher = createDecipheriv("aes-256-gcm", deriveKey("totp"), bytes.subarray(0, 12)).setAAD(Buffer.from(userId));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
}

async function getRow(userId: string): Promise<TotpRow | null> {
    const row = await getUsersDb().prepare(`SELECT * FROM user_totp WHERE userId = ?`).get(userId) as TotpRow | undefined;
    return row ?? null;
}

/** when two-factor codes were turned on, null = off */
export async function totpEnabledAt(userId: string): Promise<number | null> {
    return (await getRow(userId))?.enabledAt ?? null;
}

/** starts (or starts over) a setup: the secret to put in the authenticator. Never touches one that is already on. */
export async function beginTotpSetup(userId: string): Promise<string | null> {
    const secret = newTotpSecret();
    const db = getUsersDb();
    await db.prepare(`DELETE FROM user_totp WHERE userId = ? AND enabledAt IS NULL`).run(userId);
    const result = await db.prepare(`
        INSERT IGNORE INTO user_totp (userId, secret, enabledAt, lastStep) VALUES (?, ?, NULL, 0)
    `).run(userId, encrypt(secret, userId));
    return result.changes > 0 ? secret : null;
}

/**
 * Checks a code, and uses it up. `pending` checks the one that confirms a setup instead, which turns codes on.
 */
export async function useTotpCode(userId: string, code: string, pending = false): Promise<boolean> {
    const row = await getRow(userId);
    if (!row || (row.enabledAt === null) !== pending) return false;

    let secret: string;
    try {
        secret = decrypt(row.secret, userId);
    } catch {
        console.error(`[totp] the two-factor secret of account ${userId} can't be read: JWT_SECRET has changed since it was set up (see README, "Two-factor codes").`);
        throw createError({ statusCode: 500, statusMessage: "Two-factor codes can't be checked on this server right now. Ask its administrator" });
    }

    const step = matchTotp(secret, code, Date.now(), Number(row.lastStep));
    if (step === null) return false;
    // the condition on lastStep makes two requests racing with the same code count as one
    const result = await getUsersDb().prepare(`
        UPDATE user_totp SET lastStep = :step, enabledAt = COALESCE(enabledAt, :now)
        WHERE userId = :userId AND lastStep < :step AND enabledAt IS ${pending ? "NULL" : "NOT NULL"}
    `).run({ step, now: Date.now(), userId });
    return result.changes > 0;
}

/** turns two-factor codes off; also the erasure helper (GDPR art. 17) */
export async function deleteTotp(userId: string): Promise<boolean> {
    const result = await getUsersDb().prepare(`DELETE FROM user_totp WHERE userId = ?`).run(userId);
    return result.changes > 0;
}
