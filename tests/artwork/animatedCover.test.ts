import { describe, expect, test } from "bun:test";
import { animatedCoverUrl, isSameAlbum, parseVariants, pickVariant, variantFile } from "../../server/utils/animatedCoverParse";

const base = "https://mvod.itunes.apple.com/itunes-assets/a/P1_default.m3u8";
const master = `#EXTM3U
#EXT-X-I-FRAME-STREAM-INF:AVERAGE-BANDWIDTH=10,BANDWIDTH=11,CODECS="avc1.64001f",RESOLUTION=1080x1080,URI="iframes.m3u8"
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=2087819,_AVG-BANDWIDTH=1,BANDWIDTH=2300490,CODECS="avc1.64001f",RESOLUTION=768x768
https://mvod.itunes.apple.com/itunes-assets/b/768.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=1579262,BANDWIDTH=1738552,CODECS="hvc1.2.20000000.L123.B0",RESOLUTION=768x768
768-hevc.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=3775441,BANDWIDTH=4112999,CODECS="avc1.640020",RESOLUTION=1080x1080
1080.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=9733628,BANDWIDTH=10802484,CODECS="avc1.640020",RESOLUTION=1080x1080
1080-heavy.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=9,BANDWIDTH=9,CODECS="avc1.640020",RESOLUTION=1080x1080
https://elsewhere.example/1080.m3u8
`;

describe("animated cover playlists", () => {
    const variants = parseVariants(master, base);

    test("lists the video renditions of Apple's host, relative URLs resolved", () => {
        expect(variants.map((variant) => variant.url.split("/").pop())).toEqual(["768.m3u8", "768-hevc.m3u8", "1080.m3u8", "1080-heavy.m3u8"]);
        expect(variants[0]).toMatchObject({ width: 768, bandwidth: 2087819 });
    });

    test("picks the lightest H.264 one that is wide enough, else the widest", () => {
        expect(pickVariant(variants, 760)?.url).toEndWith("/768.m3u8");
        expect(pickVariant(variants, 1070)?.url).toEndWith("/1080.m3u8");
        expect(pickVariant(variants, 4000)?.width).toBe(1080);
        expect(pickVariant(variants.filter((variant) => variant.codecs.startsWith("hvc1")), 100)).toBeNull();
    });

    test("finds the file behind a rendition", () => {
        expect(variantFile(`#EXTM3U\n#EXT-X-MAP:URI="P1-.mp4",BYTERANGE="879@0"\n`, base)).toBe("https://mvod.itunes.apple.com/itunes-assets/a/P1-.mp4");
        expect(variantFile("#EXTM3U\n", base)).toBeNull();
    });

    test("accepts nothing but https on Apple's video host", () => {
        expect(animatedCoverUrl(base)).toBe(base);
        for (const url of ["http://mvod.itunes.apple.com/a.mp4", "https://mvod.itunes.apple.com.evil.test/a.mp4", "https://mvod.itunes.apple.com:8443/a.mp4", "https://127.0.0.1/a.mp4", "not a url", null]) {
            expect(animatedCoverUrl(url)).toBeNull();
        }
    });
});

test("an animated cover is only taken from the album asked for, any edition of it", () => {
    expect(isSameAlbum("Meteora", "Meteora (20th Anniversary Edition)")).toBe(true);
    expect(isSameAlbum("Second to One", "Second to One - EP")).toBe(true);
    expect(isSameAlbum("二十歳の恋", "二十歳の恋")).toBe(true);
    expect(isSameAlbum("(What's the Story) Morning Glory?", "(What's The Story) Morning Glory? [Remastered]")).toBe(true);
    expect(isSameAlbum("Some Compilation", "Meteora")).toBe(false);
    expect(isSameAlbum("Rare", "Rare - Deluxe Edition")).toBe(true);
    expect(isSameAlbum("Greatest Hits", "Greatest Hits II")).toBe(false);
    expect(isSameAlbum("1989", "1989 (Taylor's Version)")).toBe(false);
});
