// Featured Tracks: a track a CREATE_NOTIFICATIONS holder puts at the top of everyone's Discover page, with a
// title of their own ("God Emperor Doom wants you to listen to this...") and an optional banner image (else the
// clients blur the track's cover). The subtitle is never written by anyone: it is always "Suggested by <name>".
//
// Rules this file enforces by construction:
//   * ONE featured track at a time: the current one is simply the newest row. Featuring another replaces it on
//     Discover, and the old one stays in the "Featured Tracks" playlist.
//   * Nothing here can be removed or reordered, by anyone - ADMIN and the Owner included. There is no delete
//     function and no route that changes a row; the "Featured Tracks" playlist is not a row in `playlists`
//     (exactly like the Replay Mix, core/replayMix.ts), so no playlist route can resolve, edit, reorder, empty
//     or delete it. assertNotFeaturedPlaylist() guards the playlist mutators as defence in depth.
//   * A featured track keeps playing for everyone even after its creator deletes it from their library: the
//     feature adds a library entry for FEATURED_LIBRARY_HOLDER (not a user), so deleteLibraryEntryForUser()
//     never sees the last reference go and the shared file stays. That holder is filtered out of every place
//     that lists owners (storage per user, Everyone's Library) and can't be revoked through the API.
//   * Anyone logged in may play a featured track (findPlayableEntry, core/library.ts), like a public playlist.
//
// No foreign key to `users` (Nafyn's convention): eraseAccount() anonymizes `createdBy` - the featured track is
// everyone's now, it stays, it is just no longer "suggested by" anybody.
import { randomUUID } from "node:crypto";
import { getConnection, getLibrariesDb, sqlInt } from "./db";
import { resolveTableOptions } from "./insightsSchema";
import {
    addLibraryEntry,
    findAnyLibraryEntryForMedia,
    findLibraryEntry,
    findOwnedMediaByIdentity,
    getMediaIsrcs,
    FEATURED_LIBRARY_HOLDER,
    type MediaRow
} from "./library";
import { hasActiveRequest } from "./requests";
import { buildIdentity } from "../utils/mediaIdentity";
import { FEATURED_PLAYLIST_ID, FEATURED_TITLE_MAX, isFeaturedPlaylistId, normalizeFeaturedTitle } from "../utils/featuredRules";

export { FEATURED_PLAYLIST_ID, FEATURED_TITLE_MAX, isFeaturedPlaylistId, normalizeFeaturedTitle };

/** what an erased creator's rows are anonymized to (same word as playlists' DELETED_USER_SENTINEL) */
export const FEATURED_DELETED_CREATOR = "deleted";

/** Defence in depth for the playlist mutators, like assertNotReplayPlaylist(). */
export function assertNotFeaturedPlaylist(id: unknown): void {
    if (isFeaturedPlaylistId(id)) {
        throw createError({ statusCode: 403, statusMessage: "The Featured Tracks playlist can't be modified" });
    }
}

export interface FeaturedRow {
    id: string,
    mediaId: string,
    createdBy: string,
    title: string,
    banner: string | null,
    createdAt: number
}

export interface FeaturedSuggester {
    id: string,
    username: string,
    displayName: string | null,
    /** version token of the avatar (GET /api/v1/user/{id}/avatar), null = none */
    avatar: string | null
}

/** one featured track, as the API returns it to a given viewer */
export interface FeaturedTrack {
    id: string,
    title: string,
    /** version token of the uploaded banner (GET /api/v1/featured/{id}/banner), null = clients blur the cover */
    banner: string | null,
    createdAt: number,
    /** null once that account is gone: clients still say "Suggested by", with their "deleted user" wording */
    suggestedBy: FeaturedSuggester | null,
    media: MediaRow,
    /** the viewer already has this song (same identity match as POST /api/v1/request) */
    inLibrary: boolean,
    /** the viewer's own copy, when they have one */
    libraryId: string | null,
    /** the viewer has a request for it waiting or in the pipeline */
    requested: boolean,
    /** false for a manual import: it has no MusicBrainz recording to request */
    requestable: boolean
}

