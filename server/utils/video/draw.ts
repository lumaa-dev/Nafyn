// drawing primitives over a 2D context: fitted/cropped images, rounded and circular clips, transforms, gradients.
import type { Image, SKRSContext2D } from "@napi-rs/canvas";
import { type FitMode, type Point, type Rect, fitRect } from "./geometry";

export type Ctx = SKRSContext2D;
export type Drawable = Image | { width: number, height: number };

export interface TransformSpec {
    x?: number,
    y?: number,
    scaleX?: number,
    scaleY?: number,
    /** radians */
    rotation?: number,
    opacity?: number,
    /** the point (in the element's own box, 0..1) it scales and rotates around; default the centre */
    anchor?: Point
}

/**
 * Runs `draw` with the context moved/scaled/rotated/faded as `spec` says, then puts the context back. `box` is the
 * element's rectangle: the anchor is read in it and `draw` paints at its own untransformed place.
 */
export function withTransform(ctx: Ctx, box: Rect, spec: TransformSpec, draw: () => void): void {
    const anchor = spec.anchor ?? { x: 0.5, y: 0.5 };
    const ax = box.x + box.width * anchor.x;
    const ay = box.y + box.height * anchor.y;

    ctx.save();
    ctx.globalAlpha *= spec.opacity ?? 1;
    ctx.translate(ax + (spec.x ?? 0), ay + (spec.y ?? 0));
    if (spec.rotation) ctx.rotate(spec.rotation);
    ctx.scale(spec.scaleX ?? 1, spec.scaleY ?? spec.scaleX ?? 1);
    ctx.translate(-ax, -ay);
    draw();
    ctx.restore();
}

export function roundedRectPath(ctx: Ctx, box: Rect, radius: number): void {
    const r = Math.max(0, Math.min(radius, box.width / 2, box.height / 2));
    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.width, box.height, r);
}

export function circlePath(ctx: Ctx, box: Rect): void {
    ctx.beginPath();
    ctx.ellipse(box.x + box.width / 2, box.y + box.height / 2, box.width / 2, box.height / 2, 0, 0, Math.PI * 2);
}

export interface ImageDrawOptions {
    mode?: FitMode,
    /** which part of the image stays when `cover` crops (0..1 each way) */
    focus?: Point,
    /** rounded corners; `"circle"` clips to an ellipse inscribed in the box */
    radius?: number | "circle",
    opacity?: number
}

/**
 * Draws `image` fitted into `box` (cropped, letterboxed or stretched, see `fitRect`), optionally with rounded
 * corners. Returns the rectangle the picture really covers, which is what the bounds checks look at.
 */
export function drawImageFitted(ctx: Ctx, image: Drawable, box: Rect, options: ImageDrawOptions = {}): Rect {
    const { source, dest } = fitRect({ width: image.width, height: image.height }, box, options.mode ?? "cover", options.focus);

    ctx.save();
    if (options.opacity !== undefined) ctx.globalAlpha *= options.opacity;
    if (options.radius === "circle") {
        circlePath(ctx, dest);
        ctx.clip();
    } else if (options.radius) {
        roundedRectPath(ctx, dest, options.radius);
        ctx.clip();
    }
    ctx.drawImage(image as Image, source.x, source.y, source.width, source.height, dest.x, dest.y, dest.width, dest.height);
    ctx.restore();
    return dest;
}

export interface GradientStop { offset: number, color: string }

/** Fills `box` with a top-to-bottom gradient. */
export function fillVerticalGradient(ctx: Ctx, box: Rect, stops: GradientStop[]): void {
    const gradient = ctx.createLinearGradient(0, box.y, 0, box.y + box.height);
    for (const stop of stops) gradient.addColorStop(Math.min(Math.max(stop.offset, 0), 1), stop.color);
    ctx.save();
    ctx.fillStyle = gradient;
    ctx.fillRect(box.x, box.y, box.width, box.height);
    ctx.restore();
}
