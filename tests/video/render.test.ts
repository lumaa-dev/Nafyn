import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { createCanvas } from "@napi-rs/canvas";
import { AUDIO_SAMPLE_RATE, buildAudioFilter, excerptStart } from "../../server/utils/video/audio";
import { compositionDuration, sceneAt, timelineAudio, type Composition } from "../../server/utils/video/composition";
import { buildFfmpegArgs } from "../../server/utils/video/encoder";
import { FrameRenderer, sampleTimes, samplesFor } from "../../server/utils/video/motion";
import { renderComposition, renderStill } from "../../server/utils/video/render";
import { isAllowedImageUrl } from "../../server/utils/video/images";

describe("audio", () => {
    test("an excerpt starts a third of the way in but never runs past the end", () => {
        expect(excerptStart(200, 6)).toBe(60);
        expect(excerptStart(7, 6)).toBe(1);
        expect(excerptStart(3, 6)).toBe(0);
        expect(excerptStart(0, 6)).toBe(0);
    });

    test("the filter delays, fades and mixes every clip, then cuts to the video's length", () => {
        const filter = buildAudioFilter([
            { path: "a.flac", start: 0, duration: 6, fadeOut: 1 },
            { path: "b.flac", start: 5.5, duration: 6, fadeIn: 0.5, volume: 0.8 }
        ], 11.5);
        expect(filter).toContain("[1:a]aresample=44100");
        expect(filter).toContain("afade=t=out:st=5:d=1");
        expect(filter).toContain("afade=t=in:st=0:d=0.5");
        expect(filter).toContain("volume=0.8");
        expect(filter).toContain("adelay=5500:all=1");
        expect(filter).toContain("amix=inputs=2:normalize=0");
        expect(filter.endsWith("atrim=0:11.5[aout]")).toBe(true);
        expect(buildAudioFilter([], 10)).toBe("");
    });

    test("ffmpeg args: frames on stdin, one input per clip, or a silent track when there is none", () => {
        const base = { width: 1080, height: 1920, fps: 30, duration: 10, output: "/tmp/out.mp4" };
        const withAudio = buildFfmpegArgs({ ...base, audio: [{ path: "/music/a.flac", start: 0, duration: 6, sourceStart: 42 }] });
        expect(withAudio.slice(withAudio.indexOf("rawvideo") - 1, withAudio.indexOf("pipe:0") + 1).join(" ")).toBe("-f rawvideo -pix_fmt rgba -s 1080x1920 -framerate 30 -i pipe:0");
        expect(withAudio).toContain("-filter_complex");
        expect(withAudio.join(" ")).toContain("-ss 42 -t 6 -i /music/a.flac");
        expect(withAudio.at(-1)).toBe("/tmp/out.mp4");

        const silent = buildFfmpegArgs(base).join(" ");
        expect(silent).toContain(`anullsrc=channel_layout=stereo:sample_rate=${AUDIO_SAMPLE_RATE}`);
        expect(silent).not.toContain("-filter_complex");
    });
});

describe("images", () => {
    test("only https on an allowed host, subdomains included", () => {
        const hosts = ["coverartarchive.org"];
        expect(isAllowedImageUrl(new URL("https://coverartarchive.org/a.jpg"), hosts)).toBe(true);
        expect(isAllowedImageUrl(new URL("https://ia800.us.coverartarchive.org/a.jpg"), hosts)).toBe(true);
        expect(isAllowedImageUrl(new URL("http://coverartarchive.org/a.jpg"), hosts)).toBe(false);
        expect(isAllowedImageUrl(new URL("https://evilcoverartarchive.org/a.jpg"), hosts)).toBe(false);
        expect(isAllowedImageUrl(new URL("https://169.254.169.254/"), hosts)).toBe(false);
    });
});

