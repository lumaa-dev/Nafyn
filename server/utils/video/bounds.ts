// bound detection: knowing where every element really is, and refusing out-of-frame ones.
//
// - `BoundsGuard` is told the rectangle of each element a frame draws (`track`) and reports what sticks out of the
//   safe area or lies over another element it must not touch. A scene runs it in tests and in the preview script;
//   a render can run it on every frame and fail loudly instead of shipping a clipped caption.
// - `contentBounds` reads pixels: the box around what is actually painted in a picture (transparent margins
//   trimmed), for pictures whose own canvas is bigger than their content.
import { type Rect, type Insets, overflowOf, rectContains, rectIntersection } from "./geometry";

export interface BoundsViolation {
    kind: "outside" | "overlap",
    element: string,
    /** for `outside`: how far it sticks out per side; for `overlap`: nothing */
    overflow?: Insets,
    /** for `overlap`: the other element */
    other?: string,
    /** the time of the frame, when the guard was given one */
    t?: number
}

export interface TrackedOptions {
    /** may lie outside the safe area on purpose (a full-bleed background, an element sliding in) */
    allowOutside?: boolean,
    /** elements of the same group never count as overlapping each other */
    group?: string,
    /** a name another element may not overlap; only checked between elements that both opted in */
    exclusive?: boolean
}

interface Tracked { name: string, rect: Rect, options: TrackedOptions }

export class BoundsGuard {
    readonly safeArea: Rect;
    private items: Tracked[] = [];
    readonly violations: BoundsViolation[] = [];

    constructor(safeArea: Rect) {
        this.safeArea = safeArea;
    }

    /** starts a frame: forgets the elements of the previous one (violations are kept) */
    beginFrame(): void {
        this.items = [];
    }

    /** records that `name` is drawn in `rect` this frame; returns `rect` so it can wrap the draw call's own rect */
    track(name: string, rect: Rect, options: TrackedOptions = {}): Rect {
        this.items.push({ name, rect, options });
        return rect;
    }

    /** checks the frame; returns the violations it found (also appended to `violations`) */
    endFrame(t?: number): BoundsViolation[] {
        const found: BoundsViolation[] = [];

        for (const item of this.items) {
            if (item.options.allowOutside) continue;
            if (!rectContains(this.safeArea, item.rect)) {
                found.push({ kind: "outside", element: item.name, overflow: overflowOf(item.rect, this.safeArea), t });
            }
        }

        const exclusive = this.items.filter((item) => item.options.exclusive);
        for (let i = 0; i < exclusive.length; i++) {
            for (let j = i + 1; j < exclusive.length; j++) {
                const a = exclusive[i]!;
                const b = exclusive[j]!;
                if (a.options.group && a.options.group === b.options.group) continue;
                const common = rectIntersection(a.rect, b.rect);
                // a 1px sliver is rounding, not an overlap
                if (common && common.width > 1 && common.height > 1) found.push({ kind: "overlap", element: a.name, other: b.name, t });
            }
        }

        this.violations.push(...found);
        return found;
    }

    describe(): string {
        return this.violations
            .map((v) => v.kind === "outside"
                ? `${v.element} leaves the safe area${v.t !== undefined ? ` at ${v.t.toFixed(2)}s` : ""} (${Object.entries(v.overflow ?? {}).filter(([, n]) => n > 0).map(([side, n]) => `${side} ${Math.round(n)}px`).join(", ")})`
                : `${v.element} overlaps ${v.other}${v.t !== undefined ? ` at ${v.t.toFixed(2)}s` : ""}`)
            .join("\n");
    }
}

/**
 * The box around the painted pixels of an RGBA picture: every pixel whose alpha is above `alphaThreshold` (0..255)
 * counts. Null when nothing is painted. Rows and columns are scanned from each edge inward, so the cost is the empty
 * margin, not the whole picture.
 */
export function contentBounds(pixels: { data: Uint8ClampedArray | Uint8Array | Buffer, width: number, height: number }, alphaThreshold = 8): Rect | null {
    const { data, width, height } = pixels;
    const rowHasContent = (y: number) => {
        for (let x = 0; x < width; x++) if ((data[(y * width + x) * 4 + 3] ?? 0) > alphaThreshold) return true;
        return false;
    };
    const columnHasContent = (x: number, top: number, bottom: number) => {
        for (let y = top; y <= bottom; y++) if ((data[(y * width + x) * 4 + 3] ?? 0) > alphaThreshold) return true;
        return false;
    };

    let top = 0;
    while (top < height && !rowHasContent(top)) top++;
    if (top === height) return null;
    let bottom = height - 1;
    while (bottom > top && !rowHasContent(bottom)) bottom--;
    let left = 0;
    while (left < width && !columnHasContent(left, top, bottom)) left++;
    let right = width - 1;
    while (right > left && !columnHasContent(right, top, bottom)) right--;

    return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}
