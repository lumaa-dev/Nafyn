// rectangles, insets and image fitting: the arithmetic every layout in a video needs, with no canvas in sight so
// it is trivially testable. Coordinates are pixels, the origin is the top left corner of the frame.

export interface Size { width: number, height: number }
export interface Rect extends Size { x: number, y: number }
export interface Point { x: number, y: number }
export interface Insets { top: number, right: number, bottom: number, left: number }

export type FitMode = "cover" | "contain" | "fill";

export function rect(x: number, y: number, width: number, height: number): Rect {
    return { x, y, width, height };
}

export function rectRight(r: Rect): number { return r.x + r.width; }
export function rectBottom(r: Rect): number { return r.y + r.height; }
export function rectCenter(r: Rect): Point { return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }

export function insetRect(r: Rect, insets: Partial<Insets> | number): Rect {
    const i = typeof insets === "number" ? { top: insets, right: insets, bottom: insets, left: insets } : { top: 0, right: 0, bottom: 0, left: 0, ...insets };
    return {
        x: r.x + i.left,
        y: r.y + i.top,
        width: Math.max(0, r.width - i.left - i.right),
        height: Math.max(0, r.height - i.top - i.bottom)
    };
}

export function offsetRect(r: Rect, dx: number, dy: number): Rect {
    return { x: r.x + dx, y: r.y + dy, width: r.width, height: r.height };
}

/** `inner` lies entirely inside `outer` (a sub-pixel tolerance absorbs rounding) */
export function rectContains(outer: Rect, inner: Rect, tolerance = 0.5): boolean {
    return inner.x >= outer.x - tolerance
        && inner.y >= outer.y - tolerance
        && rectRight(inner) <= rectRight(outer) + tolerance
        && rectBottom(inner) <= rectBottom(outer) + tolerance;
}

export function rectIntersection(a: Rect, b: Rect): Rect | null {
    const x = Math.max(a.x, b.x);
    const y = Math.max(a.y, b.y);
    const right = Math.min(rectRight(a), rectRight(b));
    const bottom = Math.min(rectBottom(a), rectBottom(b));
    return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
    return rectIntersection(a, b) !== null;
}

export function unionRects(rects: Rect[]): Rect | null {
    if (rects.length === 0) return null;
    let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
    for (const r of rects) {
        x = Math.min(x, r.x);
        y = Math.min(y, r.y);
        right = Math.max(right, rectRight(r));
        bottom = Math.max(bottom, rectBottom(r));
    }
    return { x, y, width: right - x, height: bottom - y };
}

/**
 * The part of `r` that sticks out of `bounds`, per side, in pixels (all zeros when it fits). The numbers say which
 * way an element has to move, which is what `keepInside` does with them.
 */
export function overflowOf(r: Rect, bounds: Rect): Insets {
    return {
        top: Math.max(0, bounds.y - r.y),
        left: Math.max(0, bounds.x - r.x),
        right: Math.max(0, rectRight(r) - rectRight(bounds)),
        bottom: Math.max(0, rectBottom(r) - rectBottom(bounds))
    };
}

/**
 * Moves `r` back inside `bounds` (anti-clipping), and shrinks it around its centre if it is bigger than `bounds`
 * itself. Never grows an element.
 */
export function keepInside(r: Rect, bounds: Rect): Rect {
    let { x, y, width, height } = r;
    if (width > bounds.width) {
        x += (width - bounds.width) / 2;
        width = bounds.width;
    }
    if (height > bounds.height) {
        y += (height - bounds.height) / 2;
        height = bounds.height;
    }
    x = Math.min(Math.max(x, bounds.x), rectRight(bounds) - width);
    y = Math.min(Math.max(y, bounds.y), rectBottom(bounds) - height);
    return { x, y, width, height };
}

/**
 * Where an image of `source` size goes in `box`.
 *
 * - `cover`: fills the box, cropping what does not fit; `focus` (0..1 each way, default the centre) says which part
 *   of the image stays when something has to go (a face high in the picture: `{ x: 0.5, y: 0.25 }`)
 * - `contain`: the whole image, letterboxed inside the box
 * - `fill`: stretches (rarely wanted)
 *
 * Returns the part of the source to read (`source`) and the rectangle to draw it in (`dest`), the two arguments
 * `drawImage` wants after the image.
 */
export function fitRect(source: Size, box: Rect, mode: FitMode = "cover", focus: Point = { x: 0.5, y: 0.5 }): { source: Rect, dest: Rect } {
    if (source.width <= 0 || source.height <= 0 || box.width <= 0 || box.height <= 0) {
        return { source: { x: 0, y: 0, width: Math.max(source.width, 0), height: Math.max(source.height, 0) }, dest: { ...box } };
    }
    if (mode === "fill") {
        return { source: { x: 0, y: 0, ...source }, dest: { ...box } };
    }

    const sourceRatio = source.width / source.height;
    const boxRatio = box.width / box.height;

    if (mode === "contain") {
        const width = sourceRatio > boxRatio ? box.width : box.height * sourceRatio;
        const height = sourceRatio > boxRatio ? box.width / sourceRatio : box.height;
        return {
            source: { x: 0, y: 0, ...source },
            dest: { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height }
        };
    }

    // cover: crop the source to the box's ratio, around the focus point
    let cropWidth = source.width;
    let cropHeight = source.height;
    if (sourceRatio > boxRatio) cropWidth = source.height * boxRatio;
    else cropHeight = source.width / boxRatio;

    const fx = Math.min(Math.max(focus.x, 0), 1);
    const fy = Math.min(Math.max(focus.y, 0), 1);
    return {
        source: {
            x: (source.width - cropWidth) * fx,
            y: (source.height - cropHeight) * fy,
            width: cropWidth,
            height: cropHeight
        },
        dest: { ...box }
    };
}
