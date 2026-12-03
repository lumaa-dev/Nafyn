// motion blur by temporal supersampling: a frame is the average of several instants inside the camera's open
// shutter, exactly how a film camera blurs a moving subject - so ANY motion blurs correctly (translation, rotation,
// scale, fades), with no per-element tricks. The average is made by the canvas itself (each sample drawn over the
// accumulator at 1/(n+1) opacity is a running mean), which keeps it in native code instead of a JS pixel loop.
import { type Canvas, createCanvas } from "@napi-rs/canvas";
import type { Ctx } from "./draw";

export interface MotionBlurOptions {
    /** the most samples per frame (default 8); calm frames use fewer, see `samplesFor` */
    maxSamples?: number,
    /** how much of the frame interval the shutter stays open, 0..1 (default 0.5 = a 180 degree shutter) */
    shutter?: number
}

/** how many samples a frame needs for a motion of `intensity` (0 = still .. 1 = the fastest moves): 1 when still */
export function samplesFor(intensity: number, maxSamples = 12): number {
    if (!(intensity > 0.02)) return 1;
    return Math.max(2, Math.min(maxSamples, Math.ceil(intensity * maxSamples)));
}

/** the instants (seconds) a blurred frame at `t` samples: evenly spread over the open shutter, centred on `t` */
export function sampleTimes(t: number, fps: number, samples: number, shutter = 0.5): number[] {
    if (samples <= 1) return [t];
    const open = (shutter / fps);
    return Array.from({ length: samples }, (_, i) => t + (((i + 0.5) / samples) - 0.5) * open);
}

/**
 * Draws one frame. `draw(ctx, t)` paints everything at time `t` on a cleared context of the frame's size; with
 * `intensity` above zero it is called at several instants and the results are averaged into `target`.
 */
export class FrameRenderer {
    readonly width: number;
    readonly height: number;
    readonly canvas: Canvas;
    readonly ctx: Ctx;
    private sample: Canvas | null = null;
    private sampleCtx: Ctx | null = null;

    constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
        this.canvas = createCanvas(width, height);
        this.ctx = this.canvas.getContext("2d");
    }

    private ensureSample(): { canvas: Canvas, ctx: Ctx } {
        if (!this.sample || !this.sampleCtx) {
            this.sample = createCanvas(this.width, this.height);
            this.sampleCtx = this.sample.getContext("2d");
        }
        return { canvas: this.sample, ctx: this.sampleCtx };
    }

    /** renders the frame at `t` into `this.canvas`, blurred when `intensity` says it moves */
    render(draw: (ctx: Ctx, t: number) => void, t: number, fps: number, intensity = 0, options: MotionBlurOptions = {}): void {
        const samples = samplesFor(intensity, options.maxSamples ?? 12);

        if (samples === 1) {
            this.ctx.clearRect(0, 0, this.width, this.height);
            draw(this.ctx, t);
            return;
        }

        const { canvas, ctx } = this.ensureSample();
        const times = sampleTimes(t, fps, samples, options.shutter ?? 0.5);
        this.ctx.clearRect(0, 0, this.width, this.height);

        times.forEach((time, i) => {
            ctx.clearRect(0, 0, this.width, this.height);
            draw(ctx, time);
            // running mean: sample i joins the average of the i before it with weight 1/(i+1)
            this.ctx.globalAlpha = 1 / (i + 1);
            this.ctx.drawImage(canvas, 0, 0);
        });
        this.ctx.globalAlpha = 1;
    }

    /** the frame as raw RGBA bytes, `width * height * 4` long */
    pixels(): Buffer {
        return this.canvas.data();
    }
}
