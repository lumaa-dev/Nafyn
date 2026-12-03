// laying text out: wrapping, shrinking to fit, ellipsis, mixed styles in one paragraph - and measuring, so a caller
// knows the rectangle a block really occupies before drawing it (see bounds.ts).
//
// Wrapping is by word, falling back to single characters for text with no spaces (Japanese, Chinese, Thai...) and
// for a word wider than the box. `Intl.Segmenter` keeps emoji and combining marks together.
import type { Ctx } from "./draw";
import { type FontSpec, SERIF_FAMILY, fontString } from "./fonts";
import type { Rect } from "./geometry";

export interface TextRun {
    text: string,
    italic?: boolean,
    family?: string,
    weight?: FontSpec["weight"],
    color?: string
}

export type TextAlign = "left" | "center" | "right";

export interface TextLayoutOptions {
    maxWidth: number,
    /** the block may not be taller than this (default unbounded) */
    maxHeight?: number,
    maxLines?: number,
    /** the size to start from, px */
    size: number,
    /** it shrinks down to this to fit (default: the size itself, i.e. no shrinking) */
    minSize?: number,
    /** line height as a multiple of the size (default 1.15) */
    lineHeight?: number,
    family?: string,
    italic?: boolean,
    weight?: FontSpec["weight"],
    align?: TextAlign,
    /** cut with "…" what still does not fit at the smallest size (default true) */
    ellipsis?: boolean
}

export interface PlacedRun {
    text: string,
    /** x from the left edge of the line, px */
    x: number,
    width: number,
    font: FontSpec,
    color?: string
}

export interface PlacedLine {
    runs: PlacedRun[],
    width: number,
    /** top of the line from the top of the block, px */
    top: number,
    /** the baseline from the top of the block, px */
    baseline: number
}

export interface TextLayout {
    lines: PlacedLine[],
    size: number,
    lineHeightPx: number,
    /** the widest line */
    width: number,
    height: number,
    align: TextAlign,
    /** the size had to go below the one asked for */
    shrunk: boolean,
    /** words were cut off with an ellipsis */
    truncated: boolean
}

interface Token { text: string, run: TextRun, space: boolean }

const segmenter = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

function graphemes(text: string): string[] {
    return segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : Array.from(text);
}

// a run is cut into words (the space stays with the word before it) and, for text without spaces, into characters:
// a CJK sentence has to be allowed to break anywhere
function tokenize(runs: TextRun[]): Token[] {
    const tokens: Token[] = [];
    for (const run of runs) {
        const pieces = run.text.match(/\S+\s*|\s+/g) ?? [];
        for (const piece of pieces) {
            const trimmed = piece.trimEnd();
            if (/[⺀-鿿豈-﫿＀-￯぀-ヿ가-힯฀-๿]/.test(trimmed)) {
                const parts = graphemes(piece);
                for (const part of parts) tokens.push({ text: part, run, space: /\s/.test(part) });
            } else {
                tokens.push({ text: piece, run, space: false });
            }
        }
    }
    return tokens;
}

function fontFor(run: TextRun, options: TextLayoutOptions, size: number): FontSpec {
    return {
        size,
        family: run.family ?? options.family ?? SERIF_FAMILY,
        italic: run.italic ?? options.italic ?? false,
        weight: run.weight ?? options.weight
    };
}

// measured between two marks: a canvas leaves the width of leading and trailing spaces out of a measurement, and a
// run that ends in a space (the word before an emphasised one) must keep it
function widthOf(ctx: Ctx, text: string, font: FontSpec): number {
    ctx.font = fontString(font);
    if (text === text.trim()) return ctx.measureText(text).width;
    return ctx.measureText(`|${text}|`).width - ctx.measureText("||").width;
}

