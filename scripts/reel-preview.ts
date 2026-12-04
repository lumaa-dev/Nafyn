// Renders the year-end highlight reel from made-up data, with no database and no library: to look at the design,
// to check it against the safe area, or to try the video toolkit (server/utils/video) end to end.
//
//   bun scripts/reel-preview.ts                       # stills of every scene into .data/tmp/reel-preview
//   bun scripts/reel-preview.ts --video               # + the MP4 (with a generated tone as the audio)
//   bun scripts/reel-preview.ts --locale fr --cjk     # French copy, Japanese names
//   bun scripts/reel-preview.ts --minimal             # a year with almost nothing in it
//   bun scripts/reel-preview.ts --long                # very long names, to see the text shrink and cut
//
// Prints every element that leaves the safe area, and exits 1 when there is one.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createCanvas, type Image } from "@napi-rs/canvas";
import {
    BoundsGuard, compositionDuration, renderComposition, renderStill, sceneAt, registerFonts
} from "../server/utils/video";
import { REEL_SAFE_AREA, buildReelComposition, pickReelLocale, type ReelInput } from "../server/utils/reel";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };

const locale = pickReelLocale(value("locale") ?? "en");
const outDir = value("out") ?? join(process.cwd(), ".data", "tmp", "reel-preview");

// pictures made of gradients and shapes, so the preview needs no network
function cover(hue: number, label: string): Image {
    const size = 800;
    const canvas = createCanvas(size, size);
    const ctx = canvas.getContext("2d");
    const gradient = ctx.createLinearGradient(0, 0, size, size);
    gradient.addColorStop(0, `hsl(${hue}, 70%, 55%)`);
    gradient.addColorStop(1, `hsl(${(hue + 60) % 360}, 80%, 22%)`);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = `hsla(${(hue + 180) % 360}, 80%, 70%, 0.8)`;
    ctx.beginPath(); ctx.arc(size * 0.65, size * 0.38, size * 0.2, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(0, size * 0.62, size, size * 0.12);
    ctx.fillStyle = "#fff";
    ctx.font = "90px sans-serif";
    ctx.fillText(label, 40, size * 0.72);
    return canvas as unknown as Image;
}

const names = flag("cjk")
    ? { artist: "宇多田ヒカル", album: "初恋 (First Love)", track: "二十歳の恋 〜Hatachi no Koi〜", other: "米津玄師" }
    : flag("long")
        ? { artist: "The Extraordinarily Long Named Ensemble of Eleven Thousand Voices", album: "A Season in the Dark, a Bottomless Trench (Deluxe Anniversary Edition)", track: "I Would Walk Five Hundred Miles and I Would Walk Five Hundred More (Remastered 2026)", other: "Someone Else" }
        : { artist: "Lovejoy", album: "Second to One - EP", track: "The Vows", other: "The Strokes" };

const covers = [cover(350, "A"), cover(200, "B"), cover(30, "C"), cover(120, "D"), cover(280, "E")];

const input: ReelInput = flag("minimal")
    ? { year: 2026, locale, totalMinutes: 41, perDayMinutes: 0, uniqueTracks: 3, uniqueArtists: 1, uniqueAlbums: 1, streakDays: 1, pool: [covers[0]!] }
    : {
        year: 2026,
        locale,
        totalMinutes: 37_451,
        perDayMinutes: 103,
        uniqueTracks: 1480,
        uniqueArtists: 552,
        uniqueAlbums: 391,
        streakDays: 24,
        artist: { name: names.artist, minutes: 6_403, image: covers[0]! },
        album: { title: names.album, artist: names.artist, minutes: 2_398, cover: covers[1]!, topTrack: names.track },
        track: { title: names.track, artist: names.artist, plays: 229, cover: covers[1]! },
        months: Array.from({ length: 10 }, (_, i) => ({ month: i + 1, artist: i % 3 === 1 ? names.other : names.artist })),
        pool: covers.slice(2)
    };

const guard = new BoundsGuard(REEL_SAFE_AREA);
const composition = await buildReelComposition(input, { guard });
const duration = compositionDuration(composition);

await mkdir(outDir, { recursive: true });
registerFonts();

// a still in the middle of every card's hold, one in each transition, and the very first frame
let start = 0;
for (const scene of composition.scenes) {
    const marks: [string, number][] = [["enter", start + 0.45], ["hold", start + scene.duration * 0.62], ["exit", start + scene.duration - 0.4]];
    for (const [label, at] of marks) {
        if (label === "exit" && scene === composition.scenes.at(-1)) continue;
        const { local } = sceneAt(composition, at);
        // the guard watches the same frame the still draws
        await writeFile(join(outDir, `${scene.name}-${label}.png`), renderStill(composition, at, guard));
        void local;
    }
    start += scene.duration;
}
console.log(`stills in ${outDir} (${composition.scenes.length} scenes, ${duration.toFixed(1)} s)`);

if (guard.violations.length > 0) {
    console.error(`\n${guard.violations.length} violation(s):\n${guard.describe()}`);
    process.exitCode = 1;
}

if (flag("video")) {
    const output = join(outDir, `reel-${locale}.mp4`);
    const started = Date.now();
    let lastPercent = -1;
    await renderComposition(composition, {
        output,
        guard,
        onProgress: (frame, total) => {
            const percent = Math.floor((frame / total) * 10) * 10;
            if (percent !== lastPercent) { lastPercent = percent; process.stdout.write(`\r${percent}%`); }
        }
    });
    console.log(`\n${output} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    if (guard.violations.length > 0) {
        console.error(`\n${guard.violations.length} violation(s) while rendering:\n${guard.describe()}`);
        process.exitCode = 1;
    }
}
