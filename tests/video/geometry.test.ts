import { describe, expect, test } from "bun:test";
import { animate, ease, inverseLerp, lerp, remap, windowProgress } from "../../server/utils/video/easing";
import { fitRect, insetRect, keepInside, overflowOf, rectContains, rectIntersection, unionRects } from "../../server/utils/video/geometry";
import { stagger, track } from "../../server/utils/video/timeline";

describe("fitRect", () => {
    const box = { x: 0, y: 0, width: 100, height: 100 };

    test("cover crops the long side around the focus", () => {
        const wide = fitRect({ width: 400, height: 200 }, box, "cover");
        expect(wide.source).toEqual({ x: 100, y: 0, width: 200, height: 200 });
        expect(wide.dest).toEqual(box);

        const tall = fitRect({ width: 200, height: 400 }, box, "cover", { x: 0.5, y: 0 });
        expect(tall.source).toEqual({ x: 0, y: 0, width: 200, height: 200 });
    });

    test("contain letterboxes inside the box", () => {
        const { dest } = fitRect({ width: 400, height: 200 }, box, "contain");
        expect(dest).toEqual({ x: 0, y: 25, width: 100, height: 50 });
    });

    test("an empty source or box does not divide by zero", () => {
        const { source, dest } = fitRect({ width: 0, height: 0 }, box, "cover");
        expect(source.width).toBe(0);
        expect(dest).toEqual(box);
    });
});

describe("bounds arithmetic", () => {
    const frame = { x: 0, y: 0, width: 1080, height: 1920 };

    test("overflow says which side sticks out", () => {
        expect(overflowOf({ x: -10, y: 100, width: 200, height: 50 }, frame)).toEqual({ top: 0, left: 10, right: 0, bottom: 0 });
        expect(overflowOf({ x: 1000, y: 1900, width: 100, height: 50 }, frame)).toEqual({ top: 0, left: 0, right: 20, bottom: 30 });
    });

    test("keepInside moves, and shrinks only what is bigger than the bounds", () => {
        expect(keepInside({ x: 1000, y: 10, width: 200, height: 50 }, frame)).toEqual({ x: 880, y: 10, width: 200, height: 50 });
        const big = keepInside({ x: -100, y: 0, width: 2000, height: 100 }, frame);
        expect(rectContains(frame, big)).toBe(true);
        expect(big.width).toBe(1080);
    });

    test("insets, union and intersection", () => {
        expect(insetRect(frame, { left: 60, right: 60 })).toEqual({ x: 60, y: 0, width: 960, height: 1920 });
        expect(unionRects([{ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 20, width: 10, height: 10 }])).toEqual({ x: 0, y: 0, width: 30, height: 30 });
        expect(rectIntersection({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 })).toBeNull();
    });
});

describe("easing and tracks", () => {
    test("curves start at 0 and end at 1", () => {
        for (const name of ["linear", "easeOutCubic", "easeInOutQuart", "easeOutExpo", "easeOutBack"] as const) {
            expect(ease(name, 0)).toBeCloseTo(0, 6);
            expect(ease(name, 1)).toBeCloseTo(1, 6);
        }
    });

    test("helpers", () => {
        expect(lerp(10, 20, 0.5)).toBe(15);
        expect(inverseLerp(10, 20, 15)).toBe(0.5);
        expect(remap(5, 0, 10, 100, 200)).toBe(150);
        expect(windowProgress(2, 1, 2)).toBe(0.5);
        expect(animate(0.5, 1, 1)).toBe(0);
        expect(animate(5, 1, 1)).toBe(1);
    });

    test("a track holds its ends and moves in between", () => {
        const t = track([{ t: 1, value: 0 }, { t: 2, value: 100, easing: "linear" }]);
        expect(t.at(0)).toBe(0);
        expect(t.at(1.5)).toBe(50);
        expect(t.at(9)).toBe(100);
        expect(t.speedAt(1.5)).toBeCloseTo(100, 3);
        expect(t.speedAt(5)).toBe(0);
        expect(stagger(3, 0.2, 1)).toEqual([1, 1.2, 1.4]);
    });
});
