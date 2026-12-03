// colours: parsing, WCAG contrast, and the dominant colour of a picture. DESIGN.md wants text that is pure white or
// pure black over whatever is behind it, at 7:1 (AAA) - `ensureContrast` bends a background until that holds.

export interface Rgb { r: number, g: number, b: number }

export function parseHex(hex: string): Rgb {
    let clean = hex.trim().replace(/^#/, "");
    if (clean.length === 3 || clean.length === 4) clean = [...clean].map((c) => c + c).join("");
    const value = Number.parseInt(clean.slice(0, 6), 16);
    if (!Number.isFinite(value) || clean.length < 6) throw new Error(`not a hex colour: ${hex}`);
    return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
}

function channel(n: number): string {
    return Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
}

export function toHex({ r, g, b }: Rgb): string {
    return `#${channel(r)}${channel(g)}${channel(b)}`;
}

/** WCAG relative luminance, 0 (black) .. 1 (white) */
export function relativeLuminance({ r, g, b }: Rgb): number {
    const lin = [r, g, b].map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}

export function contrastRatio(a: Rgb | string, b: Rgb | string): number {
    const la = relativeLuminance(typeof a === "string" ? parseHex(a) : a);
    const lb = relativeLuminance(typeof b === "string" ? parseHex(b) : b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function mixColors(a: Rgb, b: Rgb, t: number): Rgb {
    return { r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t };
}

export function withAlpha(hex: string, alpha: number): string {
    const { r, g, b } = parseHex(hex);
    return `rgba(${r}, ${g}, ${b}, ${Math.min(1, Math.max(0, alpha))})`;
}

/** pure white or pure black, whichever reads better on `background` */
export function pickContrastText(background: Rgb | string): "#ffffff" | "#000000" {
    return contrastRatio(background, "#ffffff") >= contrastRatio(background, "#000000") ? "#ffffff" : "#000000";
}

/**
 * Darkens (toward black, for a white `foreground`) or lightens (toward white, for a black one) `background` just
 * enough for `foreground` to reach `minRatio` against it, keeping its hue. Returns it unchanged when it already does.
 */
export function ensureContrast(background: Rgb | string, foreground: "#ffffff" | "#000000" = "#ffffff", minRatio = 7): Rgb {
    const bg = typeof background === "string" ? parseHex(background) : background;
    if (contrastRatio(bg, foreground) >= minRatio) return bg;

    const target: Rgb = foreground === "#ffffff" ? { r: 0, g: 0, b: 0 } : { r: 255, g: 255, b: 255 };
    let low = 0;
    let high = 1;
    for (let i = 0; i < 24; i++) {
        const mid = (low + high) / 2;
        if (contrastRatio(mixColors(bg, target, mid), foreground) >= minRatio) high = mid;
        else low = mid;
    }
    return mixColors(bg, target, high);
}

export interface PixelSource { data: Uint8ClampedArray | Uint8Array | Buffer, width: number, height: number }

/**
 * The colour a picture is "about": pixels are bucketed, buckets weighted by how many pixels and how saturated they
 * are (a mostly grey cover with one red object is red), and the winner is averaged. Falls back to the plain mean for
 * a picture with no colour at all.
 */
export function dominantColor(pixels: PixelSource): Rgb {
    const { data, width, height } = pixels;
    const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 4096)));
    const buckets = new Map<number, { r: number, g: number, b: number, n: number, weight: number }>();
    let meanR = 0, meanG = 0, meanB = 0, total = 0;

    for (let y = 0; y < height; y += step) {
        for (let x = 0; x < width; x += step) {
            const i = (y * width + x) * 4;
            if ((data[i + 3] ?? 255) < 128) continue;
            const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
            meanR += r; meanG += g; meanB += b; total++;

            const max = Math.max(r, g, b);
            const min = Math.min(r, g, b);
            const saturation = max === 0 ? 0 : (max - min) / max;
            // very dark and very light pixels carry no hue
            const usable = max > 40 && min < 235;
            const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
            const bucket = buckets.get(key) ?? { r: 0, g: 0, b: 0, n: 0, weight: 0 };
            bucket.r += r; bucket.g += g; bucket.b += b; bucket.n++;
            bucket.weight += usable ? 0.15 + saturation : 0.02;
            buckets.set(key, bucket);
        }
    }

    if (total === 0) return { r: 40, g: 40, b: 40 };

    let best: { r: number, g: number, b: number, n: number, weight: number } | null = null;
    for (const bucket of buckets.values()) {
        if (!best || bucket.weight > best.weight) best = bucket;
    }
    if (!best || best.weight < 0.5) return { r: meanR / total, g: meanG / total, b: meanB / total };
    return { r: best.r / best.n, g: best.g / best.n, b: best.b / best.n };
}
