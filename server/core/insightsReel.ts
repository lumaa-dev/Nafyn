// server-side rendering of the year-end highlight reel MP4.
//
// Two things carry the "audiovisual highlight reel" idea, and they are deliberately different artefacts:
//
//   * the in-app reel player (app/components/insights/ReelPlayer.vue) is the animated-statistics experience -
//     it plays in the browser, streams excerpts from the user's own library and needs no rendering at all,
//     so it is available the moment the snapshot exists;
//   * this module produces the *shareable file*: a 9:16 video in the look of Apple Music Replay (a card per
//     highlight, picture bands rushing between them, excerpts of the user's top tracks underneath), in the language
//     the video was requested in. The look is server/utils/reel/, the machinery server/utils/video/.
//
// Rendering is opt-in per user per year because it is by far the most expensive thing this process does, and
// it runs strictly one at a time - a self-hosted Nafyn is usually sharing a CPU with everything else on the
// box, and a December stampede of parallel renders would make the whole app unusable. It also gives the event loop a
// turn after every frame and keeps ffmpeg to two threads, so playback and requests keep moving meanwhile.
import { randomUUID } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { rm, access, rename, copyFile, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import type { Image } from "@napi-rs/canvas";
import { getLibrariesDb } from "./db";
import { getYearSnapshot, type ReelStatus } from "./insightsSnapshot";
import { assertUuid, isUuid } from "~~/server/utils/ids";
import { ensureDir } from "../utils/ensureDir";
import { getCachedCover } from "../utils/coverArtCache";
import { parseCoverArtUrl, toArchiveCoverUrl } from "../utils/coverUrl";
import { mediaCoverFilePath } from "../utils/mediaCover";
import { resolveArtistImage } from "../utils/artistImage";
import { SERIF_FAMILY, SERIF_ITALIC_FAMILY, fontRenders, loadImage, registerFontData, registerFontFile, registerFonts, renderComposition, serifFontsReady } from "../utils/video";
import { buildReelComposition, pickReelLocale, type ReelAudio, type ReelInput, type ReelLocale } from "../utils/reel";

const REEL_DIR = join(process.cwd(), ".data", "reels");
const TMP_DIR = join(process.cwd(), ".data", "tmp");

const TOP_TRACKS = 25;
// ffmpeg's share of the machine while a reel renders
const RENDER_THREADS = 2;

/**
 * Where a user's reel for a year lives.
 *
 * The filename is built from a validated UUID and an integer, never from anything a caller typed, and the
 * result is re-checked against the directory prefix - the same belt-and-braces shape as
 * playlistImageFilePath, for the same reason.
 */
export function reelFilePath(userId: string, year: number): string {
    assertUuid(userId, "user ID");
    if (!Number.isInteger(year) || year < 1970 || year > 2037) {
        throw createError({ statusCode: 400, statusMessage: "Invalid year" });
    }

    const path = resolve(REEL_DIR, `${userId}-${year}.mp4`);
    if (!path.startsWith(resolve(REEL_DIR) + sep)) {
        throw createError({ statusCode: 400, statusMessage: "Invalid reel path" });
    }
    return path;
}

async function setReelStatus(userId: string, year: number, status: ReelStatus, extra: { path?: string | null, error?: string | null } = {}): Promise<void> {
    await getLibrariesDb().prepare(`
        UPDATE user_year_snapshots
        SET reel_status = :status,
            reel_path = IF(:setPath = 1, :path, reel_path),
            reel_error = :error
        WHERE user_id = :userId AND bucket_year = :year
    `).run({
        userId,
        year,
        status,
        setPath: extra.path !== undefined ? 1 : 0,
        path: extra.path ?? null,
        error: extra.error ?? null
    });
}

/** Queues a render. Returns the new status so the caller can tell "queued now" from "already running". */
export async function queueReel(userId: string, year: number, locale: ReelLocale = "en"): Promise<ReelStatus> {
    const snapshot = await getYearSnapshot(userId, year);
    if (!snapshot) {
        throw createError({ statusCode: 404, statusMessage: "No year-end snapshot to build a reel from yet" });
    }

    // re-queueing something already in flight would let a user pile up renders by clicking twice
    if (snapshot.reelStatus === "queued" || snapshot.reelStatus === "rendering") return snapshot.reelStatus;

    await setReelStatus(userId, year, "queued", { error: null });
    // the language of the video is chosen when it is asked for; the render happens later, on the scheduler
    await getLibrariesDb().prepare(`UPDATE user_year_snapshots SET reel_locale = :locale WHERE user_id = :userId AND bucket_year = :year`).run({ locale, userId, year });
    return "queued";
}

// one render at a time, process-wide. ffmpeg will happily eat every core it is given.
let rendering = false;

/** Picks up one queued reel and renders it. Called every scheduler tick. */
export async function renderQueuedReels(): Promise<void> {
    if (rendering) return;

    const row = await getLibrariesDb().prepare(`
        SELECT user_id, bucket_year FROM user_year_snapshots
        WHERE reel_status = 'queued'
        ORDER BY created_at ASC
        LIMIT 1
    `).get<{ user_id: string, bucket_year: number }>();

    if (!row) return;

    rendering = true;
    try {
        await renderReel(row.user_id, Number(row.bucket_year));
    } catch (error) {
        // recorded on the row, never thrown: a failed render must not take the scheduler tick with it
        console.error(`[insights] reel render failed for ${row.user_id} ${row.bucket_year}:`, error);
        await setReelStatus(row.user_id, Number(row.bucket_year), "failed", {
            error: String((error as Error)?.message ?? error).slice(0, 1000)
        }).catch(() => {});
    } finally {
        rendering = false;
    }
}

interface TrackRow {
    id: string, title: string, artistName: string, artistMbid: string | null, albumId: string | null,
    coverArt: string | null, hasCustomCover: number, duration: number, filePath: string
}

async function fileExists(path: string): Promise<boolean> {
    try {
        await access(path, constants.R_OK);
        return true;
    } catch {
        return false;
    }
}

// SECURITY: picture URLs come from rows the pipeline wrote from MusicBrainz data and from artist-photo lookups; the
// toolkit fetches them only from these hosts, over https, re-checking every redirect (see server/utils/video/images.ts)
const PICTURE_HOSTS = ["coverartarchive.org", "archive.org", "theaudiodb.com", "wikimedia.org", "wikipedia.org", "last.fm", "lastfm.freetls.fastly.net"];

/** a cover as a drawable picture: the track's own uploaded cover, else the cached archive cover, else a checked download */
async function loadCover(url: string | null, customMediaId?: string | null, size: 500 | 1000 = 500): Promise<Image | null> {
    if (customMediaId) {
        const custom = await loadImage({ path: mediaCoverFilePath(customMediaId) });
        if (custom) return custom;
    }
    if (!url) return null;

    const parsed = parseCoverArtUrl(url);
    if (parsed) {
        const cached = await getCachedCover(parsed.kind, parsed.id, size);
        if (cached && cached !== "missing") {
            const image = await loadImage({ path: cached.path });
            if (image) return image;
        }
    }
    return loadImage({ url: toArchiveCoverUrl(url), options: { allowHosts: PICTURE_HOSTS } });
}

async function loadArtistPicture(mbid: string | null, name: string): Promise<Image | null> {
    if (!mbid || !isUuid(mbid)) return null;
    try {
        const url = await resolveArtistImage(mbid, name);
        return url ? await loadImage({ url, options: { allowHosts: PICTURE_HOSTS } }) : null;
    } catch {
        return null;
    }
}

function daysInYear(year: number): number {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 366 : 365;
}

/**
 * Everything the reel says and shows, gathered for one user and year: the frozen snapshot, the pictures (covers from
 * the local cover cache, the artist's photo), and an audio file for each card from the user's own library.
 *
 * What the user no longer has is left out, not faked: a card without its picture falls back to a colour, a card
 * without a playable file is silent.
 */
async function collectReelInput(userId: string, year: number, locale: ReelLocale): Promise<ReelInput> {
    const snapshot = await getYearSnapshot(userId, year);
    if (!snapshot) throw new Error("snapshot missing");
    const { totals, top } = snapshot.payload;
    if (top.track.length === 0 && top.artist.length === 0) throw new Error("nothing was listened to that year");

    const topTracks = top.track.slice(0, TOP_TRACKS);
    const rows = topTracks.length === 0 ? [] : await getLibrariesDb().prepare(`
        SELECT m.id, m.title, m.artistName, m.artistMbid, m.albumId, m.coverArt, m.hasCustomCover, m.duration, le.filePath
        FROM media m
        JOIN library_entries le ON le.mediaId = m.id AND le.userId = ?
        WHERE m.id IN (${topTracks.map(() => "?").join(", ")})
    `).all<TrackRow>(userId, ...topTracks.map((t) => t.entityId));
    const byId = new Map(rows.map((r) => [r.id, r]));

    // the file of the first of the top tracks (in rank order) that satisfies `match` and still exists
    const topAudioFor = async (match: (row: TrackRow) => boolean): Promise<ReelAudio | null> => {
        for (const entity of topTracks) {
            const row = byId.get(entity.entityId);
            if (row && match(row) && await fileExists(row.filePath)) return { path: row.filePath, durationSeconds: Number(row.duration) || 0 };
        }
        return null;
    };
    // The file of a random top track that satisfies `match` and still exists, preferring tracks no card has used yet so
    // the reel is not the same song under every card. Cards are filled one after another (not in a Promise.all): "used" is
    // shared, and two cards picking at once would both take the same file.
    const used = new Set<string>();
    const randomAudioFor = async (match: (row: TrackRow) => boolean): Promise<ReelAudio | null> => {
        const candidates = topTracks.map((entity) => byId.get(entity.entityId)).filter((row): row is TrackRow => !!row && match(row));
        // Fisher-Yates: every candidate, once, in random order (nothing is skipped, nothing is tried twice)
        for (let i = candidates.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [candidates[i], candidates[j]] = [candidates[j]!, candidates[i]!];
        }
        for (const row of [...candidates.filter((r) => !used.has(r.id)), ...candidates.filter((r) => used.has(r.id))]) {
            if (!await fileExists(row.filePath)) continue;
            used.add(row.id);
            return { path: row.filePath, durationSeconds: Number(row.duration) || 0 };
        }
        return null;
    };
    const coverOf = (row: TrackRow | undefined, size: 500 | 1000 = 500) => row ? loadCover(row.coverArt, row.hasCustomCover ? row.id : null, size) : Promise.resolve(null);

    const topTrackEntity = top.track[0];
    const topTrackRow = topTrackEntity ? byId.get(topTrackEntity.entityId) : undefined;
    const topArtistEntity = top.artist[0];
    const topAlbumEntity = top.album[0];

    const artistRow = topArtistEntity ? rows.find((r) => r.artistMbid === topArtistEntity.entityId || r.artistName === topArtistEntity.title) : undefined;
    const albumTrackRow = topAlbumEntity ? rows.find((r) => r.albumId === topAlbumEntity.entityId) : undefined;

    // the most constrained cards choose first, the free one (the year and the summary) takes what is left
    const trackAudio = topTrackRow ? await topAudioFor((r) => r.id === topTrackRow.id) : null;
    if (trackAudio && topTrackRow) used.add(topTrackRow.id);
    const artistAudio = topArtistEntity ? await randomAudioFor((r) => r.artistMbid === topArtistEntity.entityId || r.artistName === topArtistEntity.title) : null;
    const albumAudio = topAlbumEntity ? await randomAudioFor((r) => r.albumId === topAlbumEntity.entityId) : null;
    const mainAudio = await randomAudioFor(() => true);

    const [artistPicture, albumCover, trackCover] = await Promise.all([
        topArtistEntity ? loadArtistPicture(artistRow?.artistMbid ?? topArtistEntity.entityId, topArtistEntity.title ?? "") : null,
        topAlbumEntity ? loadCover(topAlbumEntity.cover ?? albumTrackRow?.coverArt ?? null, null, 1000) : null,
        coverOf(topTrackRow, 1000)
    ]);

    // the artist has no photo: their best cover stands in
    const artistImage = artistPicture ?? (artistRow ? await coverOf(artistRow, 1000) : null);

    // the other pictures filling the bands between cards
    const pool: Image[] = [];
    for (const row of rows.slice(1, 9)) {
        const picture = await coverOf(row);
        if (picture) pool.push(picture);
        if (pool.length >= 5) break;
    }

    const monthRows = await getLibrariesDb().prepare(`
        SELECT bucket_month AS month, display_title AS artist
        FROM user_entity_stats_monthly
        WHERE user_id = ? AND bucket_year = ? AND entity_type = 'artist' AND rank_in_bucket = 1 AND display_title IS NOT NULL
        ORDER BY bucket_month ASC
    `).all<{ month: number, artist: string }>(userId, year);

    return {
        year,
        locale,
        totalMinutes: totals.totalMinutes,
        perDayMinutes: totals.totalMinutes / daysInYear(year),
        uniqueTracks: totals.uniqueTracks,
        uniqueArtists: totals.uniqueArtists,
        uniqueAlbums: totals.uniqueAlbums,
        streakDays: totals.longestStreakDays,
        artist: topArtistEntity ? {
            name: topArtistEntity.title ?? "?",
            minutes: topArtistEntity.minutes,
            image: artistImage,
            audio: artistAudio
        } : undefined,
        album: topAlbumEntity ? {
            title: topAlbumEntity.title ?? "?",
            artist: topAlbumEntity.subtitle ?? "",
            minutes: topAlbumEntity.minutes,
            cover: albumCover,
            topTrack: albumTrackRow?.title ?? null,
            audio: albumAudio
        } : undefined,
        track: topTrackEntity ? {
            title: topTrackEntity.title ?? topTrackRow?.title ?? "?",
            artist: topTrackEntity.subtitle ?? topTrackRow?.artistName ?? "",
            plays: topTrackEntity.playCount,
            cover: trackCover,
            audio: trackAudio
        } : undefined,
        months: monthRows.map((r) => ({ month: Number(r.month), artist: r.artist })),
        pool,
        mainAudio
    };
}

/**
 * Instrument Serif has to be there before a frame is drawn: the canvas would silently draw with whatever sans font the
 * host has, and a reel in the wrong font is worse than a failed one that says why. A checkout has the files on disk; a
 * production build carries them as Nitro server assets (nuxt.config.ts).
 */
async function ensureFonts(): Promise<void> {
    if (registerFonts()) return;

    const storage = useStorage("assets:fonts");
    const problems: string[] = [];
    for (const [file, family] of [["InstrumentSerif-Regular.ttf", SERIF_FAMILY], ["InstrumentSerif-Italic.ttf", SERIF_ITALIC_FAMILY]] as const) {
        if (fontRenders(family)) continue;

        const data = await storage.getItemRaw<Uint8Array | ArrayBuffer>(file).catch(() => null);
        if (!data) {
            problems.push(`${file} is not in this build's server assets`);
            continue;
        }
        const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        if (registerFontData(family, bytes)) continue;

        // registering the bytes did not take on this machine: try again through a file
        const folder = join(TMP_DIR, "fonts");
        await ensureDir(folder);
        const path = join(folder, file);
        await writeFile(path, bytes);
        if (!registerFontFile(family, path)) problems.push(`${file} was registered (${bytes.byteLength} bytes) but text is still drawn in another font`);
    }

    if (!serifFontsReady()) {
        const message = `the Instrument Serif font could not be loaded: ${problems.join("; ") || "unknown reason"}`;
        console.error(`[insights] ${message}`);
        throw new Error(message);
    }
}

export async function renderReel(userId: string, year: number): Promise<string> {
    const outputPath = reelFilePath(userId, year);
    const row = await getLibrariesDb().prepare(`SELECT reel_locale FROM user_year_snapshots WHERE user_id = ? AND bucket_year = ?`).get<{ reel_locale: string | null }>(userId, year);
    const locale = pickReelLocale(row?.reel_locale);

    await setReelStatus(userId, year, "rendering", { error: null });
    await ensureFonts();
    await ensureDir(REEL_DIR);
    await ensureDir(TMP_DIR);

    // rendered beside the final file and renamed into place: a half-written reel is never what a download serves
    const partial = join(TMP_DIR, `reel-${randomUUID()}.mp4`);
    try {
        const input = await collectReelInput(userId, year, locale);
        const composition = buildReelComposition(input);
        await renderComposition(composition, { output: partial, threads: RENDER_THREADS });
        await rename(partial, outputPath).catch(async () => {
            // another filesystem (a mounted .data/tmp): copy instead
            await copyFile(partial, outputPath);
        });
        await setReelStatus(userId, year, "ready", { path: `${userId}-${year}.mp4`, error: null });
        return outputPath;
    } finally {
        await rm(partial, { force: true }).catch(() => {});
    }
}

/** removes a user's rendered reels from disk; called when they erase their history */
export async function deleteReelsForUser(userId: string, years: number[]): Promise<void> {
    for (const year of years) {
        await rm(reelFilePath(userId, year), { force: true }).catch(() => {});
    }
}
