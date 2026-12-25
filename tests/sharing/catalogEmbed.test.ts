import { describe, expect, test } from "bun:test";
import { buildCatalogEmbed, type CatalogEmbedLabels } from "../../app/utils/catalogEmbed";
import { DISCORD_EMBED_MAX_BYTES } from "../../app/utils/playlistEmbed";
import type { CatalogPreview } from "../../server/entity/media/CatalogPreview";

const ORIGIN = "https://nafyn.example";
const COVER_ID = "11111111-2222-3333-4444-555555555555";

const labels: CatalogEmbedLabels = { kind: "Album", date: "May 10, 1994", trackCount: "2 tracks", listeners: null, more: (n) => `and ${n} more`, open: "Open in Nafyn" };

function preview(patch: Partial<CatalogPreview> = {}): CatalogPreview {
    return {
        kind: "album",
        id: "al",
        releaseId: null,
        title: "Weezer",
        artist: { id: "ar", name: "Weezer" },
        album: null,
        type: "album",
        releaseDate: "1994-05-10",
        duration: 0,
        label: "DGC",
        text: "Blue Album",
        listeners: null,
        image: `/api/v1/art/release-group/${COVER_ID}/500`,
        items: [
            { id: "t1", title: "My Name Is Jonas", duration: 204, releaseDate: null },
            { id: "t2", title: "No One Else", duration: 184, releaseDate: null }
        ],
        itemTotal: 2,
        ...patch
    };
}

const song = (patch: Partial<CatalogPreview> = {}) => preview({ kind: "track", id: "t1", title: "Buddy Holly", type: null, duration: 159, album: { id: "al", title: "Weezer (Blue)" }, items: [], itemTotal: 0, ...patch });

describe("catalog link preview", () => {
    test("an album: artist, date, track count and label", () => {
        const embed = buildCatalogEmbed(preview(), ORIGIN, labels);
        expect(embed.url).toBe("https://nafyn.example/a/al");
        expect(embed.ogType).toBe("music.album");
        expect(embed.description).toBe("Weezer · Album · May 10, 1994 · 2 tracks · DGC");
        expect(embed.music).toEqual([
            { property: "music:musician", content: "https://nafyn.example/ar/ar" },
            { property: "music:release_date", content: "1994-05-10" }
        ]);
    });

    test("an album opened on another release links to that release", () => {
        expect(buildCatalogEmbed(preview({ releaseId: "re" }), ORIGIN, labels).url).toBe("https://nafyn.example/a/al?release=re");
    });

    test("a song: length, album and artist", () => {
        const embed = buildCatalogEmbed(song(), ORIGIN, { ...labels, kind: "Track", trackCount: null });
        expect(embed.ogType).toBe("music.song");
        expect(embed.description).toBe("Weezer · Weezer (Blue) · Track · 2:39 · May 10, 1994 · DGC");
        expect(embed.music.slice(0, 2)).toEqual([
            { property: "music:duration", content: "159" },
            { property: "music:album", content: "https://nafyn.example/a/al" }
        ]);
    });

    test("an artist: described by the biography, releases listed with their year", () => {
        const embed = buildCatalogEmbed(preview({
            kind: "artist", id: "ar", artist: null, text: "A band\nfrom Los Angeles", label: null,
            items: [{ id: "al", title: "Pinkerton", duration: 0, releaseDate: "1996-09-24" }], itemTotal: 9
        }), ORIGIN, labels);
        expect(embed.ogType).toBe("profile");
        expect(embed.description).toBe("A band from Los Angeles");
        expect(embed.music).toEqual([]);
        const list = JSON.parse(embed.discordEmbed).components[2].content;
        expect(list).toBe("- **Pinkerton** - 1996\n-# and 8 more");
    });

    test("the image is one a crawler can open without a login", () => {
        expect(buildCatalogEmbed(preview(), ORIGIN, labels).image).toBe(`https://coverartarchive.org/release-group/${COVER_ID}/front-500`);
        expect(buildCatalogEmbed(preview({ image: "/api/v1/library/x/cover" }), ORIGIN, labels).image).toBeNull();
    });

    test("a title cannot close the script element, style the text or mention", () => {
        const { discordEmbed } = buildCatalogEmbed(song({ title: "</script>*@everyone*" }), ORIGIN, labels);
        expect(discordEmbed).not.toContain("</script>");
        expect(discordEmbed).not.toContain("@everyone");
        expect(JSON.parse(discordEmbed)).toMatchObject({ type: 17 });
    });

    test("long Japanese names and a long text still fit Discord's limit", () => {
        const long = "二十歳の恋".repeat(60);
        const items = Array.from({ length: 40 }, (_, i) => ({ id: `t${i}`, title: long, duration: 200, releaseDate: null }));
        const { discordEmbed } = buildCatalogEmbed(preview({ title: long, artist: { id: "ar", name: long }, text: long, label: long, items, itemTotal: 40 }), ORIGIN, labels);
        expect(new TextEncoder().encode(discordEmbed).length).toBeLessThanOrEqual(DISCORD_EMBED_MAX_BYTES);
    });
});
