import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpegPath from "ffmpeg-static";
import { getSeekableCopy, seekableFormat, sweepSeekableCache } from "../../server/utils/seekableAudio";

let dir: string;
let cache: string;

beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "nafyn-seekable-"));
    cache = join(dir, "cache");
    for (const name of ["tone.mp3", "tone.flac", "tone.aac"]) {
        execFileSync(ffmpegPath!, ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", join(dir, name)]);
    }
});

afterAll(() => rm(dir, { recursive: true, force: true }));

describe("seekable copies", () => {
    test("only formats without a seek table get one", () => {
        expect(seekableFormat("a/Song.MP3")?.muxer).toBe("mov");
        expect(seekableFormat("song.flac")?.muxer).toBe("mp4");
        expect(seekableFormat("song.m4a")).toBeNull();
        expect(seekableFormat("song.wav")).toBeNull();
    });

    test.each(["tone.mp3", "tone.flac", "tone.aac"])("repackages %s", async (name) => {
        const copy = (await getSeekableCopy(join(dir, name), cache))!;
        const bytes = await readFile(copy.path);
        expect(bytes.length).toBe(copy.size);
        // the seek table comes before the audio
        expect(bytes.indexOf("moov")).toBeGreaterThan(0);
        expect(bytes.indexOf("moov")).toBeLessThan(bytes.indexOf("mdat"));
    });

    test("rebuilding an evicted copy gives the same bytes", async () => {
        const first = (await getSeekableCopy(join(dir, "tone.mp3"), cache))!;
        const bytes = await readFile(first.path);
        await rm(first.path);
        const second = (await getSeekableCopy(join(dir, "tone.mp3"), cache))!;
        expect(await readFile(second.path)).toEqual(bytes);
    });

    test("a file ffmpeg cannot read is served as it is", async () => {
        const broken = join(dir, "broken.flac");
        await writeFile(broken, "#EXTM3U\nnot audio");
        expect(await getSeekableCopy(broken, cache)).toBeNull();
        expect((await readdir(cache)).filter((name) => name.endsWith(".part"))).toEqual([]);
    });

    test("the sweep drops what has not been played", async () => {
        const copy = (await getSeekableCopy(join(dir, "tone.mp3"), cache))!;
        const old = new Date(Date.now() - 10_000);
        await utimes(copy.path, old, old);
        expect(await sweepSeekableCache(1e9, 5_000, cache)).toBe(1);
        expect(await sweepSeekableCache(0, 1e9, cache)).toBeGreaterThan(0);
        expect(await readdir(cache)).toEqual([]);
    });
});
