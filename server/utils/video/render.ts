// plays a composition frame by frame into ffmpeg.
import { rm } from "node:fs/promises";
import type { BoundsGuard } from "./bounds";
import { type Composition, compositionDuration, sceneAt, timelineAudio } from "./composition";
import { FfmpegEncoder } from "./encoder";
import { FrameRenderer, type MotionBlurOptions } from "./motion";
import { registerFonts } from "./fonts";

export interface RenderOptions {
    output: string,
    signal?: AbortSignal,
    /** called after each frame: how many are written out of how many in all */
    onProgress?: (frame: number, total: number) => void,
    motionBlur?: MotionBlurOptions | false,
    /** a guard that each scene tracks its elements in (see bounds.ts); the render does not read it itself */
    guard?: BoundsGuard,
    crf?: number,
    preset?: string,
    threads?: number
}

/**
 * Every frame is drawn, blurred where its scene says it moves, and piped to ffmpeg. The event loop gets a turn
 * after each frame, so a long render does not freeze the server it runs in (a frame is tens of milliseconds of work).
 */
export async function renderComposition(composition: Composition, options: RenderOptions): Promise<void> {
    registerFonts();
    const duration = compositionDuration(composition);
    const frames = Math.max(1, Math.round(duration * composition.fps));
    const renderer = new FrameRenderer(composition.width, composition.height);

    const encoder = new FfmpegEncoder({
        width: composition.width,
        height: composition.height,
        fps: composition.fps,
        duration,
        output: options.output,
        audio: timelineAudio(composition),
        crf: options.crf,
        preset: options.preset,
        threads: options.threads
    });

    const onAbort = () => encoder.kill();
    options.signal?.addEventListener("abort", onAbort, { once: true });

    try {
        for (let i = 0; i < frames; i++) {
            if (options.signal?.aborted) throw new Error("render cancelled");

            const t = i / composition.fps;
            const { scene, start, local } = sceneAt(composition, t);
            const frameInfo = { width: composition.width, height: composition.height, fps: composition.fps, duration: scene.duration };
            const intensity = options.motionBlur === false ? 0 : scene.motion?.(local) ?? 0;

            renderer.render((ctx, time) => {
                options.guard?.beginFrame();
                scene.draw(ctx, Math.min(Math.max(time - start, 0), scene.duration), frameInfo);
                options.guard?.endFrame(time);
            }, t, composition.fps, intensity, options.motionBlur || undefined);

            await encoder.write(renderer.pixels());
            options.onProgress?.(i + 1, frames);
            await new Promise<void>((resolve) => setImmediate(resolve));
        }
        await encoder.finish();
    } catch (error) {
        encoder.kill();
        await rm(options.output, { force: true }).catch(() => {});
        throw error;
    } finally {
        options.signal?.removeEventListener("abort", onAbort);
    }
}

/** One frame of a composition as a PNG, for looking at a design without encoding anything. */
export function renderStill(composition: Composition, t: number, guard?: BoundsGuard): Buffer {
    registerFonts();
    const renderer = new FrameRenderer(composition.width, composition.height);
    const { scene, local } = sceneAt(composition, t);
    renderer.render((ctx, time) => {
        guard?.beginFrame();
        scene.draw(ctx, Math.min(Math.max(time, 0), scene.duration), { width: composition.width, height: composition.height, fps: composition.fps, duration: scene.duration });
        guard?.endFrame(t);
    }, local, composition.fps, 0);
    return renderer.canvas.toBuffer("image/png");
}
