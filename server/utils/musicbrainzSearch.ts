// GET /api/v1/search: one search of one kind, asked to MusicBrainz as typed and handed over in the order it answers.
// Nothing is reordered, filtered or scored here, on purpose. (Playlist imports, which have to settle on a single song
// with nobody looking, have their own matcher in utils/search/.)
import type { IRelease } from "musicbrainz-api";
import type { ArtistInfo } from "../entity/media/ArtistInfo";
import type { SearchEntry, SearchKind } from "../entity/media/SearchEntry";
import type { MusicBrainzRepository } from "./musicbrainzRepository";
import { pickCanonicalRelease } from "./release";
import type { ArtistSearch, RawArtistCredit, RawArtistHit, RawRecording, RawReleaseGroup, RecordingSearch, ReleaseGroupSearch } from "./search/types";

type ArtistHit = RawArtistHit & { disambiguation?: string };

/** What MusicBrainz calls each kind. */
const ENTITY: Record<SearchKind, string> = { album: "/release-group", artist: "/artist", track: "/recording" };

export const DEFAULT_SEARCH_KIND: SearchKind = "album";

/** The kind asked for; albums when it is missing or unknown (`all`, which older apps still send, is gone). */
export function parseSearchKind(raw: unknown): SearchKind {
    return raw === "album" || raw === "artist" || raw === "track" ? raw : DEFAULT_SEARCH_KIND;
}

function parseDate(date: string | null | undefined): Date | null {
    if (!date) return null;
    const parsed = new Date(date);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function creditedArtist(credits: RawArtistCredit[] | undefined): ArtistInfo {
    const name = (credits ?? []).map((credit) => `${credit.name ?? credit.artist.name}${credit.joinphrase ?? ""}`).join("").trim();
    return { name: name || "Unknown Artist", musicbrainzId: credits?.[0]?.artist.id ?? "", description: null, image: null };
}

function albumType(primaryType: string | null | undefined): "album" | "ep" | null {
    const type = primaryType?.toLowerCase();
    return type === "album" || type === "ep" ? type : null;
}

/** MusicBrainz' own score, 0..1. Only for the apps already installed, which require the field: nothing here reads it. */
const ISRC_PATTERN = /^[A-Z]{2}-?[A-Z0-9]{3}-?\d{2}-?\d{5}$/i;

/** The ISRC the text is, as MusicBrainz writes it (printed ones have hyphens), or null when it is anything else. */
export function typedIsrc(text: string): string | null {
    return ISRC_PATTERN.test(text) ? text.replaceAll("-", "").toUpperCase() : null;
}

function scoreOf(hit: { score?: number }): number {
    return (hit.score ?? 0) / 100;
}

function albumEntry(group: RawReleaseGroup): SearchEntry {
    return {
        kind: "album",
        relevance: scoreOf(group),
        media: {
            id: group.id,
            title: group.title,
            artist: creditedArtist(group["artist-credit"]),
            album: null,
            type: albumType(group["primary-type"]),
            coverArt: `https://coverartarchive.org/release-group/${group.id}/front-250`,
            releaseDate: parseDate(group["first-release-date"]),
            inLibrary: false,
            duration: 0,
            label: null
        },
        artist: null
    };
}

function trackEntry(recording: RawRecording): SearchEntry {
    // a recording is on many releases: the album and cover shown are the ones its own page shows
    const release = pickCanonicalRelease(recording.releases as unknown as IRelease[] | undefined);
    const group = release?.["release-group"];
    return {
        kind: "track",
        relevance: scoreOf(recording),
        media: {
            id: recording.id,
            title: recording.title,
            artist: creditedArtist(recording["artist-credit"]),
            album: { id: group?.id ?? null, title: release?.title ?? null, type: albumType(group?.["primary-type"]) },
            type: "track",
            coverArt: release ? `https://coverartarchive.org/release/${release.id}/front-250` : null,
            releaseDate: parseDate(recording["first-release-date"]),
            inLibrary: false,
            duration: recording.length ? Math.round(recording.length / 1000) : 0,
            label: null
        },
        artist: null
    };
}

function artistEntry(artist: ArtistHit): SearchEntry {
    return {
        kind: "artist",
        relevance: scoreOf(artist),
        media: null,
        artist: { name: artist.name, musicbrainzId: artist.id, description: artist.disambiguation || null, image: null }
    };
}

/**
 * A text that is an ISRC is not a title: it gets the recordings carrying that code, as tracks, whatever `kind` asks.
 * Throws `MusicBrainzError` when MusicBrainz can't be asked.
 */
export async function searchMusicBrainz(repo: Pick<MusicBrainzRepository, "request">, kind: SearchKind, text: string, limit: number, offset: number): Promise<SearchEntry[]> {
    const isrc = typedIsrc(text);
    if (isrc) {
        // the recording search rather than /isrc/{code}: in one request it also lists the releases (album, cover)
        const found = await repo.request<RecordingSearch>(ENTITY.track, { query: `isrc:${isrc}`, limit, offset });
        return (found.recordings ?? []).map(trackEntry);
    }

    // dismax: the text is plain words, like in the search field of musicbrainz.org. Without it "AC/DC" or "Help!" is
    // read as query syntax and refused
    const response = await repo.request<ReleaseGroupSearch & RecordingSearch & ArtistSearch>(ENTITY[kind], { query: text, limit, offset, dismax: "true" });
    switch (kind) {
        case "album": return (response["release-groups"] ?? []).map(albumEntry);
        case "track": return (response.recordings ?? []).map(trackEntry);
        case "artist": return ((response.artists ?? []) as ArtistHit[]).map(artistEntry);
    }
}
