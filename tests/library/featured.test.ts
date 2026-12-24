import { describe, expect, test } from "bun:test";
import { FEATURED_TITLE_MAX, normalizeFeaturedTitle } from "../../server/utils/featuredRules";

describe("featured track title", () => {
    test("is trimmed and its inner whitespace collapsed", () => {
        expect(normalizeFeaturedTitle("  God Emperor Doom\n wants   you to listen to this...  ")).toBe("God Emperor Doom wants you to listen to this...");
    });

    test("is mandatory", () => {
        expect(normalizeFeaturedTitle("")).toBeNull();
        expect(normalizeFeaturedTitle("   \t ")).toBeNull();
        expect(normalizeFeaturedTitle(undefined)).toBeNull();
        expect(normalizeFeaturedTitle(42)).toBeNull();
    });

    test("is capped in characters, not UTF-16 units", () => {
        expect(normalizeFeaturedTitle("a".repeat(FEATURED_TITLE_MAX))).toHaveLength(FEATURED_TITLE_MAX);
        expect(normalizeFeaturedTitle("a".repeat(FEATURED_TITLE_MAX + 1))).toBeNull();
        // emoji are two UTF-16 units each: FEATURED_TITLE_MAX of them still fit
        expect(normalizeFeaturedTitle("🎵".repeat(FEATURED_TITLE_MAX))).not.toBeNull();
        expect(normalizeFeaturedTitle("聴".repeat(FEATURED_TITLE_MAX))).not.toBeNull();
    });
});