function buildLines(ctx: Ctx, tokens: Token[], options: TextLayoutOptions, size: number): PlacedLine[] {
    const lines: { runs: PlacedRun[], width: number }[] = [{ runs: [], width: 0 }];

    const push = (text: string, run: TextRun) => {
        const line = lines[lines.length - 1]!;
        const font = fontFor(run, options, size);
        const width = widthOf(ctx, text, font);
        const last = line.runs[line.runs.length - 1];
        // consecutive tokens of one style are one run, so the text is drawn (and kerned) in one piece
        if (last && last.font.italic === font.italic && last.font.family === font.family && last.font.weight === font.weight && last.color === run.color) {
            last.text += text;
            last.width += width;
        } else {
            line.runs.push({ text, x: line.width, width, font, color: run.color });
        }
        line.width += width;
    };

    const trimEnd = (line: { runs: PlacedRun[], width: number }) => {
        const last = line.runs[line.runs.length - 1];
        if (!last) return;
        const trimmed = last.text.trimEnd();
        if (trimmed === last.text) return;
        const width = widthOf(ctx, trimmed, last.font);
        line.width -= last.width - width;
        last.width = width;
        last.text = trimmed;
    };

    const newLine = () => {
        trimEnd(lines[lines.length - 1]!);
        lines.push({ runs: [], width: 0 });
    };

    for (const token of tokens) {
        const font = fontFor(token.run, options, size);
        const tokenWidth = widthOf(ctx, token.text, font);
        const line = lines[lines.length - 1]!;
        const visibleWidth = widthOf(ctx, token.text.trimEnd(), font);

        if (line.runs.length === 0) {
            if (token.text.trim() === "") continue; // no leading spaces on a line
            if (visibleWidth > options.maxWidth) {
                // a word wider than the box: break it by characters
                for (const part of graphemes(token.text)) {
                    const partWidth = widthOf(ctx, part, font);
                    const current = lines[lines.length - 1]!;
                    if (current.runs.length > 0 && current.width + partWidth > options.maxWidth) newLine();
                    push(part, token.run);
                }
                continue;
            }
            push(token.text, token.run);
            continue;
        }

        if (line.width + visibleWidth <= options.maxWidth + 0.01) {
            push(token.text, token.run);
        } else {
            newLine();
            if (token.text.trim() === "") continue;
            if (visibleWidth > options.maxWidth) {
                for (const part of graphemes(token.text)) {
                    const partWidth = widthOf(ctx, part, font);
                    const current = lines[lines.length - 1]!;
                    if (current.runs.length > 0 && current.width + partWidth > options.maxWidth) newLine();
                    push(part, token.run);
                }
            } else {
                push(token.text, token.run);
            }
        }
        void tokenWidth;
    }
    trimEnd(lines[lines.length - 1]!);
    return lines.filter((line, i) => line.runs.length > 0 || i === 0).map((line) => ({ ...line, top: 0, baseline: 0 }));
}

function ellipsize(ctx: Ctx, line: PlacedLine, options: TextLayoutOptions, size: number): void {
    const ellipsis = "…";
    while (line.runs.length > 0) {
        const last = line.runs[line.runs.length - 1]!;
        const chars = graphemes(last.text.trimEnd());
        const ellipsisWidth = widthOf(ctx, ellipsis, last.font);
        const others = line.width - last.width;
        while (chars.length > 0 && others + widthOf(ctx, chars.join(""), last.font) + ellipsisWidth > options.maxWidth) chars.pop();
        if (chars.length > 0 || line.runs.length === 1) {
            last.text = chars.join("").trimEnd() + ellipsis;
            last.width = widthOf(ctx, last.text, last.font);
            line.width = others + last.width;
            return;
        }
        line.runs.pop();
        line.width = others;
    }
    void size;
}

