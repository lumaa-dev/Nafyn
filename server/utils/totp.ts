// Time-based one-time passwords (RFC 6238, the 6 digits of an authenticator app: SHA-1, 30 seconds). Pure, no Nitro
// auto-imports, so it runs under `bun test`. Who has one, and which codes were used, is core/totp.ts.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const STEP_SECONDS = 30;
const DIGITS = 6;
// 160 bits, what RFC 4226 recommends for SHA-1
const SECRET_BYTES = 20;
// a code is still taken one step late or early: phones' clocks drift, and people type slowly
const DRIFT_STEPS = 1;

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
    let out = "";
    let buffer = 0;
    let bits = 0;
    for (const byte of bytes) {
        buffer = (buffer << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            out += BASE32[(buffer >>> bits) & 31];
        }
        buffer &= (1 << bits) - 1;
    }
    return bits > 0 ? out + BASE32[(buffer << (5 - bits)) & 31] : out;
}

export function base32Decode(text: string): Buffer {
    const out: number[] = [];
    let buffer = 0;
    let bits = 0;
    for (const char of text.toUpperCase().replace(/[\s=-]/g, "")) {
        const value = BASE32.indexOf(char);
        if (value < 0) throw new Error("Not base32");
        buffer = (buffer << 5) | value;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            out.push((buffer >>> bits) & 255);
        }
        buffer &= (1 << bits) - 1;
    }
    return Buffer.from(out);
}

/** a new secret, as authenticator apps take it typed by hand */
export function newTotpSecret(): string {
    return base32Encode(randomBytes(SECRET_BYTES));
}

/** the code of one 30-second step (steps since 1970) */
export function totpCode(secret: string, step: number): string {
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(step));
    const hash = createHmac("sha1", base32Decode(secret)).update(counter).digest();
    const offset = hash[hash.length - 1]! & 15;
    const value = hash.readUInt32BE(offset) & 0x7fffffff;
    return String(value % 10 ** DIGITS).padStart(DIGITS, "0");
}

export function totpStep(nowMs: number): number {
    return Math.floor(nowMs / 1000 / STEP_SECONDS);
}

/** what someone typed or pasted ("123 456") as the 6 digits of a code, null when it is not one */
export function normalizeTotpCode(input: unknown): string | null {
    if (typeof input !== "string") return null;
    const digits = input.replace(/[\s-]/g, "");
    return /^\d{6}$/.test(digits) ? digits : null;
}

/**
 * The step `code` belongs to, null when it is not valid now. A step at or before `lastStep` is never accepted: a code
 * someone looked at over a shoulder, or caught on the way, works once.
 */
export function matchTotp(secret: string, code: string, nowMs: number, lastStep: number): number | null {
    const now = totpStep(nowMs);
    let match: number | null = null;
    for (let step = now - DRIFT_STEPS; step <= now + DRIFT_STEPS; step++) {
        const equal = timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(code));
        if (equal && step > lastStep) match = step;
    }
    return match;
}

/** the address behind the QR code, which authenticator apps also open directly */
export function totpUri(secret: string, username: string, issuer: string): string {
    const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(username)}`;
    return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}`;
}