export async function createFeaturedTables(): Promise<void> {
    const conn = await getConnection();
    try {
        const tableOptions = await resolveTableOptions(conn);
        await conn.query(`
            CREATE TABLE IF NOT EXISTS featured_tracks (
                id VARCHAR(36) PRIMARY KEY,
                mediaId VARCHAR(36) NOT NULL,
                createdBy VARCHAR(36) NOT NULL,
                title VARCHAR(${FEATURED_TITLE_MAX * 4}) NOT NULL,
                banner VARCHAR(32) NULL,
                createdAt BIGINT NOT NULL,
                INDEX idx_featured_created (createdAt),
                INDEX idx_featured_media (mediaId),
                INDEX idx_featured_creator (createdBy)
            ) ${tableOptions}
        `);
        await conn.query(`
            CREATE TABLE IF NOT EXISTS user_notification_settings (
                userId VARCHAR(36) PRIMARY KEY,
                featured TINYINT(1) NOT NULL DEFAULT 1
            ) ${tableOptions}
        `);
    } finally {
        conn.release();
    }
}

function rowToFeatured(row: FeaturedRow): FeaturedRow {
    return { ...row, createdAt: Number(row.createdAt) };
}

export async function getFeaturedById(id: string): Promise<FeaturedRow | null> {
    const row = await getLibrariesDb().prepare(`SELECT * FROM featured_tracks WHERE id = ?`).get<FeaturedRow>(id);
    return row ? rowToFeatured(row) : null;
}

/** the featured track on Discover right now: the newest one */
export async function getCurrentFeaturedRow(): Promise<FeaturedRow | null> {
    const row = await getLibrariesDb().prepare(`SELECT * FROM featured_tracks ORDER BY createdAt DESC, id DESC LIMIT 1`).get<FeaturedRow>();
    return row ? rowToFeatured(row) : null;
}

/** true when some featured track (current or past) is this media row: anyone logged in may play it */
export async function isMediaFeatured(mediaId: string): Promise<boolean> {
    const row = await getLibrariesDb().prepare(`SELECT 1 FROM featured_tracks WHERE mediaId = ? LIMIT 1`).get(mediaId);
    return row != null;
}

/**
 * Features a track from the creator's own library. The caller checked CREATE_NOTIFICATIONS (and wrote the banner
 * file under `options.id` first, so a row never exists half-made); this checks the library and keeps the file
 * alive (FEATURED_LIBRARY_HOLDER entry) before the row exists. Rows are never changed afterwards.
 */
export async function createFeatured(creatorId: string, mediaId: string, title: string, options: { id?: string, banner?: string | null } = {}): Promise<FeaturedRow> {
    const entry = await findLibraryEntry(creatorId, mediaId);
    if (!entry) {
        throw createError({ statusCode: 404, statusMessage: "Track not found in your library" });
    }

    // idempotent per (holder, media): featuring the same song twice keeps one holder entry
    const held = await findLibraryEntry(FEATURED_LIBRARY_HOLDER, mediaId);
    if (!held) await addLibraryEntry(FEATURED_LIBRARY_HOLDER, mediaId, entry.filePath);

    const row: FeaturedRow = {
        id: options.id ?? randomUUID(),
        mediaId,
        createdBy: creatorId,
        title,
        banner: options.banner ?? null,
        createdAt: Date.now()
    };
    await getLibrariesDb().prepare(`
        INSERT INTO featured_tracks (id, mediaId, createdBy, title, banner, createdAt)
        VALUES (:id, :mediaId, :createdBy, :title, :banner, :createdAt)
    `).run({ ...row });
    return row;
}

async function suggesters(ids: string[]): Promise<Map<string, FeaturedSuggester>> {
    const unique = [...new Set(ids.filter((id) => id !== FEATURED_DELETED_CREATOR))];
    if (unique.length === 0) return new Map();
    const rows = await getLibrariesDb().prepare(
        `SELECT id, username, displayName, avatar FROM users WHERE id IN (${unique.map(() => "?").join(", ")})`
    ).all<FeaturedSuggester>(...unique);
    return new Map(rows.map((row) => [row.id, { id: row.id, username: row.username, displayName: row.displayName ?? null, avatar: row.avatar ?? null }]));
}

async function mediaRows(ids: string[]): Promise<Map<string, MediaRow>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await getLibrariesDb().prepare(
        `SELECT * FROM media WHERE id IN (${unique.map(() => "?").join(", ")})`
    ).all<MediaRow>(...unique);
    return new Map(rows.map((row) => [row.id, row]));
}

