// fonts for drawing text. Instrument Serif ships with Nafyn (DESIGN.md: titles, headers, the wordmark, primary
// text); the secondary "sans-serif" of the interface is whatever sans font the host has, which is looked up once.
import { join } from "node:path";
import { existsSync } from "node:fs";
import { GlobalFonts } from "@napi-rs/canvas";

export const SERIF_FAMILY = "Instrument Serif";
// registered under its own name: with both files under one family the canvas picks one style for both
export const SERIF_ITALIC_FAMILY = "Instrument Serif Italic";

const FONT_DIR = join(process.cwd(), "app", "assets", "fonts");

// common sans families, in order of preference; the first one the machine really has is used
const SANS_CANDIDATES = ["SF Pro Text", "Helvetica Neue", "Helvetica", "Arial", "Liberation Sans", "DejaVu Sans", "Noto Sans"];

let sans: string | null = null;
const loaded = new Set<string>();

/**
 * Registers font bytes under a family name. This is how the fonts reach a deployed server: `app/assets/fonts` does not
 * exist next to a production build (only `.output` does), so the caller reads them from wherever the build put them
 * (Nitro server assets, see insightsReel.ts) and hands the bytes here.
 */
export function registerFontData(family: string, data: Uint8Array): boolean {
    if (loaded.has(family)) return true;
    const key = GlobalFonts.register(Buffer.from(data), family);
    if (!key) return false;
    loaded.add(family);
    return true;
}

/** Whether Instrument Serif, regular and italic, can be drawn. */
export function serifFontsReady(): boolean {
    return GlobalFonts.has(SERIF_FAMILY) && GlobalFonts.has(SERIF_ITALIC_FAMILY);
}

/**
 * Registers the bundled fonts from `app/assets/fonts` when that folder is there (a checkout: dev, tests, scripts) and
 * whatever is still missing is left to `registerFontData`. Harmless to call again. Returns whether Instrument Serif is ready.
 */
export function registerFonts(extra: { path: string, family: string }[] = []): boolean {
    for (const [file, family] of [["InstrumentSerif-Regular.ttf", SERIF_FAMILY], ["InstrumentSerif-Italic.ttf", SERIF_ITALIC_FAMILY]] as const) {
        if (loaded.has(family)) continue;
        const path = join(FONT_DIR, file);
        if (existsSync(path) && GlobalFonts.registerFromPath(path, family)) loaded.add(family);
    }
    for (const font of extra) {
        if (!loaded.has(font.family) && existsSync(font.path) && GlobalFonts.registerFromPath(font.path, font.family)) loaded.add(font.family);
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
