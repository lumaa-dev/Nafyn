// Reading what the animated cover service and Apple's playlists answer. Pure: no Nitro auto-imports, so
// `tests/artwork/animatedCover.test.ts` runs under `bun test`.
import type { AnimatedCoverVideo } from "~~/server/entity/media/AnimatedCover";
import { matchKey } from "./soulseekText";

/** The one host the videos are on. The web app's CSP (`media-src`) names it too: change both. */
export const ANIMATED_COVER_HOST = "mvod.itunes.apple.com";

/** What `artwork.boidu.dev` answers (only the fields used); `error` alone when it found no such track. */
export interface ArtworkAnswer {
    albumId?: string | null,
    animated?: string | null,
    animatedVertical?: string | null,
    videoUrl?: string | null,
    videoUrlVertical?: string | null,
    error?: string
}

export interface HlsVariant {
    url: string,
    codecs: string,
    width: number,
    bandwidth: number
}

/** `url` when it is an https URL of Apple's video host, else null: nothing else is fetched or handed to a client. */
export function animatedCoverUrl(url: unknown, base?: string): string | null {
    if (typeof url !== "string" || !url) return null;
    try {
        const parsed = new URL(url, base);
        return parsed.protocol === "https:" && parsed.host === ANIMATED_COVER_HOST ? parsed.toString() : null;
    } catch {
        return null;
    }
}

/** The video renditions of a master playlist (the I-frame ones, for scrubbing, are not videos to play). */
export function parseVariants(master: string, base: string): HlsVariant[] {
    const lines = master.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const variants: HlsVariant[] = [];
    for (const [i, line] of lines.entries()) {
        if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
        const next = lines[i + 1];
        const url = next && !next.startsWith("#") ? animatedCoverUrl(next, base) : null;
        const width = Number(/[:,]RESOLUTION=(\d+)x\d+/.exec(line)?.[1] ?? 0);
        const bandwidth = Number(/[:,]AVERAGE-BANDWIDTH=(\d+)/.exec(line)?.[1] ?? /[:,]BANDWIDTH=(\d+)/.exec(line)?.[1] ?? 0);
        if (url && width > 0 && bandwidth > 0) variants.push({ url, width, bandwidth, codecs: /[:,]CODECS="([^"]*)"/.exec(line)?.[1] ?? "" });
    }
    return variants;
}

/**
 * The rendition whose file is served as the MP4: H.264, which every browser and phone decodes, and the lightest one
 * that is at least `minWidth` wide. The service's own `videoUrl` is the heaviest: 4K HEVC, 50 MB for 20 seconds.
 */
export function pickVariant(variants: HlsVariant[], minWidth: number): HlsVariant | null {
    const playable = variants.filter((variant) => variant.codecs.startsWith("avc1"));
    const wideEnough = playable.filter((variant) => variant.width >= minWidth);
    if (wideEnough.length > 0) return wideEnough.reduce((best, variant) => variant.bandwidth < best.bandwidth ? variant : best);
    return playable.reduce<HlsVariant | null>((best, variant) => !best || variant.width > best.width ? variant : best, null);
}

/** The one MP4 a rendition's playlist cuts its segments from. */
export function variantFile(playlist: string, base: string): string | null {
    return animatedCoverUrl(/#EXT-X-MAP:.*?URI="([^"]+)"/.exec(playlist)?.[1], base);
}

// "Meteora (20th Anniversary Edition)", "Second to One - EP", "Rare - Deluxe Edition" -> the album's own name
function albumKey(title: string): string {
    const core = title
        .replace(/\s*[([][^)\]]*[)\]]/g, " ")
        .replace(/\s+-\s+(EP|Single|[^-]*\b(edition|version|deluxe|remaster(ed)?))\s*$/i, "")
        .replace(/\s+(deluxe|deluxe edition|remastered)\s*$/i, "");
    return matchKey(core) || matchKey(title);
}

// a live or re-recorded album is another album, with another cover
const OTHER_ALBUM = /\b(live|remix(es|ed)?|acoustic|instrumentals?|unplugged|demos?|taylor[’']s version)\b/i;

/**
 * Whether Apple's album is the one asked for, any edition of it. The service falls back on whatever album has the
 * song, whose animation belongs to another cover.
 */
export function isSameAlbum(asked: string, found: string): boolean {
    const key = albumKey(asked);
    return key !== "" && key === albumKey(found) && OTHER_ALBUM.test(asked) === OTHER_ALBUM.test(found);
}

/** Both URLs of one shape, null when it has no animation. */
export function coverVideo(hls: string | null, mp4: string | null): AnimatedCoverVideo | null {
    return hls && mp4 ? { hls, mp4 } : null;
}
