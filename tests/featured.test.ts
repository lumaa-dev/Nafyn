import { describe, expect, test } from "bun:test";
import { FEATURED_PLAYLIST_ID, FEATURED_TITLE_MAX, isFeaturedPlaylistId, normalizeFeaturedTitle } from "../server/utils/featuredRules";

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

describe("Featured Tracks playlist id", () => {
    test("is virtual: never a UUID, never a Replay Mix id", () => {
        expect(isFeaturedPlaylistId(FEATURED_PLAYLIST_ID)).toBe(true);
        expect(FEATURED_PLAYLIST_ID).not.toMatch(/^[0-9a-f]{8}-/);
        expect(isFeaturedPlaylistId("replay-2026")).toBe(false);
        expect(isFeaturedPlaylistId(undefined)).toBe(false);
    });
});

describe("featured.created webhook event", () => {
    test("is a known event, and instance webhooks receive it", async () => {
        const { NOTIFICATION_EVENTS, GLOBAL_WEBHOOK_EVENTS, REQUEST_EVENTS, isNotificationEvent } = await import("../server/entity/Notification");
        expect(isNotificationEvent("featured.created")).toBe(true);
        expect(NOTIFICATION_EVENTS).toContain("featured.created");
        expect(GLOBAL_WEBHOOK_EVENTS).toContain("featured.created");
        // a release subscription is still one person's business
        expect(GLOBAL_WEBHOOK_EVENTS).not.toContain("release.out");
        for (const event of REQUEST_EVENTS) expect(GLOBAL_WEBHOOK_EVENTS).toContain(event);
    });
});
