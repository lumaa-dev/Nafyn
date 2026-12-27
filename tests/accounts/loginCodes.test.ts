import { describe, expect, test } from "bun:test";
import { createLoginCode, isCodeChallenge, takeLoginCode } from "../../server/utils/loginCodes";

// the pair of RFC 7636, appendix B
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

describe("one-time login codes", () => {
    test("worth a login once, to whoever knows the verifier", () => {
        const code = createLoginCode("user", CHALLENGE, 0);
        expect(takeLoginCode(code, VERIFIER, 1000)).toBe("user");
        expect(takeLoginCode(code, VERIFIER, 1000)).toBeNull();
    });

    test("a wrong verifier uses it up, and it gets old", () => {
        const caught = createLoginCode("user", CHALLENGE, 0);
        expect(takeLoginCode(caught, "guess", 1000)).toBeNull();
        expect(takeLoginCode(caught, VERIFIER, 1000)).toBeNull();
        expect(takeLoginCode(createLoginCode("user", CHALLENGE, 0), VERIFIER, 3 * 60_000)).toBeNull();
    });

    test("a challenge is an unpadded base64url SHA-256", () => {
        expect(isCodeChallenge(CHALLENGE)).toBe(true);
        for (const wrong of [`${CHALLENGE}=`, CHALLENGE.slice(1), "", 1, null]) expect(isCodeChallenge(wrong)).toBe(false);
    });
});
