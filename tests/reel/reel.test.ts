import { describe, expect, test } from "bun:test";
import { createCanvas, type Image } from "@napi-rs/canvas";
import { BoundsGuard, compositionDuration, renderStill, sceneAt } from "../../server/utils/video";
import { REEL_HEIGHT, REEL_SAFE_AREA, REEL_WIDTH, accentContrast, buildReelComposition, formatMinutes, monthName, pickReelLocale, planCards, richText, type ReelInput } from "../../server/utils/reel";

function picture(color: string): Image {
    const canvas = createCanvas(400, 400);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 400, 400);
    return canvas as unknown as Image;
}

function input(over: Partial<ReelInput> = {}): ReelInput {
    return {
        year: 2026, locale: "en", totalMinutes: 37_451, perDayMinutes: 103, uniqueTracks: 1480, uniqueArtists: 552, uniqueAlbums: 391, streakDays: 24,
        artist: { name: "Lovejoy", minutes: 6403, image: picture("#c05060") },
        album: { title: "Second to One - EP", artist: "Lovejoy", minutes: 2398, cover: picture("#2060a0"), topTrack: "The Vows" },
        track: { title: "The Vows", artist: "Lovejoy", plays: 229, cover: picture("#a0a0a0") },
        months: Array.from({ length: 6 }, (_, i) => ({ month: i + 1, artist: "Lovejoy" })),
        pool: [picture("#40a060")],
        ...over
    };
}

describe("copy", () => {
    test("the locale is read from a language tag or an Accept-Language header", () => {
        expect(pickReelLocale("fr-FR,fr;q=0.9,en;q=0.8")).toBe("fr");
        expect(pickReelLocale("en-GB")).toBe("en");
        expect(pickReelLocale("de-DE")).toBe("en");
        expect(pickReelLocale(null)).toBe("en");
    });

    test("numbers, plurals and months follow the language", () => {
        expect(formatMinutes(1, "en")).toBe("1 minute");
        expect(formatMinutes(1234, "en")).toBe("1,234 minutes");
        expect(formatMinutes(1234, "fr").replace(/\s/g, " ")).toBe("1 234 minutes");
        expect(monthName(2, "fr")).toBe("février");
    });

    test("emphasis is read before values are filled in, so a name with asterisks cannot break the sentence", () => {
        const runs = richText("Top: *{a}* and {b}", { a: "*Wild*", b: "x" });
        expect(runs.map((r) => [r.text, !!r.italic])).toEqual([["Top: ", false], ["*Wild*", true], [" and x", false]]);
    });
});

describe("the reel", () => {
    test("a full year has a card each for the year, artist, album, song, months and the summary", async () => {
        expect((await planCards(input())).map((c) => c.spec.name)).toEqual(["year", "artist", "album", "track", "months", "summary"]);
    });

    test("what the year lacks is left out, and a year with nothing still has two cards", async () => {
        expect((await planCards(input({ months: [{ month: 1, artist: "A" }] }))).map((c) => c.spec.name)).not.toContain("months");
        const bare = await planCards(input({ artist: undefined, album: undefined, track: undefined, months: undefined }));
        expect(bare.map((c) => c.spec.name)).toEqual(["year", "summary"]);
    });

    test("every card's colour keeps white text at AAA (7:1), whatever its picture", async () => {
        for (const color of ["#ffffff", "#000000", "#ffee88", "#222222", "#88ccff", "#ff0000"]) {
            const cards = await planCards(input({ artist: { name: "A", minutes: 1, image: picture(color) } }));
            for (const card of cards) expect(accentContrast(card.spec.accent)).toBeGreaterThanOrEqual(7);
        }
    });

    test("the text is in the reel's language", async () => {
        const fr = await planCards(input({ locale: "fr" }));
        expect(fr[0]!.spec.label).toBe("Votre année 2026");
        expect(fr[1]!.spec.label).toBe("Artiste préféré");
        expect((await planCards(input()))[1]!.spec.label).toBe("Top artist");
    });

    test("scenes follow each other, are 9:16 and the last one holds", async () => {
        const composition = await buildReelComposition(input());
        expect(composition.width / composition.height).toBeCloseTo(9 / 16, 4);
        expect([composition.width, composition.height, composition.fps]).toEqual([REEL_WIDTH, REEL_HEIGHT, 30]);
        expect(compositionDuration(composition)).toBeGreaterThan(30);
        expect(sceneAt(composition, 0).scene.name).toBe("year");
        expect(composition.scenes.at(-1)!.motion!(composition.scenes.at(-1)!.duration - 0.1)).toBe(0);
    });

    test("audio is placed on each card and overlaps the next one for a crossfade", async () => {
        const audio = { path: "/music/a.flac", durationSeconds: 200 };
        const composition = await buildReelComposition(input({ randomAudio: async () => audio, artist: { name: "A", minutes: 1, image: null, audio } }));
        const first = composition.scenes[0]!.audio![0]!;
        expect(first.start).toBe(0);
        expect(first.duration).toBeGreaterThan(composition.scenes[0]!.duration);
        expect(first.sourceStart).toBe(60);
    });

    // the guard watches the cards at rest and mid-transition, for the awkward inputs: very long names, Japanese, nothing at all
    for (const [label, over] of [
        ["ordinary", {}],
        ["very long names", { artist: { name: "The Extraordinarily Long Named Ensemble of Eleven Thousand Voices", minutes: 5, image: null }, album: { title: "A Season in the Dark, a Bottomless Trench (Deluxe Anniversary Edition)", artist: "X".repeat(90), minutes: 5, cover: null, topTrack: "T ".repeat(60) }, track: { title: "Word".repeat(60), artist: "A", plays: 2, cover: null } }],
        ["japanese", { locale: "fr" as const, artist: { name: "宇多田ヒカル", minutes: 5, image: null }, album: { title: "初恋", artist: "宇多田ヒカル", minutes: 5, cover: null }, track: { title: "二十歳の恋〜Hatachi no Koi〜", artist: "宇多田ヒカル", plays: 2, cover: null } }],
        ["nothing", { artist: undefined, album: undefined, track: undefined, months: undefined, pool: [], streakDays: 0, perDayMinutes: 0 }]
    ] as const) {
        test(`nothing leaves the safe area: ${label}`, async () => {
            const guard = new BoundsGuard(REEL_SAFE_AREA);
            const composition = await buildReelComposition(input(over as Partial<ReelInput>), { guard });
            let start = 0;
            for (const scene of composition.scenes) {
                for (const at of [0.3, 1.2, scene.duration * 0.6, scene.duration - 0.5]) {
                    if (at > scene.duration) continue;
                    renderStill(composition, start + at, guard);
                }
                start += scene.duration;
            }
            expect(guard.describe()).toBe("");
        });
    }
});
