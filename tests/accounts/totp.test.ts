import { describe, expect, test } from "bun:test";
import { base32Decode, base32Encode, matchTotp, newTotpSecret, normalizeTotpCode, totpCode, totpStep, totpUri } from "../../server/utils/totp";

// the SHA-1 test secret of RFC 6238, appendix B ("12345678901234567890")
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("two-factor codes", () => {
    // the RFC lists 8 digits: an authenticator shows the last 6
    test.each([
        [59, "287082"],
        [1111111109, "081804"],
        [1111111111, "050471"],
        [1234567890, "005924"],
        [2000000000, "279037"],
        [20000000000, "353130"]
    ])("RFC 6238 at %d s", (seconds, code) => {
        expect(totpCode(RFC_SECRET, totpStep(seconds * 1000))).toBe(code);
    });

    test("base32 goes both ways, and forgives how people type it", () => {
        expect(base32Encode(Buffer.from("12345678901234567890"))).toBe(RFC_SECRET);
        expect(base32Decode("gezd gnbv-gy3t qojq").toString()).toBe("1234567890");
        for (let length = 1; length <= 21; length++) {
            const bytes = Buffer.from(Array.from({ length }, (_, i) => (i * 37 + 200) & 255));
            expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
        }
        expect(newTotpSecret()).toMatch(/^[A-Z2-7]{32}$/);
    });

    test("a code is good for one step around its own, once", () => {
        const now = 1234567890_000;
        const step = totpStep(now);
        for (const drift of [-1, 0, 1]) expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, step + drift), now, 0)).toBe(step + drift);
        for (const drift of [-2, 2]) expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, step + drift), now, 0)).toBeNull();
        expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, step), now, step)).toBeNull();
        expect(matchTotp(RFC_SECRET, totpCode(RFC_SECRET, step - 1), now, step)).toBeNull();
    });

    test("what is typed", () => {
        expect(normalizeTotpCode(" 123 456 ")).toBe("123456");
        for (const wrong of ["12345", "1234567", "12345a", "", 123456, null]) expect(normalizeTotpCode(wrong)).toBeNull();
    });

    test("the QR code's address", () => {
        const uri = new URL(totpUri(RFC_SECRET, "lu.maa", "Nafyn (music.example.com)"));
        expect(uri.protocol).toBe("otpauth:");
        expect(decodeURIComponent(uri.pathname)).toEndWith("Nafyn (music.example.com):lu.maa");
        expect(uri.searchParams.get("issuer")).toBe("Nafyn (music.example.com)");
        expect(uri.searchParams.get("secret")).toBe(RFC_SECRET);
    });
});
