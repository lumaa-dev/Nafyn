// per-user music library: shared `media` metadata rows + shared audio file on disk, `library_entries` only grants per-user access
import { randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { rm, rmdir } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { getLibrariesDb, withTransaction, sqlInt } from "./db";
import { deleteMediaCover } from "../utils/mediaCover";
import { isSameSongByMetadata, type RecordingIdentity } from "../utils/mediaIdentity";
import { sanitizePathSegment } from "../utils/pathSegment";
import { ensureDirSync } from "../utils/ensureDir";
import { moveFile } from "../utils/moveFile";
import { likePattern, searchWords, type LibraryListOptions, type LibrarySort } from "../utils/libraryList";

export interface MediaRow {
    id: string,
    musicbrainzId: string,
    title: string,
    artistName: string,
    artistMbid: string,
    album: string | null,
    albumId: string
    albumType: "album" | "ep" | null,
    coverArt: string | null,
    releaseDate: number | null,
    duration: number,
    label: string | null,
    fingerprint: string | null,
    amId: string | null,
    fileSize: number | null,
    // 'soulseek' for rows created by the download pipeline, 'manual' for a user-uploaded file
    source: MediaSource,
    // position within its disc (MusicBrainz `track.position`), so a multi-disc album repeats the numbers
    trackNumber: number | null,
    // the disc (MusicBrainz medium position) the track is on; null = unknown, treated as disc 1
    discNumber: number | null,
    // the disc's own title when MusicBrainz has one; null = unnamed, clients show "Disc N"
    discTitle: string | null,
    // 1 when a user uploaded a cover image for this row; it wins over `coverArt` everywhere
    hasCustomCover: number,
    addedAt: number
}

export type MediaSource = "soulseek" | "manual";

export interface AlbumRow {
    id: string,
    mbId: string,
    title: string,
    artistName: string,
    artistMbid: string,
    coverArt: string | null,
    // media ID of one track in the album carrying a user-uploaded cover, if any; clients prefer it over
    // `coverArt` (see GET /api/v1/library/{id}/cover)
    coverMediaId: string | null,
    releaseDate: number | null,
    duration: number,
    trackCount: number,
    // earliest addedAt among the album's tracks - not a MusicBrainz field, but a stable "added to Nafyn"
    // timestamp callers can fall back on (e.g. Subsonic's `created` when there's no real releaseDate)
    // instead of the current time, which would make the album look freshly-changed on every single fetch
    addedAt: number
}

// Not a user: the library entry a featured track gets (core/featured.ts), so its shared file outlives every real
// owner's copy - a featured track can't be removed by anyone. Never listed as an owner, never revocable.
export const FEATURED_LIBRARY_HOLDER = "featured";

export interface LibraryEntry {
    id: string,
    userId: string,
    mediaId: string,
    filePath: string,
    addedAt: number
}

// any existing media row for this MusicBrainz recording, regardless of who owns it, used to skip a redundant download
export async function findMediaByMusicbrainzId(musicbrainzId: string): Promise<MediaRow | null> {
    const row = await getLibrariesDb().prepare(`SELECT * FROM media WHERE musicbrainzId = ? LIMIT 1`).get(musicbrainzId) as MediaRow | undefined;
    return row ?? null;
}

export async function findLibraryEntry(userId: string, mediaId: string): Promise<LibraryEntry | null> {
    const row = await getLibrariesDb().prepare(`SELECT * FROM library_entries WHERE userId = ? AND mediaId = ?`).get(userId, mediaId) as LibraryEntry | undefined;
    return row ?? null;
}

// A track the user may *play*: their own library entry, or - when they don't own it - a copy owned by someone
// else that sits in a playlist they can see (they own it, were invited to it, or it is public), or a featured
// track (core/featured.ts, the Featured Tracks playlist is everyone's). A playlist
// entry references the shared `media` pool directly, so a collaborator can hold tracks they never downloaded;
// without this, every such track 404s on stream/lyrics/cover for them. The returned entry's `userId` is the
// *owner's* when the access came through a playlist - use it for the file, never to grant library rights.
export async function findPlayableEntry(userId: string, mediaId: string): Promise<LibraryEntry | null> {
    const own = await findLibraryEntry(userId, mediaId);
    if (own) return own;

    const row = await getLibrariesDb().prepare(`
        SELECT le.* FROM library_entries le
        WHERE le.mediaId = :mediaId AND (EXISTS (
            SELECT 1 FROM playlist_entries pe
            JOIN playlists p ON p.id = pe.playlistId
            LEFT JOIN playlist_members pm ON pm.playlistId = p.id AND pm.userId = :userId
            WHERE pe.mediaId = :mediaId
              AND (p.ownerId = :userId OR pm.id IS NOT NULL OR p.privacy = 'public')
        ) OR EXISTS (
            SELECT 1 FROM featured_tracks ft WHERE ft.mediaId = :mediaId
        ))
        ORDER BY le.addedAt ASC
        LIMIT 1
    `).get({ mediaId, userId }) as LibraryEntry | undefined;
    return row ?? null;
}

/**
 * findPlayableEntry for many tracks: the ones among `mediaIds` that `userId` may play.
 *
 * SECURITY: this is what may be put in a playlist. An entry makes its track playable for everybody who can see the
 * playlist, its owner first, so accepting any existing id let an account add somebody else's private track to a
 * playlist of its own and stream it from there.
 */
export async function playableMediaIds(userId: string, mediaIds: string[]): Promise<Set<string>> {
    const playable = new Set<string>();
    const unique = [...new Set(mediaIds)];
    const CHUNK = 500;
    for (let i = 0; i < unique.length; i += CHUNK) {
        const chunk = unique.slice(i, i + CHUNK);
        const rows = await getLibrariesDb().prepare(`
            SELECT DISTINCT le.mediaId FROM library_entries le
            WHERE le.mediaId IN (${chunk.map(() => "?").join(", ")}) AND (le.userId = ? OR EXISTS (
                SELECT 1 FROM playlist_entries pe
                JOIN playlists p ON p.id = pe.playlistId
                LEFT JOIN playlist_members pm ON pm.playlistId = p.id AND pm.userId = ?
                WHERE pe.mediaId = le.mediaId
                  AND (p.ownerId = ? OR pm.id IS NOT NULL OR p.privacy = 'public')
            ) OR EXISTS (
                SELECT 1 FROM featured_tracks ft WHERE ft.mediaId = le.mediaId
            ))
        `).all(...chunk, userId, userId, userId) as { mediaId: string }[];
        for (const row of rows) playable.add(row.mediaId);
    }
    return playable;
}

// true when some user other than `userId` also has this media row in their library
export async function isMediaSharedWithOthers(userId: string, mediaId: string): Promise<boolean> {
    const row = await getLibrariesDb()
        .prepare(`SELECT 1 FROM library_entries WHERE mediaId = ? AND userId <> ? LIMIT 1`)
        .get(mediaId, userId);
    return !!row;
}

// one existing owner's entry for a given media row, used as the copy source
export async function findAnyLibraryEntryForMedia(mediaId: string): Promise<LibraryEntry | null> {
    const row = await getLibrariesDb().prepare(`SELECT * FROM library_entries WHERE mediaId = ? LIMIT 1`).get(mediaId) as LibraryEntry | undefined;
    return row ?? null;
}

// findAnyLibraryEntryForMedia for many rows at once: mediaId -> one owner's file path, a single query per chunk
// instead of one per row (a 1000-song playlist was 1000 round trips)
export async function findAnyFilePathsForMedia(mediaIds: string[]): Promise<Map<string, string>> {
    const paths = new Map<string, string>();
    const unique = [...new Set(mediaIds)];
    const CHUNK = 500;
    for (let i = 0; i < unique.length; i += CHUNK) {
        const chunk = unique.slice(i, i + CHUNK);
        const rows = await getLibrariesDb().prepare(`
            SELECT mediaId, MIN(filePath) AS filePath FROM library_entries
            WHERE mediaId IN (${chunk.map(() => "?").join(", ")})
            GROUP BY mediaId
        `).all(...chunk) as { mediaId: string, filePath: string }[];
        for (const row of rows) paths.set(row.mediaId, row.filePath);
    }
    return paths;
}

export async function insertMedia(media: Omit<MediaRow, "id" | "addedAt" | "source" | "trackNumber" | "discNumber" | "discTitle" | "hasCustomCover"> & Partial<Pick<MediaRow, "id" | "source" | "trackNumber" | "discNumber" | "discTitle" | "hasCustomCover">>): Promise<MediaRow> {
    const row: MediaRow = {
        id: media.id ?? randomUUID(),
        musicbrainzId: media.musicbrainzId,
        title: media.title,
        artistName: media.artistName,
        artistMbid: media.artistMbid,
        album: media.album,
        albumId: media.albumId,
        albumType: media.albumType,
        coverArt: media.coverArt,
        releaseDate: media.releaseDate,
        duration: media.duration,
        label: media.label,
        fingerprint: media.fingerprint,
        amId: media.amId,
        fileSize: media.fileSize,
        source: media.source ?? "soulseek",
        trackNumber: media.trackNumber ?? null,
        discNumber: media.discNumber ?? null,
        discTitle: media.discTitle ?? null,
        hasCustomCover: media.hasCustomCover ?? 0,
        addedAt: Date.now()
    };

    await getLibrariesDb().prepare(`
        INSERT INTO media (id, musicbrainzId, title, artistName, artistMbid, album, albumId, albumType, coverArt, releaseDate, duration, label, fingerprint, amId, fileSize, source, trackNumber, discNumber, discTitle, hasCustomCover, addedAt)
        VALUES (:id, :musicbrainzId, :title, :artistName, :artistMbid, :album, :albumId, :albumType, :coverArt, :releaseDate, :duration, :label, :fingerprint, :amId, :fileSize, :source, :trackNumber, :discNumber, :discTitle, :hasCustomCover, :addedAt)
    `).run(row);

    return row;
}

// idempotent: a user holds a media row at most once (uq_library_user_media), so granting it again - two
// requests racing for the same song - hands back the entry that already exists instead of failing. Callers
// that wrote a file of their own compare `filePath` to know whether theirs is now unreferenced.
export async function addLibraryEntry(userId: string, mediaId: string, filePath: string): Promise<LibraryEntry> {
    const entry: LibraryEntry = {
        id: randomUUID(),
        userId,
        mediaId,
        filePath,
        addedAt: Date.now()
    };

    // ON DUPLICATE KEY rather than INSERT IGNORE: IGNORE would also swallow a foreign-key violation. Read back
    // instead of trusting affectedRows, which mysql2's default FOUND_ROWS flag makes 1 for a no-op update too.
    await getLibrariesDb().prepare(`
        INSERT INTO library_entries (id, userId, mediaId, filePath, addedAt)
        VALUES (:id, :userId, :mediaId, :filePath, :addedAt)
        ON DUPLICATE KEY UPDATE id = id
    `).run(entry);

    return await findLibraryEntry(userId, mediaId) ?? entry;
}

// `?, ?, ?` for an IN (...) list - mysql2's execute() binds one value per placeholder, never an array
function placeholders(count: number): string {
    return Array.from({ length: count }, () => "?").join(", ");
}

// records every MBID / ISRC this media row is also known by (see utils/mediaIdentity.ts), so a later request
// naming the song differently - a merged-away MBID, an unmerged duplicate recording - still finds it
export async function addMediaIdentifiers(mediaId: string, identity: Pick<RecordingIdentity, "mbids" | "isrcs">): Promise<void> {
    const db = getLibrariesDb();
    const rows: [string, string][] = [
        ...identity.mbids.map((value): [string, string] => ["mbid", value]),
        ...identity.isrcs.map((value): [string, string] => ["isrc", value])
    ];
    for (const [kind, value] of rows) {
        await db.prepare(`
            INSERT INTO media_identifiers (mediaId, kind, value) VALUES (?, ?, ?)
            ON DUPLICATE KEY UPDATE value = value
        `).run(mediaId, kind, value);
    }
}

/** Every ISRC recorded for a media row (sorted, so it is stable as part of a cache key). */
export async function getMediaIsrcs(mediaId: string): Promise<string[]> {
    const rows = await getLibrariesDb()
        .prepare(`SELECT value FROM media_identifiers WHERE mediaId = ? AND kind = 'isrc' ORDER BY value`)
        .all(mediaId) as { value: string }[];
    return rows.map((row) => row.value);
}

// media rows that are this recording by a strong identifier: MBID first (the row's own or a recorded alias),
// then ISRC. `userId` narrows it to rows in that user's library. Never matches by title - that is only ever
// good enough for "you already have this", not for handing someone another user's file.
async function findMediaByStrongIdentity(identity: RecordingIdentity, userId?: string): Promise<{ media: MediaRow, strength: "mbid" | "isrc" }[]> {
    const db = getLibrariesDb();
    const owner = userId ? `JOIN library_entries le ON le.mediaId = media.id AND le.userId = ?` : "";
    const ownerParams = userId ? [userId] : [];
    const found: { media: MediaRow, strength: "mbid" | "isrc" }[] = [];
    const seen = new Set<string>();

    if (identity.mbids.length > 0) {
        const list = placeholders(identity.mbids.length);
        const rows = await db.prepare(`
            SELECT DISTINCT media.* FROM media ${owner}
            WHERE media.musicbrainzId IN (${list})
               OR media.id IN (SELECT mediaId FROM media_identifiers WHERE kind = 'mbid' AND value IN (${list}))
        `).all(...ownerParams, ...identity.mbids, ...identity.mbids) as MediaRow[];
        for (const media of rows) {
            if (seen.has(media.id)) continue;
            seen.add(media.id);
            found.push({ media, strength: "mbid" });
        }
    }

    if (identity.isrcs.length > 0) {
        const rows = await db.prepare(`
            SELECT DISTINCT media.* FROM media ${owner}
            WHERE media.id IN (SELECT mediaId FROM media_identifiers WHERE kind = 'isrc' AND value IN (${placeholders(identity.isrcs.length)}))
        `).all(...ownerParams, ...identity.isrcs) as MediaRow[];
        for (const media of rows) {
            if (seen.has(media.id)) continue;
            seen.add(media.id);
            found.push({ media, strength: "isrc" });
        }
    }

    return found;
}

// every media row on the instance that is this recording by MBID or ISRC, whoever owns it - the download
// pipeline's "already downloaded by someone, just share it" source
export async function findMediaByIdentity(identity: RecordingIdentity): Promise<MediaRow[]> {
    return (await findMediaByStrongIdentity(identity)).map(({ media }) => media);
}

/**
 * The media row through which `userId` already has this song, or null. The one check behind "you can't
 * request what you already have" - request creation, the download pipeline and the album/track pages all go
 * through it, so they can never disagree.
 *
 * `strength` says how it matched: by MBID, by ISRC, or (the requester's own library only) by title + artist +
 * duration, which is what catches a song whose every identifier changed and a manually imported file.
 */
export async function findOwnedMediaByIdentity(userId: string, identity: RecordingIdentity): Promise<{ media: MediaRow, strength: "mbid" | "isrc" | "metadata" } | null> {
    const strong = await findMediaByStrongIdentity(identity, userId);
    if (strong[0]) return strong[0];

    // narrowed in SQL by artist or exact title (the collation already folds case and most accents), then
    // compared properly in isSameSongByMetadata - punctuation, diacritics, artist MBID, duration
    const candidates = await getLibrariesDb().prepare(`
        SELECT media.* FROM library_entries le
        JOIN media ON media.id = le.mediaId
        WHERE le.userId = ? AND (media.artistMbid = ? OR media.artistName = ? OR media.title = ?)
    `).all(userId, identity.artistMbid, identity.artistName, identity.title) as MediaRow[];

    const media = candidates.find((row) => isSameSongByMetadata(identity, row));
    return media ? { media, strength: "metadata" } : null;
}

// true if any of the user's library entries belong to this albumId (release-group MBID)
export async function userOwnsAlbum(userId: string, albumId: string): Promise<boolean> {
    const row = await getLibrariesDb().prepare(`
        SELECT 1 FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ? AND media.albumId = ?
        LIMIT 1
    `).get(userId, albumId);
    return !!row;
}

// every word of the search has to appear in the track's title, artist or album
function trackSearchClause(options: LibraryListOptions | undefined, params: unknown[]): string {
    let clause = "";
    if (options?.notInPlaylist) {
        clause += ` AND NOT EXISTS (SELECT 1 FROM playlist_entries pe WHERE pe.playlistId = ? AND pe.mediaId = media.id)`;
        params.push(options.notInPlaylist);
    }
    for (const word of searchWords(options?.query)) {
        clause += ` AND (media.title LIKE ? OR media.artistName LIKE ? OR media.album LIKE ?)`;
        const pattern = likePattern(word);
        params.push(pattern, pattern, pattern);
    }
    return clause;
}

// the final `media.id` is the tiebreaker: none of these keys is unique (rows added in the same batch share an
// addedAt, an artist has many tracks), so without it repeated LIMIT/OFFSET calls - e.g. a Subsonic client
// re-syncing - can return overlapping/duplicate pages instead of a stable partition
const TRACK_ORDER: Record<LibrarySort, string> = {
    added: `media.addedAt DESC, media.id ASC`,
    title: `media.title ASC, media.artistName ASC, media.id ASC`,
    artist: `media.artistName ASC, media.album ASC, COALESCE(media.discNumber, 1) ASC, media.trackNumber ASC, media.title ASC, media.id ASC`,
    // newest first, tracks without a date last
    released: `media.releaseDate IS NULL ASC, media.releaseDate DESC, media.addedAt DESC, media.id ASC`
};

export async function getMediaOfUser(userId: string, limit?: number, offset?: number, options?: LibraryListOptions): Promise<MediaRow[]> {
    const params: unknown[] = [userId];
    let sql = `
        SELECT media.*
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ?${trackSearchClause(options, params)}
        ORDER BY ${TRACK_ORDER[options?.sort ?? "added"]}
    `;
    if (limit !== undefined) {
        sql += ` LIMIT ${sqlInt(limit)} OFFSET ${sqlInt(offset ?? 0)}`;
    }
    return await getLibrariesDb().prepare(sql).all(...params) as MediaRow[];
}

export async function countMediaOfUser(userId: string, options?: LibraryListOptions): Promise<number> {
    const params: unknown[] = [userId];
    const row = await getLibrariesDb().prepare(`
        SELECT COUNT(*) AS count
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ?${trackSearchClause(options, params)}
    `).get(...params) as { count: number };
    return Number(row.count);
}

const ALBUM_FROM_WHERE = `
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ? AND media.album IS NOT NULL AND media.albumId IS NOT NULL AND media.albumId != 'unknown-album'`;

// a search runs on the finished groups (HAVING), not on their rows: a WHERE would drop the tracks that did not
// match and the album would come back with a short track count and duration. Every word has to be in the
// album's title or in the artist of at least one of its tracks.
function albumSearchHaving(options: LibraryListOptions | undefined, params: unknown[]): string {
    const words = searchWords(options?.query);
    if (words.length === 0) return "";

    const conditions = words.map((word) => {
        const pattern = likePattern(word);
        params.push(pattern, pattern);
        return `(MIN(media.album) LIKE ? OR SUM(media.artistName LIKE ?) > 0)`;
    });
    return `HAVING ${conditions.join(" AND ")}`;
}

const ALBUM_ORDER: Record<LibrarySort, string> = {
    added: `MAX(media.addedAt) DESC, media.albumId ASC`,
    title: `MIN(media.album) ASC, media.albumId ASC`,
    artist: `MIN(media.artistName) ASC, MIN(media.album) ASC, media.albumId ASC`,
    released: `MIN(media.releaseDate) IS NULL ASC, MIN(media.releaseDate) DESC, MAX(media.addedAt) DESC, media.albumId ASC`
};

// one AlbumRow per distinct albumId (release-group MBID) owned by the user, aggregated from their media rows;
// grouping must key off albumId (not the display title) since SQLite returns an arbitrary row's value for any
// selected column that isn't in GROUP BY or wrapped in an aggregate, which made `id`/`mbId` nondeterministic
export async function getAlbumsOfUser(userId: string, limit?: number, offset?: number, options?: LibraryListOptions): Promise<AlbumRow[]> {
    const params: unknown[] = [userId];
    let sql = `
        SELECT
            media.albumId AS id,
            MIN(media.musicbrainzId) AS mbId,
            MIN(media.album) AS title,
            MIN(media.artistName) AS artistName,
            MIN(media.artistMbid) AS artistMbid,
            MIN(media.coverArt) AS coverArt,
            MIN(CASE WHEN media.hasCustomCover = 1 THEN media.id END) AS coverMediaId,
            MIN(media.releaseDate) AS releaseDate,
            SUM(media.duration) AS duration,
            COUNT(*) AS trackCount,
            MIN(media.addedAt) AS addedAt
        ${ALBUM_FROM_WHERE}
        GROUP BY media.albumId
        ${albumSearchHaving(options, params)}
        ORDER BY ${ALBUM_ORDER[options?.sort ?? "added"]}
    `;
    if (limit !== undefined) {
        sql += ` LIMIT ${sqlInt(limit)} OFFSET ${sqlInt(offset ?? 0)}`;
    }

    const rows = await getLibrariesDb().prepare(sql).all(...params) as (AlbumRow & { duration: string | number })[];
    // see getTotalMediaSize: mysql2 returns SUM() as a string
    return rows.map((row) => ({ ...row, duration: Number(row.duration) }));
}

export async function countAlbumsOfUser(userId: string, options?: LibraryListOptions): Promise<number> {
    const params: unknown[] = [userId];
    const row = await getLibrariesDb().prepare(`
        SELECT COUNT(*) AS count FROM (
            SELECT media.albumId
            ${ALBUM_FROM_WHERE}
            GROUP BY media.albumId
            ${albumSearchHaving(options, params)}
        ) AS matching_albums
    `).get(...params) as { count: number };
    return Number(row.count);
}

// single AlbumRow for one albumId, scoped to what the user owns - used by the Subsonic layer's getAlbum
export async function getAlbumOfUser(userId: string, albumId: string): Promise<AlbumRow | null> {
    const row = await getLibrariesDb().prepare(`
        SELECT
            media.albumId AS id,
            MIN(media.musicbrainzId) AS mbId,
            MIN(media.album) AS title,
            MIN(media.artistName) AS artistName,
            MIN(media.artistMbid) AS artistMbid,
            MIN(media.coverArt) AS coverArt,
            MIN(CASE WHEN media.hasCustomCover = 1 THEN media.id END) AS coverMediaId,
            MIN(media.releaseDate) AS releaseDate,
            SUM(media.duration) AS duration,
            COUNT(*) AS trackCount,
            MIN(media.addedAt) AS addedAt
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ? AND media.albumId = ?
        GROUP BY media.albumId
    `).get(userId, albumId) as (AlbumRow & { duration: string | number }) | undefined;
    return row ? { ...row, duration: Number(row.duration) } : null;
}

// a MediaRow plus the caller's own filePath for it - filePath lives on library_entries (per-owner), not
// media (shared pool), and the Subsonic layer needs it for content-type/size/streaming
export type SubsonicSong = MediaRow & { filePath: string };

// every owned track from one album, for the Subsonic layer's getAlbum and the library album view - ordered
// by disc, then trackNumber when known, falling back to title for rows without one (manual imports, older
// downloads). A row with no disc is on disc 1.
export async function getAlbumSongsOfUser(userId: string, albumId: string): Promise<SubsonicSong[]> {
    return await getLibrariesDb().prepare(`
        SELECT media.*, library_entries.filePath AS filePath
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ? AND media.albumId = ?
        ORDER BY COALESCE(media.discNumber, 1) ASC, media.trackNumber IS NULL, media.trackNumber ASC, media.title ASC, media.id ASC
    `).all(userId, albumId) as SubsonicSong[];
}

// single owned track by media ID, for the Subsonic layer's getSong/stream/download
export async function getSongOfUser(userId: string, mediaId: string): Promise<SubsonicSong | null> {
    const row = await getLibrariesDb().prepare(`
        SELECT media.*, library_entries.filePath AS filePath
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ? AND media.id = ?
    `).get(userId, mediaId) as SubsonicSong | undefined;
    return row ?? null;
}

// like getSongOfUser, but also a song the user does not own that sits in a playlist they can see
// (see findPlayableEntry): what a Subsonic client may stream, describe and fetch the cover of
export async function getPlayableSongOfUser(userId: string, mediaId: string): Promise<SubsonicSong | null> {
    const own = await getSongOfUser(userId, mediaId);
    if (own) return own;

    const shared = await findPlayableEntry(userId, mediaId);
    const media = shared ? await getMediaId(mediaId) : undefined;
    return shared && media ? { ...media, filePath: shared.filePath } : null;
}

export interface ArtistRow {
    id: string,
    name: string,
    albumCount: number
}

// one ArtistRow per distinct artist owned by the user - grouped by artistMbid where known, falling back to
// the display name for tracks with no MusicBrainz artist credit, so those still collect under one entry
export async function getArtistsOfUser(userId: string): Promise<ArtistRow[]> {
    return await getLibrariesDb().prepare(`
        SELECT
            COALESCE(media.artistMbid, media.artistName) AS id,
            MIN(media.artistName) AS name,
            COUNT(DISTINCT media.albumId) AS albumCount
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ?
        GROUP BY COALESCE(media.artistMbid, media.artistName)
        ORDER BY name ASC
    `).all(userId) as ArtistRow[];
}

// tracks of the user's own library (never a shared playlist's) they have not played once, at most `limit`: a random
// pick that stays the same for the whole `day`, so the section doesn't change at every visit. Only an account that
// keeps its listening history can be told what it never played: callers check that first.
export async function getNeverPlayedOfUser(userId: string, limit: number, day: string): Promise<MediaRow[]> {
    // the monthly rows outlive the raw events (pruned after three years); the events have what was played since the
    // last roll-up
    return await getLibrariesDb().prepare(`
        SELECT media.*
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = :userId
          AND NOT EXISTS (SELECT 1 FROM play_events WHERE play_events.user_id = :userId AND play_events.track_id = media.id)
          AND NOT EXISTS (
              SELECT 1 FROM user_entity_stats_monthly AS stats
              WHERE stats.user_id = :userId AND stats.entity_type = 'track' AND stats.entity_id = media.id
          )
          AND NOT EXISTS (
              SELECT 1 FROM recently_played
              WHERE recently_played.userId = :userId AND recently_played.type = 'track' AND recently_played.refId = media.id
          )
        ORDER BY SHA2(CONCAT(media.id, :day), 256), media.id
        LIMIT ${sqlInt(limit)}
    `).all({ userId, day }) as MediaRow[];
}

// single ArtistRow (see getArtistsOfUser for the id scheme), scoped to what the user owns
export async function getArtistOfUser(userId: string, artistId: string): Promise<ArtistRow | null> {
    const row = await getLibrariesDb().prepare(`
        SELECT
            COALESCE(media.artistMbid, media.artistName) AS id,
            MIN(media.artistName) AS name,
            COUNT(DISTINCT media.albumId) AS albumCount
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ? AND COALESCE(media.artistMbid, media.artistName) = ?
        GROUP BY COALESCE(media.artistMbid, media.artistName)
    `).get(userId, artistId) as ArtistRow | undefined;
    return row ?? null;
}

// albums by one artist (see getArtistsOfUser for the id scheme), scoped to what the user owns
export async function getArtistAlbumsOfUser(userId: string, artistId: string): Promise<AlbumRow[]> {
    const rows = await getLibrariesDb().prepare(`
        SELECT
            media.albumId AS id,
            MIN(media.musicbrainzId) AS mbId,
            MIN(media.album) AS title,
            MIN(media.artistName) AS artistName,
            MIN(media.artistMbid) AS artistMbid,
            MIN(media.coverArt) AS coverArt,
            MIN(CASE WHEN media.hasCustomCover = 1 THEN media.id END) AS coverMediaId,
            MIN(media.releaseDate) AS releaseDate,
            SUM(media.duration) AS duration,
            COUNT(*) AS trackCount,
            MIN(media.addedAt) AS addedAt
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ? AND COALESCE(media.artistMbid, media.artistName) = ?
          AND media.album IS NOT NULL AND media.albumId IS NOT NULL AND media.albumId != 'unknown-album'
        GROUP BY media.albumId
        ORDER BY MIN(media.releaseDate) ASC
    `).all(userId, artistId) as (AlbumRow & { duration: string | number })[];
    return rows.map((row) => ({ ...row, duration: Number(row.duration) }));
}

export type AlbumListSort = "newest" | "alphabeticalByName" | "alphabeticalByArtist" | "random";

// paged album listing for the Subsonic layer's getAlbumList2 - "frequent"/"recent"/"starred" etc. from the
// real protocol aren't tracked by Nafyn (no per-album play counts or starring yet), so callers requesting an
// unsupported sort fall back to "newest" rather than erroring
export async function getAlbumListOfUser(userId: string, sort: AlbumListSort, limit: number, offset: number): Promise<AlbumRow[]> {
    // every mode but "random" gets an albumId tiebreaker - without one, ties (e.g. many albums added in the
    // same download batch share one addedAt) sort arbitrarily against each other, so repeated LIMIT/OFFSET
    // calls (a Subsonic client re-syncing via getAlbumList2) can return overlapping pages: the same album
    // shows up twice, another gets skipped. "random" is deliberately different on every call, so it's exempt.
    const orderBy = sort === "alphabeticalByName" ? "MIN(media.album) ASC, media.albumId ASC"
        : sort === "alphabeticalByArtist" ? "MIN(media.artistName) ASC, media.albumId ASC"
        : sort === "random" ? "RAND()"
        : "MAX(media.addedAt) DESC, media.albumId ASC";

    const rows = await getLibrariesDb().prepare(`
        SELECT
            media.albumId AS id,
            MIN(media.musicbrainzId) AS mbId,
            MIN(media.album) AS title,
            MIN(media.artistName) AS artistName,
            MIN(media.artistMbid) AS artistMbid,
            MIN(media.coverArt) AS coverArt,
            MIN(CASE WHEN media.hasCustomCover = 1 THEN media.id END) AS coverMediaId,
            MIN(media.releaseDate) AS releaseDate,
            SUM(media.duration) AS duration,
            COUNT(*) AS trackCount,
            MIN(media.addedAt) AS addedAt
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ? AND media.album IS NOT NULL AND media.albumId IS NOT NULL AND media.albumId != 'unknown-album'
        GROUP BY media.albumId
        ORDER BY ${orderBy}
        LIMIT ${sqlInt(limit)} OFFSET ${sqlInt(offset)}
    `).all(userId) as (AlbumRow & { duration: string | number })[];
    return rows.map((row) => ({ ...row, duration: Number(row.duration) }));
}

export interface LibrarySearchResults {
    artists: ArtistRow[],
    albums: AlbumRow[],
    songs: SubsonicSong[]
}

// Subsonic search3: a simple substring match across the user's own library, not a MusicBrainz lookup -
// search here means "find something I've already downloaded", same as the in-app library search
export async function searchLibraryOfUser(userId: string, query: string, artistCount: number, albumCount: number, songCount: number): Promise<LibrarySearchResults> {
    const db = getLibrariesDb();
    // `query` reaches here already escaped for LIKE (see escapeLike in server/utils/ids.ts) so a search for
    // "%" matches a literal percent sign instead of every row in the table. The explicit ESCAPE '!' (see
    // escapeLike) makes that escaping hold regardless of the server's NO_BACKSLASH_ESCAPES sql_mode. It used to
    // be `ESCAPE '\\'`, which reaches MySQL as `'\'` - an unterminated string, so every search3 was an HTTP 500.
    const like = `%${query}%`;

    const artists = await db.prepare(`
        SELECT
            COALESCE(media.artistMbid, media.artistName) AS id,
            MIN(media.artistName) AS name,
            COUNT(DISTINCT media.albumId) AS albumCount
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ? AND media.artistName LIKE ? ESCAPE '!'
        GROUP BY COALESCE(media.artistMbid, media.artistName)
        ORDER BY name ASC, id ASC
        LIMIT ${sqlInt(artistCount)}
    `).all(userId, like) as ArtistRow[];

    const albumRows = await db.prepare(`
        SELECT
            media.albumId AS id,
            MIN(media.musicbrainzId) AS mbId,
            MIN(media.album) AS title,
            MIN(media.artistName) AS artistName,
            MIN(media.artistMbid) AS artistMbid,
            MIN(media.coverArt) AS coverArt,
            MIN(CASE WHEN media.hasCustomCover = 1 THEN media.id END) AS coverMediaId,
            MIN(media.releaseDate) AS releaseDate,
            SUM(media.duration) AS duration,
            COUNT(*) AS trackCount,
            MIN(media.addedAt) AS addedAt
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ? AND media.album LIKE ? ESCAPE '!'
          AND media.albumId IS NOT NULL AND media.albumId != 'unknown-album'
        GROUP BY media.albumId
        ORDER BY MIN(media.album) ASC, media.albumId ASC
        LIMIT ${sqlInt(albumCount)}
    `).all(userId, like) as (AlbumRow & { duration: string | number })[];

    const songs = await db.prepare(`
        SELECT media.*, library_entries.filePath AS filePath
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId = ? AND media.title LIKE ? ESCAPE '!'
        ORDER BY media.title ASC, media.id ASC
        LIMIT ${sqlInt(songCount)}
    `).all(userId, like) as SubsonicSong[];

    return {
        artists,
        albums: albumRows.map((row) => ({ ...row, duration: Number(row.duration) })),
        songs
    };
}

// total bytes across every distinct media row (the shared pool, not per-user)
export async function getTotalMediaSize(): Promise<number> {
    // mysql2 returns SUM() as a string (it promotes to DECIMAL/BIGINT to avoid precision loss), so cast explicitly -
    // leaving it as a string here causes silent string concatenation wherever this value is later added to another
    const row = await getLibrariesDb().prepare(`SELECT SUM(fileSize) AS total FROM media`).get() as { total: string | number | null };
    return Number(row.total ?? 0);
}

// bytes and tracks owned per user, summed across their library entries (a shared track counts for each owner)
export async function getStorageByUser(): Promise<{ userId: string, bytes: number, tracks: number }[]> {
    const rows = await getLibrariesDb().prepare(`
        SELECT library_entries.userId AS userId, SUM(media.fileSize) AS bytes, COUNT(*) AS tracks
        FROM library_entries
        JOIN media ON media.id = library_entries.mediaId
        WHERE library_entries.userId <> ?
        GROUP BY library_entries.userId
    `).all(FEATURED_LIBRARY_HOLDER) as { userId: string, bytes: string | number | null, tracks: string | number }[];
    // see getTotalMediaSize: mysql2 returns SUM()/COUNT() as strings, cast before callers accumulate these
    return rows.map((row) => ({ userId: row.userId, bytes: Number(row.bytes ?? 0), tracks: Number(row.tracks) }));
}

// fields a user is allowed to rewrite on a media row through PATCH /api/v1/library/{id}. Everything else on
// the row (id, musicbrainzId, fingerprint, fileSize, source, addedAt) describes what Nafyn actually holds on
// disk rather than what the track *is*, so none of it is editable.
export interface MediaMetadataPatch {
    title?: string,
    artistName?: string,
    artistMbid?: string | null,
    album?: string | null,
    albumId?: string,
    albumType?: "album" | "ep" | null,
    coverArt?: string | null,
    releaseDate?: number | null,
    duration?: number,
    label?: string | null,
    trackNumber?: number | null,
    discNumber?: number | null,
    discTitle?: string | null,
    amId?: string | null
}

const EDITABLE_MEDIA_COLUMNS = [
    "title", "artistName", "artistMbid", "album", "albumId", "albumType",
    "coverArt", "releaseDate", "duration", "label", "trackNumber", "discNumber", "discTitle", "amId"
] as const;

// applies a partial metadata edit. Column names come from the hard-coded list above, never from the
// caller's own keys, so an unexpected body key can't reach the SQL as an identifier.
export async function updateMediaMetadata(mediaId: string, patch: MediaMetadataPatch): Promise<MediaRow | undefined> {
    const columns = EDITABLE_MEDIA_COLUMNS.filter((column) => patch[column] !== undefined);
    if (columns.length === 0) return await getMediaId(mediaId);

    const assignments = columns.map((column) => `${column} = ?`).join(", ");
    const values = columns.map((column) => patch[column] ?? null);

    await getLibrariesDb().prepare(`UPDATE media SET ${assignments} WHERE id = ?`).run(...values, mediaId);
    return await getMediaId(mediaId);
}

export async function setMediaCustomCover(mediaId: string, hasCustomCover: boolean): Promise<void> {
    await getLibrariesDb().prepare(`UPDATE media SET hasCustomCover = ? WHERE id = ?`).run(hasCustomCover ? 1 : 0, mediaId);
}

export async function updateMediaFileSize(mediaId: string, fileSize: number): Promise<void> {
    await getLibrariesDb().prepare(`UPDATE media SET fileSize = ? WHERE id = ?`).run(fileSize, mediaId);
}

const OWNED_BY_JOIN = `JOIN library_entries ON library_entries.mediaId = media.id AND library_entries.userId = ?`;

// every media row plus the userIds that own a library entry for it, for the MANAGE_MUSIC "everyone's library" view
// (`ownedBy` narrows it to what one account has in its library)
export async function getAllMediaWithOwners(limit?: number, offset?: number, ownedBy?: string | null): Promise<(MediaRow & { ownerIds: string[] })[]> {
    let sql = `SELECT media.* FROM media ${ownedBy ? OWNED_BY_JOIN : ""} ORDER BY media.addedAt DESC, media.id ASC`;
    if (limit !== undefined) {
        sql += ` LIMIT ${sqlInt(limit)} OFFSET ${sqlInt(offset ?? 0)}`;
    }

    const media = await getLibrariesDb().prepare(sql).all(...(ownedBy ? [ownedBy] : [])) as MediaRow[];
    if (media.length === 0) return [];

    // only pull ownership for the media rows on this page, not the whole table
    const placeholders = media.map(() => "?").join(", ");
    const entries = await getLibrariesDb().prepare(`
        SELECT userId, mediaId FROM library_entries WHERE mediaId IN (${placeholders}) AND userId <> ?
    `).all(...media.map((m) => m.id), FEATURED_LIBRARY_HOLDER) as { userId: string, mediaId: string }[];

    const ownersByMedia = new Map<string, string[]>();
    for (const entry of entries) {
        const list = ownersByMedia.get(entry.mediaId) ?? [];
        list.push(entry.userId);
        ownersByMedia.set(entry.mediaId, list);
    }

    return media.map((row) => ({ ...row, ownerIds: ownersByMedia.get(row.id) ?? [] }));
}

export async function countAllMedia(ownedBy?: string | null): Promise<number> {
    const row = await getLibrariesDb().prepare(`SELECT COUNT(*) AS count FROM media ${ownedBy ? OWNED_BY_JOIN : ""}`)
        .get(...(ownedBy ? [ownedBy] : [])) as { count: number };
    return Number(row.count);
}

export async function getMediaId(mediaId: string): Promise<MediaRow | undefined> {
    const row = await getLibrariesDb().prepare(`SELECT * FROM media WHERE id = ? LIMIT 1`).get(mediaId) as MediaRow | undefined;
    return row;
}

// which of these media ids exist, in one query
export async function existingMediaIds(mediaIds: string[]): Promise<Set<string>> {
    const unique = [...new Set(mediaIds)];
    if (unique.length === 0) return new Set();
    const rows = await getLibrariesDb().prepare(
        `SELECT id FROM media WHERE id IN (${unique.map(() => "?").join(", ")})`
    ).all(...unique) as { id: string }[];
    return new Set(rows.map((row) => row.id));
}

// grants `userId` access to an already-downloaded song, no file copy needed since all users share the one file on disk
export async function shareMediaWithUser(userId: string, media: MediaRow, sharedFilePath: string): Promise<LibraryEntry> {
    return addLibraryEntry(userId, media.id, sharedFilePath);
}

// music/{album}/{track title}.ext - so the library reads as a normal folder-of-albums when browsed directly
// (e.g. shared back out via slskd). Falls back to the artist name for albumless singles, and disambiguates
// same-named tracks within an album with a " (2)", " (3)", ... suffix instead of overwriting one another.
//
// The returned path is *reserved*: an empty placeholder is created with O_EXCL, which the caller then
// overwrites with the real file (ffmpeg/copyFile both replace it) or removes on failure. A plain
// existsSync() probe left a window where two concurrent imports/downloads of the same album + title were
// handed the same free name, the second write clobbered the first, and two `media` rows ended up pointing
// at one file - so deleting either track deleted the other user's audio too.
export function libraryFilePath(album: string | null, artistName: string, title: string, extension: string): string {
    const albumDir = sanitizePathSegment(album ?? artistName);
    const baseName = sanitizePathSegment(title);
    const musicRoot = resolve(process.cwd(), "music");
    const dir = resolve(musicRoot, albumDir);

    // belt-and-braces behind sanitizePathSegment: the folder must be a direct child of music/
    if (dirname(dir) !== musicRoot) {
        throw createError({ statusCode: 400, statusMessage: "Invalid album or artist name" });
    }

    // not a bare mkdir: a folder that exists but isn't writable (wrong owner, no mode bits) must be repaired or
    // reported by name here, not surface as an anonymous EACCES from the open() below
    ensureDirSync(dir);

    for (let n = 1; ; n++) {
        const candidate = join(dir, n === 1 ? `${baseName}${extension}` : `${baseName} (${n})${extension}`);
        try {
            closeSync(openSync(candidate, "wx", 0o644));
            return candidate;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
    }
}

// Moves a track's file to the folder its (new) album gives it and points every library entry at it. The file is one
// copy shared by all the entries, so it is one move. The folder it leaves is removed when that was the last file
// in it - an album with no tracks left has no reason to keep a folder. Returns the new path (the old one when
// nothing had to move).
export async function relocateMediaFile(mediaId: string): Promise<string | null> {
    const media = await getMediaId(mediaId);
    const entry = await findAnyLibraryEntryForMedia(mediaId);
    if (!media || !entry) return null;

    const oldPath = entry.filePath;
    const newPath = libraryFilePath(media.album, media.artistName, media.title, extname(oldPath));

    // the placeholder libraryFilePath() reserved is not needed when the file already is in the right folder
    if (dirname(newPath) === dirname(oldPath)) {
        await rm(newPath, { force: true });
        return oldPath;
    }

    try {
        await moveFile(oldPath, newPath);
    } catch (error) {
        await rm(newPath, { force: true }).catch(() => {});
        throw error;
    }

    await getLibrariesDb().prepare(`UPDATE library_entries SET filePath = ? WHERE mediaId = ?`).run(newPath, mediaId);

    // never the music root itself, only a folder directly below it; rmdir refuses a folder that still has files
    const oldDir = dirname(oldPath);
    if (dirname(oldDir) === resolve(process.cwd(), "music")) {
        await rmdir(oldDir).catch(() => {});
    }
    return newPath;
}

// revokes every library entry a user has, used when an account is deleted so no orphaned entries linger
export async function deleteAllLibraryEntriesForUser(userId: string): Promise<void> {
    const media = await getMediaOfUser(userId);
    for (const row of media) {
        await deleteLibraryEntryForUser(userId, row.id);
    }
}

// cleans up a `media` row that was just insertMedia()'d but never reached addLibraryEntry (e.g. a download
// candidate that failed after insert) - safe only because no library_entries row can exist yet at that point
export async function deleteOrphanMediaRow(mediaId: string): Promise<void> {
    await getLibrariesDb().prepare(`DELETE FROM media WHERE id = ?`).run(mediaId);
}

// revokes `userId`'s access to a song; once no user references it anymore, the shared file and media row are deleted too
export async function deleteLibraryEntryForUser(userId: string, mediaId: string): Promise<{ removed: boolean, fileDeleted: boolean }> {
    // the featured holder is not an account: what it keeps alive can't be removed (core/featured.ts)
    if (userId === FEATURED_LIBRARY_HOLDER) return { removed: false, fileDeleted: false };
    const entry = await findLibraryEntry(userId, mediaId);
    if (!entry) return { removed: false, fileDeleted: false };

    const db = getLibrariesDb();
    await db.prepare(`DELETE FROM library_entries WHERE id = ?`).run(entry.id);

    const { count } = await db.prepare(`SELECT COUNT(*) AS count FROM library_entries WHERE mediaId = ?`).get(mediaId) as { count: number };
    if (count === 0) {
        await rm(entry.filePath, { force: true });
        // best-effort: drop the album folder once it's the last track in it. rmdir fails (harmlessly)
        // if other tracks still live there, so no need to check first
        await rmdir(dirname(entry.filePath)).catch(() => {});
        await withTransaction(async (conn) => {
            await conn.execute(`DELETE FROM playlist_entries WHERE mediaId = ?`, [mediaId]);
            // media_lyrics is FK ON DELETE CASCADE, so user-written lyrics go with the row
            await conn.execute(`DELETE FROM media WHERE id = ?`, [mediaId]);
        });
        // the uploaded cover lives outside the database; without this it outlives the row that referenced it
        await deleteMediaCover(mediaId);
        return { removed: true, fileDeleted: true };
    }

    return { removed: true, fileDeleted: false };
}
