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

let registered = false;
let sans: string | null = null;

/** Registers the bundled fonts with the canvas; harmless to call again. Returns false when a font file is missing. */
export function registerFonts(extra: { path: string, family: string }[] = []): boolean {
    let ok = true;
    if (!registered) {
        for (const [file, family] of [["InstrumentSerif-Regular.ttf", SERIF_FAMILY], ["InstrumentSerif-Italic.ttf", SERIF_ITALIC_FAMILY]] as const) {
            const path = join(FONT_DIR, file);
            if (existsSync(path)) GlobalFonts.registerFromPath(path, family);
            else ok = false;
        }
        registered = true;
    }
    for (const font of extra) {
        if (existsSync(font.path)) GlobalFonts.registerFromPath(font.path, font.family);
        else ok = false;
    }
    return ok;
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
