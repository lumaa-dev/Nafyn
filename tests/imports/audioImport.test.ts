import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ffmpegPath from "ffmpeg-static";
import { parseFile } from "music-metadata";
import { tagAudioFile } from "../../server/utils/audioTag";

// auto-imported by Nitro in the server
(globalThis as Record<string, unknown>).createError = (input: { statusMessage: string }) => Object.assign(new Error(input.statusMessage), input);
const { importExtension, probeAudioBuffer } = await import("../../server/utils/audioImport");

let dir: string;

function make(name: string, ...args: string[]): string {
    const path = join(dir, name);
    execFileSync(ffmpegPath!, ["-v", "error", "-f", "lavfi", "-i", "sine=duration=2", ...args, path]);
    return path;
}

beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "nafyn-import-")); });
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("manual import of .m4a files", () => {
    test("the format comes from the file name, else from any of the names browsers give it", () => {
        expect(importExtension("Song.M4A", "")).toBe(".m4a");
        for (const mime of ["audio/mp4", "audio/x-m4a", "audio/m4a"]) expect(importExtension("blob", mime)).toBe(".m4a");
        expect(() => importExtension("song.exe", "application/octet-stream")).toThrow("Unsupported audio format");
    });

    test.each([
        ["aac", ".m4a", "MPEG-4/AAC"],
        ["alac", ".flac", "FLAC"]
    ])("%s is stored as %s, tagged", async (codec, stored, storedCodec) => {
        const source = make(`${codec}.m4a`, "-c:a", codec, "-metadata", "title=Old");
        const probed = await probeAudioBuffer(await readFile(source), ".m4a");
        expect(probed).toMatchObject({ duration: 2, title: "Old", storedExtension: stored });

        const output = join(dir, `${codec}-tagged${stored}`);
        await tagAudioFile(source, output, { title: "New Song", artist: "Someone", trackNumber: 3 });
        const { common, format } = await parseFile(output);
        expect(common).toMatchObject({ title: "New Song", artist: "Someone", track: { no: 3 } });
        expect(format.codec).toBe(storedCodec);
        expect(Math.round(format.duration!)).toBe(2);
    });

    test("an .m4a holding anything else is refused", async () => {
        const source = make("dolby.m4a", "-c:a", "ac3");
        await expect(probeAudioBuffer(await readFile(source), ".m4a")).rejects.toThrow("AAC or ALAC");
    });
});
