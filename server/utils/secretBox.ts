// Encryption of the few secrets the server has to be able to read back (two-factor secrets, Discord tokens), so a
// stolen database alone gives none of them away: AES-256-GCM with a key derived from JWT_SECRET, one per purpose, tied
// to the account the secret belongs to. The other side of that: changing JWT_SECRET makes them all unreadable.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { deriveKey } from "./jwt";

export function sealSecret(purpose: string, plain: string, userId: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", deriveKey(purpose), iv);
    cipher.setAAD(Buffer.from(userId));
    const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

/** throws when the secret was sealed for another purpose or account, or with another JWT_SECRET */
export function openSecret(purpose: string, stored: string, userId: string): string {
    const bytes = Buffer.from(stored, "base64");
    const decipher = createDecipheriv("aes-256-gcm", deriveKey(purpose), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(userId));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
}
