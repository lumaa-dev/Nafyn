// A copy of a library file that a player can seek in exactly, for `GET /api/v1/library/{id}/stream?seekable=1`.
//
// MP3, raw AAC and FLAC carry no table saying which byte holds which moment, so a player asked to jump to 2:00
// guesses the byte from the bitrate (or from the 100-point table of a VBR header). With a variable bitrate the guess
// is seconds off, and the player's clock still says 2:00: the slider, the lyrics and the end of the song then all
// disagree with what is heard. AVFoundation does exactly that unless it first reads the whole file.
//
// The same audio frames put in a QuickTime / MP4 container come with that table, so every seek lands where it says.
// Nothing is re-encoded and the library file is not touched: the copy is a cache under `.data/stream`.
//
// No Nitro auto-imports: this runs under `bun test`.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readdir, rename, rm, stat, utimes } from "node:fs/promises";
import { extname, join } from "node:path";
import ffmpegPath from "ffmpeg-static";
import { ensureDir } from "./ensureDir";

export interface SeekableFormat {
    // pinned input demuxer, never probed from the content (see audioTag.ts)
    demuxer: string,
    muxer: "mov" | "mp4",
    extension: string,
    mime: string,
    args: string[]
}

// only the formats without a seek table of their own: m4a already has one and WAV needs none. MP3 goes in
// QuickTime because AVFoundation finds no audio track in ffmpeg's MP3-in-MP4.
const FORMATS: Record<string, SeekableFormat> = {
    ".mp3": { demuxer: "mp3", muxer: "mov", extension: ".mov", mime: "video/quicktime", args: [] },
    ".flac": { demuxer: "flac", muxer: "mp4", extension: ".m4a", mime: "audio/mp4", args: ["-strict", "experimental"] },
    ".aac": { demuxer: "aac", muxer: "mp4", extension: ".m4a", mime: "audio/mp4", args: ["-bsf:a", "aac_adtstoasc"] }
};

const CACHE_DIR = join(process.cwd(), ".data", "stream");
const REMUX_TIMEOUT_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SeekableCopy {
    path: string,
    size: number,
    mime: string
}

const inFlight = new Map<string, Promise<SeekableCopy | null>>();
// a file ffmpeg refused is served as it is from then on: a later success would change the bytes under a player
// that is part way through the original
const failed = new Set<string>();

export function seekableFormat(filePath: string): SeekableFormat | null {
    return FORMATS[extname(filePath).toLowerCase()] ?? null;
}

function remux(input: string, output: string, format: SeekableFormat): Promise<void> {
    return new Promise((resolve, reject) => {
        if (!ffmpegPath) {
            reject(new Error("ffmpeg is not available"));
            return;
        }
        execFile(ffmpegPath, [
            "-nostdin", "-v", "error", "-y",
            "-f", format.demuxer, "-i", input,
            // audio only: an embedded cover would become a video track
            "-map", "0:a:0", "-map_metadata", "-1",
            "-c", "copy", ...format.args,
            // the table goes first, so a player has it from the first chunk. bitexact: building the copy again
            // after it was evicted gives the same bytes, so a song being played carries on
            "-movflags", "+faststart", "-fflags", "+bitexact",
            "-f", format.muxer, output
        ], { timeout: REMUX_TIMEOUT_MS }, (error) => error ? reject(error) : resolve());
    });
}

// marks the copy as used, which is what the sweep goes by
async function touch(path: string, mtimeMs: number): Promise<void> {
    if (Date.now() - mtimeMs < DAY_MS) return;
    const now = new Date();
    await utimes(path, now, now).catch(() => {});
}

async function build(input: string, target: string, format: SeekableFormat, directory: string): Promise<SeekableCopy | null> {
    try {
        const info = await stat(target);
        await touch(target, info.mtimeMs);
        return { path: target, size: info.size, mime: format.mime };
    } catch {
        // not built yet
    }

    const partial = `${target}.${randomUUID()}.part`;
    try {
        await ensureDir(directory);
        await remux(input, partial, format);
        await rename(partial, target);
        return { path: target, size: (await stat(target)).size, mime: format.mime };
    } catch (error) {
        await rm(partial, { force: true });
        console.warn("[stream] no seekable copy, serving the original file:", error instanceof Error ? error.message : error);
        failed.add(target);
        return null;
    }
}

// the seekable copy of `filePath`, built on first use. null when the format needs none or it could not be made:
// serve the file itself then.
export async function getSeekableCopy(filePath: string, directory: string = CACHE_DIR): Promise<SeekableCopy | null> {
    const format = seekableFormat(filePath);
    if (!format) return null;

    // a retagged or replaced file gets a new copy
    const source = await stat(filePath);
    const key = createHash("sha1").update(`${filePath}\0${source.size}\0${source.mtimeMs}`).digest("hex");
    const target = join(directory, `${key}${format.extension}`);
    if (failed.has(target)) return null;

    let running = inFlight.get(target);
    if (!running) {
        running = build(filePath, target, format, directory).finally(() => inFlight.delete(target));
        inFlight.set(target, running);
    }
    return running;
}

// drops copies nobody played for `maxAgeMs` (a deleted track's among them), then the least recently used ones until
// the rest fit in `maxBytes`. Called from the hourly retention tick.
export async function sweepSeekableCache(maxBytes: number, maxAgeMs: number, directory: string = CACHE_DIR): Promise<number> {
    let names: string[];
    try {
        names = await readdir(directory);
    } catch {
        return 0;
    }

    const files: { path: string, size: number, mtimeMs: number }[] = [];
    for (const name of names) {
        const path = join(directory, name);
        try {
            const info = await stat(path);
            if (info.isFile()) files.push({ path, size: info.size, mtimeMs: info.mtimeMs });
        } catch {
            // gone already
        }
    }

    let kept = 0;
    let removed = 0;
    for (const file of files.sort((a, b) => b.mtimeMs - a.mtimeMs)) {
        if (Date.now() - file.mtimeMs <= maxAgeMs && kept + file.size <= maxBytes) {
            kept += file.size;
            continue;
        }
        await rm(file.path, { force: true });
        removed++;
    }
    return removed;
}