/** Lays `input` out in a box `maxWidth` wide, shrinking from `size` toward `minSize` until it fits. Draws nothing. */
export function layoutText(ctx: Ctx, input: string | TextRun[], options: TextLayoutOptions): TextLayout {
    const runs = typeof input === "string" ? [{ text: input }] : input;
    const tokens = tokenize(runs);
    const lineHeight = options.lineHeight ?? 1.15;
    const minSize = Math.min(options.minSize ?? options.size, options.size);
    const maxLines = options.maxLines ?? Infinity;
    const maxHeight = options.maxHeight ?? Infinity;

    let size = options.size;
    let lines = buildLines(ctx, tokens, options, size);
    const fits = (candidate: PlacedLine[], px: number) => candidate.length <= maxLines && candidate.length * px * lineHeight <= maxHeight + 0.01;

    while (!fits(lines, size) && size > minSize) {
        size = Math.max(minSize, Math.floor(size * 0.95 * 100) / 100);
        lines = buildLines(ctx, tokens, options, size);
    }

    let truncated = false;
    if (!fits(lines, size)) {
        const allowed = Math.max(1, Math.min(maxLines, Math.floor(maxHeight / (size * lineHeight))));
        if (lines.length > allowed) {
            lines = lines.slice(0, allowed);
            truncated = true;
        }
        if (options.ellipsis !== false && truncated) ellipsize(ctx, lines[lines.length - 1]!, options, size);
    }
    // a single line that is still wider than the box (a word the breaker could not split): cut it
    for (const line of lines) {
        if (line.width > options.maxWidth + 0.5 && options.ellipsis !== false) {
            ellipsize(ctx, line, options, size);
            truncated = true;
        }
    }

    // vertical metrics: the baseline sits where the font's own ascent/descent put it inside the line box
    ctx.font = fontString({ size, family: options.family ?? SERIF_FAMILY, italic: options.italic, weight: options.weight });
    const metrics = ctx.measureText("Hg");
    const ascent = metrics.fontBoundingBoxAscent ?? size * 0.8;
    const descent = metrics.fontBoundingBoxDescent ?? size * 0.2;
    const lineHeightPx = size * lineHeight;
    lines.forEach((line, i) => {
        line.top = i * lineHeightPx;
        line.baseline = line.top + (lineHeightPx - (ascent + descent)) / 2 + ascent;
    });

    return {
        lines,
        size,
        lineHeightPx,
        width: lines.reduce((max, line) => Math.max(max, line.width), 0),
        height: lines.length * lineHeightPx,
        align: options.align ?? "left",
        shrunk: size < options.size,
        truncated
    };
}

/** The rectangle a laid-out block covers when drawn with its left (or centre / right per `align`) edge at `x`. */
export function layoutRect(layout: TextLayout, x: number, y: number): Rect {
    const left = layout.align === "center" ? x - layout.width / 2 : layout.align === "right" ? x - layout.width : x;
    return { x: left, y, width: layout.width, height: layout.height };
}

export interface TextDrawOptions {
    /** default colour for runs that have none */
    color?: string,
    opacity?: number,
    /** `x` is the box's left edge; the block's `align` places each line inside `boxWidth` (default: the block's own width) */
    boxWidth?: number
}

/** Draws a laid-out block with its top-left corner at (`x`, `y`). Returns the rectangle it covers. */
export function drawTextLayout(ctx: Ctx, layout: TextLayout, x: number, y: number, options: TextDrawOptions = {}): Rect {
    const boxWidth = options.boxWidth ?? layout.width;
    ctx.save();
    if (options.opacity !== undefined) ctx.globalAlpha *= options.opacity;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";

    for (const line of layout.lines) {
        const offset = layout.align === "center" ? (boxWidth - line.width) / 2 : layout.align === "right" ? boxWidth - line.width : 0;
        for (const run of line.runs) {
            ctx.font = fontString(run.font);
            ctx.fillStyle = run.color ?? options.color ?? "#ffffff";
            ctx.fillText(run.text, x + offset + run.x, y + line.baseline);
        }
    }
    ctx.restore();
    return { x, y, width: boxWidth, height: layout.height };
}

/** One line of text drawn at a baseline-independent top-left, shrunk to `maxWidth`. Returns the rectangle it covers. */
export function drawSingleLine(ctx: Ctx, text: string, x: number, y: number, options: Omit<TextLayoutOptions, "maxLines"> & TextDrawOptions): Rect {
    const layout = layoutText(ctx, text, { ...options, maxLines: 1 });
    const left = layout.align === "center" ? x - layout.width / 2 : layout.align === "right" ? x - layout.width : x;
    drawTextLayout(ctx, layout, left, y, options);
    return { x: left, y, width: layout.width, height: layout.height };
}