/** What the viewer can do with the song: already theirs (and which copy), requested, requestable. */
async function viewerState(viewerId: string, media: MediaRow): Promise<Pick<FeaturedTrack, "inLibrary" | "libraryId" | "requested" | "requestable">> {
    const requestable = media.source !== "manual";
    const own = await findLibraryEntry(viewerId, media.id);
    if (own) return { inLibrary: true, libraryId: media.id, requested: false, requestable };

    const owned = await findOwnedMediaByIdentity(viewerId, buildIdentity({
        mbids: requestable ? [media.musicbrainzId] : [],
        isrcs: await getMediaIsrcs(media.id),
        title: media.title,
        artistMbid: media.artistMbid,
        artistName: media.artistName,
        duration: media.duration
    }));
    if (owned) return { inLibrary: true, libraryId: owned.media.id, requested: false, requestable };

    const requested = requestable ? await hasActiveRequest(viewerId, [media.musicbrainzId]) : false;
    return { inLibrary: false, libraryId: null, requested, requestable };
}

async function toFeaturedTrack(row: FeaturedRow, viewerId: string, media: MediaRow, people: Map<string, FeaturedSuggester>): Promise<FeaturedTrack> {
    return {
        id: row.id,
        title: row.title,
        banner: row.banner,
        createdAt: row.createdAt,
        suggestedBy: people.get(row.createdBy) ?? null,
        media,
        ...(await viewerState(viewerId, media))
    };
}

/** the current featured track for `viewerId`, or null when nothing was ever featured (or its file is gone) */
export async function getCurrentFeatured(viewerId: string): Promise<FeaturedTrack | null> {
    const row = await getCurrentFeaturedRow();
    if (!row) return null;
    const [media, people] = await Promise.all([mediaRows([row.mediaId]), suggesters([row.createdBy])]);
    const track = media.get(row.mediaId);
    if (!track) return null;
    return toFeaturedTrack(row, viewerId, track, people);
}

/** one entry of the Featured Tracks playlist */
export interface FeaturedEntry {
    /** 0-based, newest feature first */
    position: number,
    featuredId: string,
    featuredAt: number,
    title: string,
    suggestedBy: FeaturedSuggester | null,
    media: MediaRow,
    inLibrary: boolean
}

/**
 * The Featured Tracks playlist: every featured song, newest first, each once (a song featured again moves to
 * the top, at the date of its latest feature). Read-only: it is built from featured_tracks on every read.
 */
export async function getFeaturedPlaylist(viewerId: string, limit: number, offset: number): Promise<{ entries: FeaturedEntry[], total: number, duration: number }> {
    const db = getLibrariesDb();
    const { count, seconds } = await db.prepare(`
        SELECT COUNT(*) AS count, COALESCE(SUM(m.duration), 0) AS seconds
        FROM media m WHERE m.id IN (SELECT mediaId FROM featured_tracks)
    `).get<{ count: number | string, seconds: number | string }>() ?? { count: 0, seconds: 0 };

    const rows = await db.prepare(`
        SELECT ft.* FROM featured_tracks ft
        JOIN media m ON m.id = ft.mediaId
        WHERE NOT EXISTS (
            SELECT 1 FROM featured_tracks newer
            WHERE newer.mediaId = ft.mediaId AND (newer.createdAt > ft.createdAt OR (newer.createdAt = ft.createdAt AND newer.id > ft.id))
        )
        ORDER BY ft.createdAt DESC, ft.id DESC
        LIMIT ${sqlInt(limit)} OFFSET ${sqlInt(offset)}
    `).all<FeaturedRow>();

    const [media, people] = await Promise.all([mediaRows(rows.map((r) => r.mediaId)), suggesters(rows.map((r) => r.createdBy))]);
    const owned = rows.length === 0 ? new Set<string>() : new Set((await db.prepare(`
        SELECT mediaId FROM library_entries WHERE userId = ? AND mediaId IN (${rows.map(() => "?").join(", ")})
    `).all<{ mediaId: string }>(viewerId, ...rows.map((r) => r.mediaId))).map((r) => r.mediaId));

    const entries: FeaturedEntry[] = [];
    rows.forEach((raw, i) => {
        const row = rowToFeatured(raw);
        const track = media.get(row.mediaId);
        if (!track) return;
        entries.push({
            position: offset + i,
            featuredId: row.id,
            featuredAt: row.createdAt,
            title: row.title,
            suggestedBy: people.get(row.createdBy) ?? null,
            media: track,
            inLibrary: owned.has(row.mediaId)
        });
    });
    return { entries, total: Number(count), duration: Math.round(Number(seconds)) };
}

