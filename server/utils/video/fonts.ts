// fonts for drawing text. Instrument Serif ships with Nafyn (DESIGN.md: titles, headers, the wordmark, primary
// text); the secondary "sans-serif" of the interface is whatever sans font the host has, which is looked up once.
import { join } from "node:path";
import { existsSync } from "node:fs";
import { GlobalFonts, createCanvas } from "@napi-rs/canvas";

export const SERIF_FAMILY = "Instrument Serif";
// registered under its own name: with both files under one family the canvas picks one style for both
export const SERIF_ITALIC_FAMILY = "Instrument Serif Italic";

const FONT_DIR = join(process.cwd(), "app", "assets", "fonts");

// common sans families, in order of preference; the first one the machine really has is used
const SANS_CANDIDATES = ["SF Pro Text", "Helvetica Neue", "Helvetica", "Arial", "Liberation Sans", "DejaVu Sans", "Noto Sans"];

let sans: string | null = null;

const PROBE_TEXT = "Hamburgefonstiv Nafyn 0123";

/**
 * Whether text set in `family` really comes out in that font: its width differs from the one a family that does not
 * exist falls back to. `GlobalFonts.has()` is not enough - it also says yes for a font the machine merely has installed,
 * and a registration can "succeed" and still draw in the fallback (that is exactly how a reel once came out in DejaVu
 * Sans on a server). Measuring is the only honest test.
 */
export function fontRenders(family: string): boolean {
    const ctx = createCanvas(16, 16).getContext("2d");
    ctx.font = '72px "Nafyn No Such Font"';
    const fallback = ctx.measureText(PROBE_TEXT).width;
    ctx.font = `72px "${family}"`;
    return Math.abs(ctx.measureText(PROBE_TEXT).width - fallback) > 0.5;
}

/**
 * Registers font bytes under a family name. This is how the fonts reach a deployed server: `app/assets/fonts` does not
 * exist next to a production build (only `.output` does), so the caller reads them from wherever the build put them
 * (Nitro server assets, see insightsReel.ts) and hands the bytes here. Returns whether the family now renders.
 */
export function registerFontData(family: string, data: Uint8Array): boolean {
    if (fontRenders(family)) return true;
    GlobalFonts.register(Buffer.from(data), family);
    return fontRenders(family);
}

/** The same, through a file: a second way into the font engine, for when registering bytes does not take. */
export function registerFontFile(family: string, path: string): boolean {
    if (!existsSync(path)) return false;
    GlobalFonts.registerFromPath(path, family);
    return fontRenders(family);
}

/** Whether Instrument Serif, regular and italic, can be drawn. */
export function serifFontsReady(): boolean {
    return fontRenders(SERIF_FAMILY) && fontRenders(SERIF_ITALIC_FAMILY);
}

/**
 * Registers the bundled fonts from `app/assets/fonts` when that folder is there (a checkout: dev, tests, scripts) and
 * whatever is still missing is left to `registerFontData`. Harmless to call again. Returns whether Instrument Serif is ready.
 */
export function registerFonts(extra: { path: string, family: string }[] = []): boolean {
    for (const [file, family] of [["InstrumentSerif-Regular.ttf", SERIF_FAMILY], ["InstrumentSerif-Italic.ttf", SERIF_ITALIC_FAMILY]] as const) {
        if (!fontRenders(family)) registerFontFile(family, join(FONT_DIR, file));
    }
    for (const font of extra) {
        if (!fontRenders(font.family)) registerFontFile(font.family, font.path);
    }
    return serifFontsReady();
}

/** The sans-serif family for secondary text, or the serif when the machine has no sans font at all. */
export function sansFamily(): string {
    if (sans) return sans;
    sans = SANS_CANDIDATES.find((family) => GlobalFonts.has(family)) ?? SERIF_FAMILY;
    return sans;
}

export interface FontSpec {
    size: number,
    family?: string,
    italic?: boolean,
    /** CSS weight; Instrument Serif only has a regular, so it is synthesised bold only when asked */
    weight?: number | "normal" | "bold"
}

/** A CSS `font` shorthand for `ctx.font`. Family names are quoted. */
export function fontString(spec: FontSpec): string {
    let family = spec.family ?? SERIF_FAMILY;
    // Instrument Serif's italic is a font of its own: no synthetic slant on top of it
    const trueItalic = !!spec.italic && family === SERIF_FAMILY && GlobalFonts.has(SERIF_ITALIC_FAMILY);
    if (trueItalic) family = SERIF_ITALIC_FAMILY;
    const parts = [
        spec.italic && !trueItalic ? "italic" : "",
        spec.weight && spec.weight !== "normal" && spec.weight !== 400 ? String(spec.weight) : "",
        `${Math.round(spec.size * 100) / 100}px`,
        `"${family.replace(/"/g, "")}", "${SERIF_FAMILY}", sans-serif`
    ];
    return parts.filter(Boolean).join(" ");
}
