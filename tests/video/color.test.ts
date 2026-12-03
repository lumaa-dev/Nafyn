import { describe, expect, test } from "bun:test";
import { contrastRatio, dominantColor, ensureContrast, parseHex, pickContrastText, toHex } from "../../server/utils/video/color";

describe("colour", () => {
    test("contrast ratios are WCAG's", () => {
        expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 3);
        expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
    });

    test("ensureContrast darkens a light colour until white text reaches 7:1, keeping its hue", () => {
        const pink = parseHex("#d4838f");
        expect(contrastRatio(pink, "#ffffff")).toBeLessThan(7);
        const fixed = ensureContrast(pink, "#ffffff", 7);
        expect(contrastRatio(fixed, "#ffffff")).toBeGreaterThanOrEqual(7);
        expect(fixed.r).toBeGreaterThan(fixed.g); // still pink
        // a colour that already passes is left alone
        expect(toHex(ensureContrast("#202020"))).toBe("#202020");
    });

    test("black text on a colour too light for white", () => {
        expect(pickContrastText("#f0e0a0")).toBe("#000000");
        expect(pickContrastText("#102030")).toBe("#ffffff");
        const light = ensureContrast("#303030", "#000000", 7);
        expect(contrastRatio(light, "#000000")).toBeGreaterThanOrEqual(7);
    });

    test("the dominant colour ignores grey and black filler", () => {
        const width = 16, height = 16;
        const data = new Uint8ClampedArray(width * height * 4);
        for (let i = 0; i < width * height; i++) {
            const red = i % 4 === 0; // a quarter of the pixels is red, the rest dark grey
            data.set(red ? [220, 30, 30, 255] : [30, 30, 30, 255], i * 4);
        }
        const dominant = dominantColor({ data, width, height });
        expect(dominant.r).toBeGreaterThan(150);
        expect(dominant.g).toBeLessThan(80);
    });
});
