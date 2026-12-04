import { beforeAll, describe, expect, test } from "bun:test";
import { createCanvas } from "@napi-rs/canvas";
import { BoundsGuard, contentBounds } from "../../server/utils/video/bounds";
import { SERIF_FAMILY, SERIF_ITALIC_FAMILY, fontRenders, isFamilyRegistered, registerFonts } from "../../server/utils/video/fonts";
import { layoutRect, layoutText } from "../../server/utils/video/text";

const ctx = createCanvas(1080, 1920).getContext("2d");

beforeAll(() => { registerFonts(); });

describe("layoutText", () => {
    test("wraps at the box width and never exceeds it", () => {
        const layout = layoutText(ctx, "You listened to a great deal of music this year, and it shows in every chart", { maxWidth: 400, size: 48 });
        expect(layout.lines.length).toBeGreaterThan(1);
        for (const line of layout.lines) expect(line.width).toBeLessThanOrEqual(400.5);
    });

    test("shrinks to fit a height before cutting anything", () => {
        const text = "A long title that would need many lines at the size it was asked for";
        const big = layoutText(ctx, text, { maxWidth: 400, size: 80 });
        const fitted = layoutText(ctx, text, { maxWidth: 400, maxHeight: big.height / 2, size: 80, minSize: 20 });
        expect(fitted.shrunk).toBe(true);
        expect(fitted.height).toBeLessThanOrEqual(big.height / 2 + 0.5);
        expect(fitted.truncated).toBe(false);
    });

    test("cuts with an ellipsis what cannot fit at the smallest size", () => {
        const layout = layoutText(ctx, "word ".repeat(80), { maxWidth: 300, size: 40, minSize: 30, maxLines: 2 });
        expect(layout.lines.length).toBe(2);
        expect(layout.truncated).toBe(true);
        expect(layout.lines[1]!.runs.at(-1)!.text.endsWith("…")).toBe(true);
        expect(layout.width).toBeLessThanOrEqual(300.5);
    });

    test("breaks text with no spaces by character (Japanese) and a word wider than the box", () => {
        const jp = layoutText(ctx, "二十歳の恋を聴いた一年二十歳の恋を聴いた一年", { maxWidth: 200, size: 40 });
        expect(jp.lines.length).toBeGreaterThan(1);
        const long = layoutText(ctx, "Supercalifragilisticexpialidocious".repeat(2), { maxWidth: 200, size: 40 });
        expect(long.lines.length).toBeGreaterThan(1);
        for (const line of long.lines) expect(line.width).toBeLessThanOrEqual(200.5);
    });

    test("mixed styles keep their order and the rect follows the alignment", () => {
        const layout = layoutText(ctx, [{ text: "Top artist " }, { text: "Lovejoy", italic: true }], { maxWidth: 800, size: 60, align: "center" });
        expect(layout.lines[0]!.runs.map((r) => r.text).join("")).toBe("Top artist Lovejoy");
        expect(layout.lines[0]!.runs.some((r) => r.font.italic)).toBe(true);
        const box = layoutRect(layout, 540, 100);
        expect(box.x + box.width / 2).toBeCloseTo(540, 3);
    });
});

describe("bounds", () => {
    const safe = { x: 60, y: 60, width: 960, height: 1800 };

    test("the guard reports what leaves the safe area and what overlaps", () => {
        const guard = new BoundsGuard(safe);
        guard.beginFrame();
        guard.track("ok", { x: 100, y: 100, width: 200, height: 50 });
        guard.track("out", { x: 900, y: 100, width: 300, height: 50 });
        guard.track("bleed", { x: -50, y: 0, width: 1200, height: 100 }, { allowOutside: true });
        guard.track("a", { x: 100, y: 500, width: 200, height: 100 }, { exclusive: true });
        guard.track("b", { x: 250, y: 550, width: 200, height: 100 }, { exclusive: true });
        const found = guard.endFrame(1.5);
        expect(found.map((v) => `${v.kind}:${v.element}`).sort()).toEqual(["outside:out", "overlap:a"]);
        expect(guard.describe()).toContain("out leaves the safe area at 1.50s");
    });

    test("contentBounds trims the transparent margin", () => {
        const width = 20, height = 10;
        const data = new Uint8ClampedArray(width * height * 4);
        for (let y = 2; y < 6; y++) for (let x = 5; x < 12; x++) data[(y * width + x) * 4 + 3] = 255;
        expect(contentBounds({ data, width, height })).toEqual({ x: 5, y: 2, width: 7, height: 4 });
        expect(contentBounds({ data: new Uint8ClampedArray(width * height * 4), width, height })).toBeNull();
    });
});

describe("fonts", () => {
    test("a font counts as loaded only when text really comes out in it", () => {
        expect(fontRenders("Nafyn No Such Font")).toBe(false);
        expect(isFamilyRegistered("Nafyn No Such Font")).toBe(false);
        expect(registerFonts()).toBe(true);
        expect(isFamilyRegistered(SERIF_FAMILY)).toBe(true);
        expect(fontRenders(SERIF_FAMILY)).toBe(true);
        expect(fontRenders(SERIF_ITALIC_FAMILY)).toBe(true);
    });
});
