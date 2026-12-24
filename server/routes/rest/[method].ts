// Subsonic API (http://www.subsonic.org/pages/api.jsp) compatibility layer, so any Subsonic-client app
// (Navidrome's own clients, Sound Room on iOS, DSub, Substreamer, ...) can browse and play a Nafyn library
// by pointing at this server instead of a real Subsonic/Navidrome instance.
//
// Not under server/api/ - Subsonic clients hardcode the path as `{server url}/rest/{method}[.view]`, with
// no `/api` prefix, so this has to live under server/routes/ to be served at the bare path (see server/routes/ws/downloads.ts).
//
// Scope: authentication, browsing (ID3 mode: artists/albums/songs), search, playlists (read + membership),
// cover art, and streaming/scrobbling - the parts that make "play my library through a Subsonic client" work.
// Not implemented: folder/index browsing (non-ID3), podcasts, radio stations, jukebox, shares, bookmarks,
// chat, starring/ratings, transcoding. See server/utils/subsonicAuth.ts for why token auth (t=/s=) isn't
// supported - only p= (plaintext or hex-encoded) password auth works against Nafyn's bcrypt-hashed accounts.
import { createReadStream, existsSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { H3Event } from "h3";
import {
    findPlayableEntry,
    playableMediaIds,
    findAnyFilePathsForMedia,
    getAlbumOfUser,
    getAlbumSongsOfUser,
    getAlbumListOfUser,
    getArtistsOfUser,
    countMediaOfUser,
    getArtistOfUser,
    getArtistAlbumsOfUser,
    getPlayableSongOfUser,
    searchLibraryOfUser,
    type AlbumListSort
} from "~~/server/core/library";
import {
    getPlaylistsForUser,
    getPlaylistById,
    getEntries,
    hasAccess,
    createPlaylist as createPlaylistRow,
    updatePlaylist as updatePlaylistRow,
    deletePlaylist as deletePlaylistRow,
    addEntries,
    removeEntry,
    type PlaylistRow
} from "~~/server/core/playlists";
import { recordRecentlyPlayed } from "~~/server/core/recentlyPlayed";
import { getFeaturedPlaylist, FEATURED_PLAYLIST_ID, isFeaturedPlaylistId } from "~~/server/core/featured";
import { getReplayMix, listReplayYears, isReplayPlaylistId, parseReplayPlaylistId, replayPlaylistId, ALL_TIME_YEAR } from "~~/server/core/replayMix";
import { insertPlayEvents } from "~~/server/core/playEvents";
import { scrobblePlays, sendNowPlaying } from "~~/server/core/listenbrainzAccounts";
import { isHistoryEnabled } from "~~/server/core/insightsSettings";
import { playlistImageFilePath, deletePlaylistImage } from "~~/server/utils/playlistImage";
import { isUuid, escapeLike } from "~~/server/utils/ids";
import { isAllowedCoverArtUrl, fetchCoverArt } from "~~/server/utils/coverArt";
import { getCachedCover } from "~~/server/utils/coverArtCache";
import { parseCoverArtUrl } from "~~/server/utils/coverUrl";
import { mediaCoverFilePath } from "~~/server/utils/mediaCover";
import { getArtistInfo } from "~~/server/utils/artistInfo";
import { streamResponse } from "~~/server/utils/streamResponse";
import { resolveArtistImage } from "~~/server/utils/artistImage";
import { authenticateSubsonic } from "~~/server/utils/subsonicAuth";
import { sendSubsonicResponse, errorNode, SubsonicErrors, SubsonicApiError, el, asList, type SubsonicNode, type SubsonicFormat } from "~~/server/utils/subsonicResponse";
import { songNode, albumNode, albumWithSongsNode, artistNode, artistWithAlbumsNode, playlistNode, playlistWithSongsNode, contentTypeFor } from "~~/server/utils/subsonicMapper";
import type { NafynUser } from "~~/server/entity/NafynUser";

function firstStr(query: Record<string, unknown>, key: string): string | undefined {
    const v = query[key];
    if (Array.isArray(v)) return typeof v[0] === "string" ? v[0] : undefined;
    return typeof v === "string" ? v : undefined;
}

function firstNum(query: Record<string, unknown>, key: string, fallback: number): number {
    const raw = firstStr(query, key);
    const n = raw !== undefined ? Number(raw) : NaN;
    return Number.isFinite(n) ? n : fallback;
}

function requireParam(query: Record<string, unknown>, key: string): string {
    const v = firstStr(query, key);
    if (!v) throw new SubsonicApiError(SubsonicErrors.missingParameter);
    return v;
}

// repeatable params (songId, songIdToAdd, songIndexToRemove, ...) arrive as an array once the client sends
// the same key twice, but as a bare string when there's only one - normalize to always-an-array
function allStr(query: Record<string, unknown>, key: string): string[] {
    const v = query[key];
    if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
    return typeof v === "string" ? [v] : [];
}

type Handler = (event: H3Event, query: Record<string, unknown>, user: NafynUser) => Promise<SubsonicNode[]>;

const ALBUM_LIST_SORTS = new Set<AlbumListSort>(["newest", "alphabeticalByName", "alphabeticalByArtist", "random"]);

// mirrors server/api/v1/playlist/[pid]/tracks.post.ts - one request must not drive an unbounded number of
// per-song inserts
const MAX_TRACKS_PER_ADD = 500;

// shared by getPlaylist/createPlaylist: full playlist + resolved song list, in the shape getPlaylist.view
// and createPlaylist.view both return
async function buildPlaylistNode(playlist: PlaylistRow): Promise<SubsonicNode> {
    const entries = await getEntries(playlist.id);
    // playlist entries reference the shared media pool directly (server/core/playlists.ts), not this
    // viewer's own library_entries, so filePath for display comes from whichever owner has the file -
    // actual stream.view access is gated per-viewer via findPlayableEntry (own library, or a playlist they can see)
    const filePathByMediaId = await findAnyFilePathsForMedia(entries.map((entry) => entry.media.id));
    return playlistWithSongsNode(playlist, entries, filePathByMediaId);
}

// --- Replay Mix, exposed read-only ------------------------------------------------------------------
//
// A Replay Mix is not a row in `playlists` (see server/core/replayMix.ts), so it needs its own id namespace
// here - "replay-2026", "replay-all-time" - and its own node builder. Subsonic clients get to browse and
// play it like any other playlist; what they don't get is any way to change it. Every mutating handler below
// rejects these ids outright, and since the ids can never resolve through getPlaylistById anyway, that
// rejection is a clear answer rather than the confusing "not found" a client would otherwise see.

// synthesizes the PlaylistRow shape the existing node mappers expect. `createdAt`/`updatedAt` come from the
// mix's refresh time so a syncing client sees the value change only when the mix actually changes.
function replayPlaylistRow(id: string, year: number, refreshedAt: number | null): PlaylistRow {
    const stamp = refreshedAt ?? 0;
    return {
        id,
        ownerId: "",
        title: year === ALL_TIME_YEAR ? "Replay Mix - All Time" : `Replay Mix ${year}`,
        description: "Automatically generated by Nafyn. Read-only.",
        privacy: "private",
        image: null,
        sortMode: "manual",
        createdAt: stamp,
        updatedAt: stamp
    } as PlaylistRow;
}

async function replayNode(userId: string, year: number, refreshedAt: number | null, withSongs: boolean): Promise<SubsonicNode | null> {
    const mix = await getReplayMix(userId, year);
    if (mix.entries.length === 0) return null;

    // only tracks the user still holds can be played, so unavailable ones are left out of the Subsonic view
    // entirely rather than offered as entries that would fail to stream
    const playable = mix.entries.filter((e) => e.media !== null);
    const row = replayPlaylistRow(replayPlaylistId(year), year, refreshedAt ?? mix.refreshedAt);

    if (!withSongs) {
        const duration = playable.reduce((sum, e) => sum + (e.media?.duration ?? 0), 0);
        return playlistNode(row, playable.length, duration);
    }

    const filePathByMediaId = await findAnyFilePathsForMedia(playable.map((e) => e.media!.id));

    return playlistWithSongsNode(
        row,
        playable.map((e) => ({ media: e.media! })) as unknown as Parameters<typeof playlistWithSongsNode>[1],
        filePathByMediaId
    );
}

async function replayNodes(userId: string): Promise<SubsonicNode[]> {
    const years = await listReplayYears(userId);
    const nodes = await Promise.all(years.map((entry) => replayNode(userId, entry.year, entry.refreshedAt, false)));
    return nodes.filter((n): n is SubsonicNode => n !== null);
}

// --- Featured Tracks, exposed read-only ---------------------------------------------------------------
//
// Like the Replay Mix, the Featured Tracks playlist is not a row in `playlists` (server/core/featured.ts), so it
// has its own id here - "featured" - and its own node builder. Every account sees the same one, newest feature
// first, and every song in it can be streamed by anyone (findPlayableEntry). Subsonic clients can browse and play
// it; every mutating handler rejects the id outright, like the Replay Mix's.
const MAX_FEATURED_SONGS = 1000;

async function featuredNode(userId: string, withSongs: boolean): Promise<SubsonicNode | null> {
    const { entries } = await getFeaturedPlaylist(userId, MAX_FEATURED_SONGS, 0);
    if (entries.length === 0) return null;

    // newest first: the playlist changes exactly when something is featured
    const stamp = entries[0]!.featuredAt;
    const row = {
        id: FEATURED_PLAYLIST_ID,
        ownerId: "",
        title: "Featured Tracks",
        description: "Every track featured on Nafyn, newest first. Read-only.",
        privacy: "public",
        image: null,
        sortMode: "manual",
        createdAt: entries[entries.length - 1]!.featuredAt,
        updatedAt: stamp
    } as PlaylistRow;

    if (!withSongs) {
        return playlistNode(row, entries.length, entries.reduce((sum, e) => sum + e.media.duration, 0));
    }

    const filePathByMediaId = await findAnyFilePathsForMedia(entries.map((e) => e.media.id));
    return playlistWithSongsNode(
        row,
        entries.map((e) => ({ media: e.media })) as unknown as Parameters<typeof playlistWithSongsNode>[1],
        filePathByMediaId
    );
}

// addEntries() relies on playlist_entries' FK constraint on mediaId to reject unknown songs - translate
// that into a Subsonic-shaped error instead of letting a raw DB error escape as an HTTP 500
async function addSongsSafely(playlistId: string, mediaIds: string[], addedBy: string): Promise<void> {
    if (mediaIds.length > MAX_TRACKS_PER_ADD) {
        throw new SubsonicApiError(SubsonicErrors.generic(`At most ${MAX_TRACKS_PER_ADD} songs can be added at once`));
    }
    // SECURITY: see playableMediaIds - a playlist entry gives everyone who sees the playlist access to the track
    const playable = await playableMediaIds(addedBy, mediaIds);
    if (mediaIds.some((id) => !playable.has(id))) throw new SubsonicApiError(SubsonicErrors.notFound);
    try {
        await addEntries(playlistId, mediaIds, addedBy);
    } catch {
        throw new SubsonicApiError(SubsonicErrors.notFound);
    }
}

const handlers: Record<string, Handler> = {
    ping: async () => [],

    getLicense: async () => [el("license", { valid: true })],

    getMusicFolders: async () => [el("musicFolders", {}, asList([el("musicFolder", { id: 0, name: "Nafyn" })]))],

    getArtists: async (_event, _query, user) => {
        const artists = await getArtistsOfUser(user.id);

        const groups = new Map<string, typeof artists>();
        for (const artist of artists) {
            const first = artist.name.charAt(0).toUpperCase();
            const letter = /[A-Z]/.test(first) ? first : "#";
            const group = groups.get(letter) ?? [];
            group.push(artist);
            groups.set(letter, group);
        }

        const indices = [...groups.entries()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([letter, groupArtists]) => el("index", { name: letter }, asList(groupArtists.map(artistNode))));

        return [el("artists", { ignoredArticles: "" }, asList(indices))];
    },

    getArtist: async (_event, query, user) => {
        const id = requireParam(query, "id");
        const artist = await getArtistOfUser(user.id, id);
        if (!artist) throw new SubsonicApiError(SubsonicErrors.notFound);

        const albums = await getArtistAlbumsOfUser(user.id, id);
        return [artistWithAlbumsNode(artist, albums)];
    },

    // OpenSubsonic/Subsonic's dedicated bio+image endpoint, backed by TheAudioDB (see server/utils/artistInfo.ts) -
    // getArtist above stays MusicBrainz/local-only since that's the one every client calls just to browse
    getArtistInfo2: async (_event, query, user) => {
        const id = requireParam(query, "id");
        const artist = await getArtistOfUser(user.id, id);
        if (!artist) throw new SubsonicApiError(SubsonicErrors.notFound);

        // getArtistsOfUser/getArtistOfUser fall back to the artist's display name as `id` when no
        // MusicBrainz artist credit is known (see server/core/library.ts) - only pass a real mbid on
        const mbid = artist.id !== artist.name ? artist.id : undefined;
        const [info, picture] = await Promise.all([
            getArtistInfo(artist.name, mbid),
            mbid ? resolveArtistImage(mbid, artist.name) : Promise.resolve(null)
        ]);
        const image = picture ?? info.image ?? undefined;

        return [el("artistInfo2", {
            biography: info.bio ?? undefined,
            smallImageUrl: image,
            mediumImageUrl: image,
            largeImageUrl: image
        })];
    },

    // The calls a client makes around a sync to learn what changed / what is starred / who it is. Nafyn has no
    // scanner (a library only changes when a download finishes), no starring and no genres, and the answers
    // say exactly that: the old "not found" aborted the sync of clients that ask for these first.
    getScanStatus: async (_event, _query, user) => [el("scanStatus", { scanning: false, count: await countMediaOfUser(user.id) })],

    getStarred2: async () => [el("starred2")],

    getGenres: async () => [el("genres")],

    getNowPlaying: async () => [el("nowPlaying")],

    getUser: async (_event, _query, user) => [el("user", {
        username: user.username,
        scrobblingEnabled: true,
        adminRole: false,
        settingsRole: false,
        downloadRole: true,
        uploadRole: false,
        playlistRole: true,
        coverArtRole: false,
        commentRole: false,
        podcastRole: false,
        streamRole: true,
        jukeboxRole: false,
        shareRole: false,
        videoConversionRole: false
    })],

    getAlbum: async (_event, query, user) => {
        const id = requireParam(query, "id");
        const album = await getAlbumOfUser(user.id, id);
        if (!album) throw new SubsonicApiError(SubsonicErrors.notFound);

        const songs = await getAlbumSongsOfUser(user.id, id);
        return [albumWithSongsNode(album, songs)];
    },

    getAlbumList2: async (_event, query, user) => {
        const rawType = firstStr(query, "type") ?? "newest";
        const sort: AlbumListSort = ALBUM_LIST_SORTS.has(rawType as AlbumListSort) ? (rawType as AlbumListSort) : "newest";
        const size = Math.min(Math.max(firstNum(query, "size", 50), 1), 500);
        const offset = Math.max(firstNum(query, "offset", 0), 0);

        const albums = await getAlbumListOfUser(user.id, sort, size, offset);
        return [el("albumList2", {}, asList(albums.map(albumNode)))];
    },

    getSong: async (_event, query, user) => {
        const id = requireParam(query, "id");
        const song = await getPlayableSongOfUser(user.id, id);
        if (!song) throw new SubsonicApiError(SubsonicErrors.notFound);
        return [songNode(song)];
    },

    search3: async (_event, query, user) => {
        const q = escapeLike(firstStr(query, "query")?.replace(/^"|"$/g, "") ?? "");
        const artistCount = Math.min(Math.max(firstNum(query, "artistCount", 20), 0), 200);
        const albumCount = Math.min(Math.max(firstNum(query, "albumCount", 20), 0), 200);
        const songCount = Math.min(Math.max(firstNum(query, "songCount", 20), 0), 200);

        const results = await searchLibraryOfUser(user.id, q, artistCount, albumCount, songCount);
        return [el("searchResult3", {}, [
            ...asList(results.artists.map(artistNode)),
            ...asList(results.albums.map(albumNode)),
            ...asList(results.songs.map(songNode))
        ])];
    },

    getPlaylists: async (_event, _query, user) => {
        const playlists = await getPlaylistsForUser(user.id);
        const nodes = await Promise.all(playlists.map(async (playlist) => {
            const entries = await getEntries(playlist.id);
            const duration = entries.reduce((sum, e) => sum + e.media.duration, 0);
            return playlistNode(playlist, entries.length, duration);
        }));
        const featured = await featuredNode(user.id, false);
        return [el("playlists", {}, asList([...(featured ? [featured] : []), ...nodes, ...await replayNodes(user.id)]))];
    },

    getPlaylist: async (_event, query, user) => {
        const id = requireParam(query, "id");

        if (isFeaturedPlaylistId(id)) {
            const node = await featuredNode(user.id, true);
            if (!node) throw new SubsonicApiError(SubsonicErrors.notFound);
            return [node];
        }

        // resolved before getPlaylistById, which could never match a replay id anyway
        const replayYear = parseReplayPlaylistId(id);
        if (replayYear !== null) {
            const node = await replayNode(user.id, replayYear, null, true);
            if (!node) throw new SubsonicApiError(SubsonicErrors.notFound);
            return [node];
        }

        const playlist = await getPlaylistById(id);
        if (!playlist) throw new SubsonicApiError(SubsonicErrors.notFound);

        const isOwner = playlist.ownerId === user.id;
        if (playlist.privacy === "private" && !isOwner && !(await hasAccess(playlist, user.id))) {
            throw new SubsonicApiError(SubsonicErrors.notFound);
        }

        return [await buildPlaylistNode(playlist)];
    },

    // creates a new playlist (name + optional initial songId list), or - if playlistId is given - replaces
    // an existing playlist's entire song list, per the Subsonic spec's dual behavior for this one endpoint
    createPlaylist: async (_event, query, user) => {
        const existingId = firstStr(query, "playlistId");
        const name = firstStr(query, "name");
        const songIds = allStr(query, "songId");

        let playlist;
        if (existingId) {
            // "not authorized" rather than the "not found" the lookup below would give: the mix does exist,
            // it just cannot be written to, by this user or any other
            if (isReplayPlaylistId(existingId) || isFeaturedPlaylistId(existingId)) throw new SubsonicApiError(SubsonicErrors.notAuthorized);

            playlist = await getPlaylistById(existingId);
            if (!playlist) throw new SubsonicApiError(SubsonicErrors.notFound);
            // SECURITY: replacing the song list removes *every* entry, including ones other people added.
            // The REST API only lets a member remove what they added themselves
            // (playlist/[pid]/tracks/[eid].delete.ts), so a wholesale replace is owner-only - letting any
            // member through here was a way to wipe an owner's playlist with one call.
            if (playlist.ownerId !== user.id) {
                throw new SubsonicApiError(playlist.privacy === "private" && !(await hasAccess(playlist, user.id))
                    ? SubsonicErrors.notFound
                    : SubsonicErrors.notAuthorized);
            }

            // added first: when one of the songs is refused, the playlist keeps what it had
            const previous = await getEntries(playlist.id);
            if (songIds.length > 0) await addSongsSafely(playlist.id, songIds, user.id);
            for (const entry of previous) await removeEntry(entry.entryId);
        } else {
            if (!name) throw new SubsonicApiError(SubsonicErrors.missingParameter);
            playlist = await createPlaylistRow(user.id, name.slice(0, 100), null, "private");
            if (songIds.length > 0) await addSongsSafely(playlist.id, songIds, user.id);
        }

        return [await buildPlaylistNode(playlist)];
    },

    // incremental edit: rename/re-describe/re-privacy an existing playlist, and/or add and remove specific
    // tracks, rather than createPlaylist's "replace the whole song list" approach
    updatePlaylist: async (_event, query, user) => {
        const id = requireParam(query, "playlistId");
        if (isReplayPlaylistId(id) || isFeaturedPlaylistId(id)) throw new SubsonicApiError(SubsonicErrors.notAuthorized);

        const playlist = await getPlaylistById(id);
        if (!playlist) throw new SubsonicApiError(SubsonicErrors.notFound);

        const isOwner = playlist.ownerId === user.id;
        if (!isOwner && !(await hasAccess(playlist, user.id))) {
            throw new SubsonicApiError(SubsonicErrors.notAuthorized);
        }

        const name = firstStr(query, "name");
        const comment = firstStr(query, "comment");
        const isPublic = firstStr(query, "public");
        if (name !== undefined || comment !== undefined || isPublic !== undefined) {
            // SECURITY: details (and crucially `public`) are owner-only, matching
            // PATCH /api/v1/playlist/{pid}. Letting any invited member set public=true would hand every
            // collaborator a switch that publishes the owner's private playlist to anonymous visitors.
            if (!isOwner) throw new SubsonicApiError(SubsonicErrors.notAuthorized);

            await updatePlaylistRow(id, {
                ...(name !== undefined ? { title: name.slice(0, 100) } : {}),
                ...(comment !== undefined ? { description: comment.slice(0, 1000) || null } : {}),
                ...(isPublic !== undefined ? { privacy: (isPublic === "true" ? "public" : "private") as "public" | "private" } : {})
            });
        }

        const indicesToRemove = allStr(query, "songIndexToRemove").map(Number).filter(Number.isInteger);
        if (indicesToRemove.length > 0) {
            // indices refer to position in the playlist's current order at the time of the request, so this
            // has to be resolved to entry IDs before any add below could shift what "index" would even mean
            const currentEntries = await getEntries(id);
            const removable = indicesToRemove
                .map((i) => currentEntries[i])
                .filter((e): e is typeof currentEntries[number] => !!e)
                // mirrors server/api/v1/playlist/[pid]/tracks/[eid].delete.ts: owner removes anything, a
                // member only what they personally added
                .filter((e) => isOwner || e.addedBy === user.id);
            for (const entry of removable) await removeEntry(entry.entryId);
        }

        const idsToAdd = allStr(query, "songIdToAdd");
        if (idsToAdd.length > 0) await addSongsSafely(id, idsToAdd, user.id);

        return [];
    },

    deletePlaylist: async (_event, query, user) => {
        const id = requireParam(query, "id");
        if (isReplayPlaylistId(id) || isFeaturedPlaylistId(id)) throw new SubsonicApiError(SubsonicErrors.notAuthorized);

        const playlist = await getPlaylistById(id);
        if (!playlist) throw new SubsonicApiError(SubsonicErrors.notFound);
        if (playlist.ownerId !== user.id) throw new SubsonicApiError(SubsonicErrors.notAuthorized);

        await deletePlaylistRow(id);
        // otherwise the cover file outlives the playlist row that gated access to it
        await deletePlaylistImage(id).catch(() => {});
        return [];
    },

    scrobble: async (_event, query, user) => {
        const id = requireParam(query, "id");
        const submission = firstStr(query, "submission");

        // Subsonic distinguishes a "now playing" ping (submission=false) from a completed play; only the
        // latter is a listen. The ping is ListenBrainz' "playing now" (sendNowPlaying checks the track is playable).
        if (submission !== undefined && submission !== "true") {
            sendNowPlaying(user.id, id);
            return [];
        }

        // SECURITY: recently-played entries are rendered with the media row's title/artist/cover, looked up by
        // id alone (core/recentlyPlayed.ts). Recording an arbitrary id here let any account read the metadata
        // of tracks in other users' libraries back out of its own shelf - the same probe
        // POST /library/recently-played already refuses. Only the caller's own tracks are recorded.
        const song = await getPlayableSongOfUser(user.id, id);
        if (!song) throw new SubsonicApiError(SubsonicErrors.notFound);

        await recordRecentlyPlayed(user.id, "track", id);

        // a Subsonic client only scrobbles what it played through: the whole length, ending now. `time` (ms) is
        // when it was played, when the client sends it
        const timeMs = Number(firstStr(query, "time"));
        const playedAtMs = Number.isFinite(timeMs) && timeMs > 0 && timeMs <= Date.now() ? timeMs : Date.now() - song.duration * 1000;
        scrobblePlays(user.id, [{ trackId: id, startedAtMs: playedAtMs, durationMs: song.duration * 1000 }]);

        // Feed the same event store the web player writes to, so listening through a Subsonic client counts
        // toward the user's insights - cross-device consistency is keyed on user_id alone, and this is the
        // other device. Subsonic gives no played duration, so the track's own length stands in and the play
        // is marked complete; a client only scrobbles what it finished.
        if (await isHistoryEnabled(user.id)) {
            const startedAtMs = Date.now() - song.duration * 1000;
            await insertPlayEvents(user.id, [{
                eventId: randomUUID(),
                trackId: id,
                playlistId: null,
                startedAtMs,
                durationMs: song.duration * 1000,
                completed: true,
                source: "library"
            }]).catch(() => {
                // scrobbling must keep working even if insight ingestion doesn't
            });
        }

        return [];
    }
};

// stream/download/getCoverArt bypass the subsonic-response envelope entirely and write the raw
// bytes/headers straight onto the response, so they're dispatched separately from `handlers` above
async function handleStream(event: H3Event, query: Record<string, unknown>, user: NafynUser): Promise<void> {
    const id = requireParam(query, "id");
    const entry = await findPlayableEntry(user.id, id);
    if (!entry) throw new SubsonicApiError(SubsonicErrors.notFound);

    // see server/api/v1/library/[id]/stream.get.ts: a missing file is a 404, not an ENOENT 500 that would
    // echo the server's filesystem path back to the client
    let fileSize: number;
    try {
        fileSize = statSync(entry.filePath).size;
    } catch {
        throw new SubsonicApiError(SubsonicErrors.notFound);
    }
    const mime = contentTypeFor(entry.filePath);

    setResponseHeader(event, "Accept-Ranges", "bytes");
    setResponseHeader(event, "Content-Type", mime);
    setResponseHeader(event, "Cache-Control", "private, max-age=3600");

    const range = getHeader(event, "Range");
    if (!range) {
        setResponseHeader(event, "Content-Length", fileSize);
        await streamResponse(event, createReadStream(entry.filePath));
        return;
    }

    const match = /bytes=(\d*)-(\d*)/.exec(range);
    if (!match || (!match[1] && !match[2])) {
        throw createError({ statusCode: 416, statusMessage: "Invalid Range header" });
    }

    // a suffix range longer than the file ("bytes=-999999999") means the whole file, not a negative offset
    const start = match[1] ? parseInt(match[1], 10) : Math.max(0, fileSize - parseInt(match[2]!, 10));
    // an end past the last byte ("bytes=0-99999999" - what clients send when they don't know the size) is clamped
    // to the file (RFC 9110 14.1.2), not refused
    const end = match[1] && match[2] ? Math.min(parseInt(match[2], 10), fileSize - 1) : fileSize - 1;

    if (start >= fileSize || start > end) {
        setResponseHeader(event, "Content-Range", `bytes */${fileSize}`);
        throw createError({ statusCode: 416, statusMessage: "Range not satisfiable" });
    }

    setResponseStatus(event, 206);
    setResponseHeader(event, "Content-Range", `bytes ${start}-${end}/${fileSize}`);
    setResponseHeader(event, "Content-Length", end - start + 1);
    await streamResponse(event, createReadStream(entry.filePath, { start, end }));
}

async function handleCoverArt(event: H3Event, query: Record<string, unknown>, user: NafynUser): Promise<void> {
    const id = requireParam(query, "id");
    const [prefix, ...rest] = id.split("-");
    const rawId = rest.join("-");

    let sourceUrl: string | null = null;
    let localFile: string | null = null;

    if (prefix === "mf") {
        const song = await getPlayableSongOfUser(user.id, rawId);
        // a cover the owner uploaded lives on disk, never in `coverArt` (see utils/mediaCover.ts), and takes
        // precedence over the Cover Art Archive URL the row may still carry
        if (song?.hasCustomCover && isUuid(rawId)) {
            const path = mediaCoverFilePath(rawId);
            if (existsSync(path)) localFile = path;
        }
        sourceUrl = song?.coverArt ?? null;
    } else if (prefix === "al") {
        const album = await getAlbumOfUser(user.id, rawId);
        sourceUrl = album?.coverArt ?? null;
    } else if (prefix === "pl") {
        // SECURITY: this used to read the file straight off disk from the caller-supplied id - no access
        // check at all (so any authenticated Subsonic client could pull *any* private playlist's cover, by
        // id alone) and no id validation (so `pl-../../..` traversed out of the image directory). Gate it on
        // the same owner/member rule GET /api/v1/playlist/{pid}/image enforces, and let
        // playlistImageFilePath reject non-UUID ids.
        // `pl-<uuid>` or `pl-<uuid>-<version>` (see coverArtId.playlist): a UUID is exactly 36 characters
        const playlistId = rawId.slice(0, 36);
        if (!isUuid(playlistId)) throw new SubsonicApiError(SubsonicErrors.notFound);

        const playlist = await getPlaylistById(playlistId);
        if (!playlist) throw new SubsonicApiError(SubsonicErrors.notFound);
        if (playlist.privacy === "private" && playlist.ownerId !== user.id && !(await hasAccess(playlist, user.id))) {
            throw new SubsonicApiError(SubsonicErrors.notFound);
        }

        const path = playlistImageFilePath(playlistId);
        if (existsSync(path)) localFile = path;
    }

    if (localFile) {
        setResponseHeader(event, "Content-Type", "image/webp");
        setResponseHeader(event, "Content-Length", statSync(localFile).size);
        setResponseHeader(event, "Cache-Control", "private, max-age=3600");
        await streamResponse(event, createReadStream(localFile));
        return;
    }

    if (!sourceUrl || !isAllowedCoverArtUrl(sourceUrl)) throw new SubsonicApiError(SubsonicErrors.notFound);

    // a Cover Art Archive cover comes from Nafyn's own disk cache (the archive itself is slow when cold)
    const archived = parseCoverArtUrl(sourceUrl);
    if (archived) {
        const cached = await getCachedCover(archived.kind, archived.id, archived.size);
        if (!cached || cached === "missing") throw new SubsonicApiError(SubsonicErrors.notFound);
        setResponseHeader(event, "Content-Type", cached.contentType);
        setResponseHeader(event, "Cache-Control", "public, max-age=86400");
        await streamResponse(event, cached.stream());
        return;
    }

    const upstream = await fetchCoverArt(sourceUrl);
    if (!upstream?.body) throw new SubsonicApiError(SubsonicErrors.notFound);

    setResponseHeader(event, "Content-Type", upstream.headers.get("Content-Type") ?? "image/jpeg");
    setResponseHeader(event, "Cache-Control", "public, max-age=86400");
    await streamResponse(event, Readable.fromWeb(upstream.body as import("stream/web").ReadableStream));
}

const BINARY_METHODS = new Set(["stream", "download", "getCoverArt"]);

export default defineEventHandler(async (event) => {
    const raw = getRouterParam(event, "method") ?? "";
    const method = raw.replace(/\.view$/, "");

    const query: Record<string, unknown> = getQuery(event);
    // some Subsonic clients POST params as a form body instead of a query string
    if (event.method === "POST") {
        const contentType = getHeader(event, "Content-Type") ?? "";
        if (contentType.includes("form")) {
            try {
                const form: unknown = await readBody(event);
                if (form && typeof form === "object") {
                    // only plain string / string[] params, and never keys that would reach the prototype
                    for (const [key, value] of Object.entries(form)) {
                        if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
                        if (typeof value === "string" || (Array.isArray(value) && value.every((v) => typeof v === "string"))) {
                            query[key] = value;
                        }
                    }
                }
            } catch {
                // no body, or not form-encoded - query params alone are fine
            }
        }
    }

    const formatParam = firstStr(query, "f");
    const format: SubsonicFormat = formatParam === "json" ? "json" : formatParam === "jsonp" ? "jsonp" : "xml";
    const callback = firstStr(query, "callback");

    try {
        const user = await authenticateSubsonic(event, query);

        if (BINARY_METHODS.has(method)) {
            if (method === "getCoverArt") await handleCoverArt(event, query, user);
            else await handleStream(event, query, user);
            return;
        }

        const handler = handlers[method];
        if (!handler) {
            return sendSubsonicResponse(event, format, "failed", [errorNode(SubsonicErrors.notFound)], callback);
        }

        const body = await handler(event, query, user);
        return sendSubsonicResponse(event, format, "ok", body, callback);
    } catch (e) {
        if (e instanceof SubsonicApiError) {
            return sendSubsonicResponse(event, format, "failed", [errorNode(e.err)], callback);
        }
        // an H3/Nuxt error (e.g. the 416 Range errors above) escaping a binary handler - let it propagate as-is
        throw e;
    }
});