/** up to four covers for the playlist's card (newest features first) */
export async function getFeaturedPlaylistCovers(): Promise<{ trackCount: number, mediaIds: string[] }> {
    const db = getLibrariesDb();
    const rows = await db.prepare(`
        SELECT ft.mediaId, MAX(ft.createdAt) AS latest FROM featured_tracks ft JOIN media m ON m.id = ft.mediaId
        GROUP BY ft.mediaId ORDER BY latest DESC LIMIT 4
    `).all<{ mediaId: string }>();
    const { count } = await db.prepare(`
        SELECT COUNT(DISTINCT ft.mediaId) AS count FROM featured_tracks ft JOIN media m ON m.id = ft.mediaId
    `).get<{ count: number | string }>() ?? { count: 0 };
    return { trackCount: Number(count), mediaIds: rows.map((r) => r.mediaId) };
}

/** a copy's file path for a featured media row (the holder entry, else any owner's) */
export async function featuredFilePath(mediaId: string): Promise<string | null> {
    const entry = await findLibraryEntry(FEATURED_LIBRARY_HOLDER, mediaId) ?? await findAnyLibraryEntryForMedia(mediaId);
    return entry?.filePath ?? null;
}

// ---------------------------------------------------------------------------------------------------------
// per-account notification settings (Settings -> Notifications), synced across every device of the account
// ---------------------------------------------------------------------------------------------------------

export interface NotificationSettings {
    /** a push + inbox entry when someone features a track (on by default) */
    featured: boolean
}

export async function getNotificationSettings(userId: string): Promise<NotificationSettings> {
    const row = await getLibrariesDb().prepare(`SELECT featured FROM user_notification_settings WHERE userId = ?`).get<{ featured: number }>(userId);
    return { featured: row ? Number(row.featured) === 1 : true };
}

export async function setNotificationSettings(userId: string, changes: Partial<NotificationSettings>): Promise<NotificationSettings> {
    const current = await getNotificationSettings(userId);
    const next: NotificationSettings = { featured: changes.featured ?? current.featured };
    await getLibrariesDb().prepare(`
        INSERT INTO user_notification_settings (userId, featured) VALUES (:userId, :featured)
        ON DUPLICATE KEY UPDATE featured = VALUES(featured)
    `).run({ userId, featured: next.featured ? 1 : 0 });
    return next;
}

/** everyone who hears about a new featured track: every account but the creator and those who turned it off */
export async function listFeaturedRecipients(creatorId: string): Promise<string[]> {
    const rows = await getLibrariesDb().prepare(`
        SELECT u.id FROM users u
        LEFT JOIN user_notification_settings s ON s.userId = u.id
        WHERE u.id <> ? AND (s.featured IS NULL OR s.featured = 1)
    `).all<{ id: string }>(creatorId);
    return rows.map((r) => r.id);
}

// erasure helpers (GDPR art. 17)
export async function deleteNotificationSettings(userId: string): Promise<void> {
    await getLibrariesDb().prepare(`DELETE FROM user_notification_settings WHERE userId = ?`).run(userId);
}

/** the account's features stay (they are everyone's), only who suggested them is forgotten */
export async function anonymizeFeaturedOf(userId: string): Promise<number> {
    const result = await getLibrariesDb().prepare(`UPDATE featured_tracks SET createdBy = ? WHERE createdBy = ?`).run(FEATURED_DELETED_CREATOR, userId);
    return result.changes;
}

/** for the account export: what this person featured (no other viewer's data) */
export async function listFeaturedBy(userId: string): Promise<{ id: string, mediaId: string, title: string, createdAt: number }[]> {
    const rows = await getLibrariesDb().prepare(`SELECT id, mediaId, title, createdAt FROM featured_tracks WHERE createdBy = ? ORDER BY createdAt ASC`).all<FeaturedRow>(userId);
    return rows.map((r) => ({ id: r.id, mediaId: r.mediaId, title: r.title, createdAt: Number(r.createdAt) }));
}
