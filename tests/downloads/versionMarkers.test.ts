import { describe, expect, test } from "bun:test";
import { differentVersion, languagesOf, versionMarkers } from "../../server/utils/versionMarkers";

describe("versionMarkers", () => {
    test("finds the version a text names, in several scripts", () => {
        expect([...versionMarkers("12:51 (Live at Madison Square Garden)")]).toEqual(["live"]);
        expect([...versionMarkers("Song - Acoustic Version")]).toEqual(["acoustic"]);
        expect([...versionMarkers("Song (ライブ)")]).toEqual(["live"]);
        expect([...versionMarkers("Song [Instrumental]")]).toEqual(["instrumental"]);
        expect(languagesOf(versionMarkers("Boy With Luv (Japanese ver.)"))).toEqual(["lang:japanese"]);
        expect(languagesOf(versionMarkers("봄날 (일본어)"))).toEqual(["lang:japanese"]);
        expect([...versionMarkers("Alive Again")]).toEqual([]);
        expect([...versionMarkers("Song (2011 Remaster)")]).toEqual([]);
    });
});

describe("differentVersion", () => {
    test("a marker on one side only is another version", () => {
        expect(differentVersion("12:51 (Live)", "12:51")).toBe(true);
        expect(differentVersion("12:51", "12:51 (Live)")).toBe(true);
        expect(differentVersion("12:51 (Live at the Roxy)", "12:51 (Live)")).toBe(false);
        expect(differentVersion("12:51", "12:51")).toBe(false);
        expect(differentVersion("12:51 (Remastered)", "12:51")).toBe(false);
    });

    test("languages", () => {
        expect(differentVersion("Lifetime Showtime (Japanese ver.)", "Lifetime Showtime")).toBe(true);
        expect(differentVersion("Lifetime Showtime (English ver.)", "Lifetime Showtime")).toBe(false);
        expect(differentVersion("Lifetime Showtime", "Lifetime Showtime (Japanese ver.)")).toBe(false);
        expect(differentVersion("Lifetime Showtime (English ver.)", "Lifetime Showtime (Japanese ver.)")).toBe(true);
    });
});
