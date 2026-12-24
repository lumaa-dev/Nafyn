// what GET /api/v1/search does with a query: one request of the kind asked for, answered in MusicBrainz' order
import { describe, expect, test } from "bun:test";
import { parseSearchKind, searchMusicBrainz } from "../../server/utils/musicbrainzSearch";

const credit = [{ name: "Lead", joinphrase: " feat. ", artist: { id: "a1", name: "Lead" } }, { name: "Guest", artist: { id: "a2", name: "Guest" } }];

function repo(body: unknown) {
    const calls: Array<{ path: string, params: Record<string, unknown> }> = [];
    return { calls, request: async (path: string, params: Record<string, unknown>) => { calls.push({ path, params }); return body; } } as never as Parameters<typeof searchMusicBrainz>[0] & { calls: typeof calls };
}

describe("searching MusicBrainz", () => {
    test.each([["album", "/release-group"], ["artist", "/artist"], ["track", "/recording"]] as const)("%s asks %s once, with the text as typed", async (kind, path) => {
        const mb = repo({});
        expect(await searchMusicBrainz(mb, kind, "AC/DC: Help! (live)", 20, 40)).toEqual([]);
        expect(mb.calls).toEqual([{ path, params: { query: "AC/DC: Help! (live)", limit: 20, offset: 40, dismax: "true" } }]);
    });

    test("rows keep MusicBrainz' order, whatever their score, type or date", async () => {
        const mb = repo({ "release-groups": [
            { id: "live", title: "Song (Live)", score: 40, "primary-type": "Album", "secondary-types": ["Live"], "artist-credit": credit },
            { id: "ep", title: "Song", score: 100, "primary-type": "EP", "first-release-date": "2020-02", "artist-credit": credit },
            { id: "odd", title: "Song", "primary-type": "Broadcast" }
        ] });
        const rows = await searchMusicBrainz(mb, "album", "song", 20, 0);
        expect(rows.map((row) => row.media!.id)).toEqual(["live", "ep", "odd"]);
        expect(rows[1]!.media).toMatchObject({ type: "ep", artist: { name: "Lead feat. Guest", musicbrainzId: "a1" }, coverArt: "https://coverartarchive.org/release-group/ep/front-250" });
        expect(rows[1]!.media!.releaseDate?.getUTCFullYear()).toBe(2020);
        expect(rows[2]!.media).toMatchObject({ type: null, releaseDate: null, artist: { name: "Unknown Artist" } });
    });

    test("a track carries its length and the album its page shows; one on no release has neither album nor cover", async () => {
        const mb = repo({ recordings: [
            { id: "t1", title: "One", length: 200_400, "artist-credit": credit, releases: [
                { id: "boot", title: "Tape", status: "Bootleg", "release-group": { id: "g0", "primary-type": "Album" } },
                { id: "r1", title: "The Album", status: "Official", "release-group": { id: "g1", "primary-type": "Album" } }
            ] },
            { id: "t2", title: "Two" }
        ] });
        const [one, two] = await searchMusicBrainz(mb, "track", "one", 20, 0);
        expect(one!.media).toMatchObject({ type: "track", duration: 200, album: { id: "g1", title: "The Album", type: "album" }, coverArt: "https://coverartarchive.org/release/r1/front-250" });
        expect(two!.media).toMatchObject({ duration: 0, album: { id: null, title: null }, coverArt: null });
    });

    test.each(["album", "artist", "track"] as const)("an ISRC gets the tracks carrying it, asked from the %s search", async (kind) => {
        const mb = repo({ recordings: [{ id: "t1", title: "One" }] });
        const rows = await searchMusicBrainz(mb, kind, "gb-arl-87-00052", 20, 0);
        expect(mb.calls).toEqual([{ path: "/recording", params: { query: "isrc:GBARL8700052", limit: 20, offset: 0 } }]);
        expect(rows.map((row) => row.kind)).toEqual(["track"]);
    });

    test("artists", async () => {
        const [row] = await searchMusicBrainz(repo({ artists: [{ id: "a", name: "Nirvana", disambiguation: "1980s-1990s US grunge band", score: 100 }] }), "artist", "nirvana", 20, 0);
        expect(row).toEqual({ kind: "artist", relevance: 1, media: null, artist: { name: "Nirvana", musicbrainzId: "a", description: "1980s-1990s US grunge band", image: null } });
    });

    test("a missing or unknown kind, `all` of older apps included, is albums", () => {
        expect(["artist", "track", "album", "all", undefined, 3].map(parseSearchKind)).toEqual(["artist", "track", "album", "album", "album", "album"]);
    });
});