describe("motion blur", () => {
    test("still frames use one sample, fast ones more, and the samples straddle the frame", () => {
        expect(samplesFor(0)).toBe(1);
        expect(samplesFor(1)).toBe(12);
        expect(samplesFor(0.3)).toBeGreaterThanOrEqual(2);
        const times = sampleTimes(1, 30, 4, 0.5);
        expect(times).toHaveLength(4);
        expect(times[0]!).toBeLessThan(1);
        expect(times[3]!).toBeGreaterThan(1);
    });

    test("a moving square leaves a trail: its edge is a gradient, not a step", () => {
        const renderer = new FrameRenderer(200, 20);
        const draw = (ctx: ReturnType<typeof createCanvas>["getContext"] extends (...a: never[]) => infer C ? C : never, t: number) => {
            (ctx as unknown as CanvasRenderingContext2D).fillStyle = "#000";
            (ctx as unknown as CanvasRenderingContext2D).fillRect(0, 0, 200, 20);
            (ctx as unknown as CanvasRenderingContext2D).fillStyle = "#fff";
            (ctx as unknown as CanvasRenderingContext2D).fillRect(t * 1200, 0, 20, 20);
        };
        // 1200 px per second, a frame is 1/30 s: 40 px per frame, half of it inside the shutter
        renderer.render(draw as never, 0.05, 30, 1);
        const row = renderer.pixels();
        const values = Array.from({ length: 200 }, (_, x) => row[(5 * 200 + x) * 4]!);
        const partial = values.filter((v) => v > 10 && v < 245).length;
        expect(partial).toBeGreaterThan(5);

        renderer.render(draw as never, 0.05, 30, 0);
        const sharp = renderer.pixels();
        const sharpPartial = Array.from({ length: 200 }, (_, x) => sharp[(5 * 200 + x) * 4]!).filter((v) => v > 10 && v < 245).length;
        expect(sharpPartial).toBe(0);
    });
});

describe("composition", () => {
    // a half-second 440 Hz mono WAV, so the render has real audio to mix
    const wav = (() => {
        const rate = 8000, n = rate / 2;
        const buffer = Buffer.alloc(44 + n * 2);
        buffer.write("RIFF", 0); buffer.writeUInt32LE(36 + n * 2, 4); buffer.write("WAVEfmt ", 8);
        buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
        buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
        buffer.write("data", 36); buffer.writeUInt32LE(n * 2, 40);
        for (let i = 0; i < n; i++) buffer.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 440 / rate) * 8000), 44 + i * 2);
        return buffer;
    })();

    const scene = (name: string, duration: number) => ({ name, duration, draw: (ctx: never) => { (ctx as CanvasRenderingContext2D).fillStyle = "#c00"; (ctx as CanvasRenderingContext2D).fillRect(0, 0, 64, 64); } });
    const composition: Composition = {
        width: 64, height: 64, fps: 10,
        scenes: [
            { ...scene("a", 1), audio: [{ path: "x.wav", start: 0, duration: 1 }] },
            { ...scene("b", 2), audio: [{ path: "y.wav", start: 0.5, duration: 1 }] }
        ]
    };

    test("scenes are found by time and their audio lands on the timeline", () => {
        expect(compositionDuration(composition)).toBe(3);
        expect(sceneAt(composition, 0.5).scene.name).toBe("a");
        expect(sceneAt(composition, 1.5)).toMatchObject({ index: 1, start: 1, local: 0.5 });
        expect(sceneAt(composition, 99).scene.name).toBe("b");
        expect(timelineAudio(composition).map((c) => c.start)).toEqual([0, 1.5]);
    });

    test("a real render produces an MP4 with video and audio streams", async () => {
        const dir = await mkdtemp(join(tmpdir(), "nafyn-video-"));
        try {
            const output = join(dir, "out.mp4");
            const tone = join(dir, "tone.wav");
            await writeFile(tone, wav);
            const withTone: Composition = { ...composition, scenes: composition.scenes.map((s) => ({ ...s, audio: [{ path: tone, start: 0, duration: 0.5, fadeOut: 0.2 }] })) };
            let last = 0;
            await renderComposition(withTone, { output, onProgress: (frame) => { last = frame; }, threads: 1 });
            expect(last).toBe(30);
            expect((await stat(output)).size).toBeGreaterThan(500);
            expect(renderStill(composition, 0.2).subarray(0, 4).toString("hex")).toBe("89504e47");
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    }, 30_000);
});
