import { describe, expect, test } from "bun:test";
import { isBrowserNavigation, linkPreviewTarget } from "../../server/utils/linkPreviewTarget";

const ID = "11111111-2222-3333-4444-555555555555";
const RELEASE = "aaaaaaaa-2222-3333-4444-555555555555";

describe("which requests get a link preview", () => {
    test("the three catalog pages, and an album's release", () => {
        expect(linkPreviewTarget(`/t/${ID}?l=fr`)).toEqual({ kind: "track", id: ID, releaseId: null });
        expect(linkPreviewTarget(`/ar/${ID}/`)).toEqual({ kind: "artist", id: ID, releaseId: null });
        expect(linkPreviewTarget(`/a/${ID}?release=${RELEASE}`)).toEqual({ kind: "album", id: ID, releaseId: RELEASE });
    });

    test("nothing else, and no id that isn't a UUID", () => {
        for (const path of ["/", `/l/a/${ID}`, `/a/${ID}/x`, "/a/..%2Fartist", "/t/123"]) expect(linkPreviewTarget(path)).toBeNull();
        expect(linkPreviewTarget(`/a/${ID}?release=../x`)?.releaseId).toBeNull();
    });

    test("a browser is a person, unless it names itself as a crawler", () => {
        expect(isBrowserNavigation("document", "Mozilla/5.0 (Macintosh) Safari/605.1.15")).toBe(true);
        expect(isBrowserNavigation("document", "Mozilla/5.0 facebookexternalhit/1.1 Facebot Twitterbot/1.0")).toBe(false);
        expect(isBrowserNavigation(undefined, "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)")).toBe(false);
    });
});
