import { describe, expect, test } from "bun:test";
import { labelUserAgent } from "../../server/utils/userAgent";

describe("labelUserAgent", () => {
    test("keeps the device name a native app sends", () => {
        for (const name of ["Nafyn on iPhone 17", "Nafyn on iPhone 13 Pro Max", "Nafyn on iPad Pro", "Nafyn on Pixel 9"]) {
            expect(labelUserAgent(name)).toBe(name);
        }
    });

    test("labels a browser by browser and OS", () => {
        const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
        expect(labelUserAgent(safari)).toBe("Safari on iPhone");
    });

    test("labels a product/version agent with its OS", () => {
        expect(labelUserAgent("Nafyn/1.0 (iPhone)")).toBe("Nafyn on iPhone");
    });
});
