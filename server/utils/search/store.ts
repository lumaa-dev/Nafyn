// What the search keeps locally: answers it already gave (served stale-while-revalidate, see `cache.ts`) and the
// MusicBrainz entities it has seen, findable by their words. The shape only - the server's store is MySQL
// (`server/core/searchStore.ts`), tests use the in-memory one below. Public catalogue data, never tied to a user.

import type { SearchConfig } from "./config";
import { normalizeText } from "./normalize";
import type { RawArtistCredit, RawArtistHit, RawRecording, RawRelease, RawReleaseGroup } from "./types";

export type SearchDocumentKind = "album" | "track" | "artist";

export interface SearchDocument {
    kind: SearchDocumentKind,
    id: string,
    /** Space-separated index tokens, see `searchTokens`. */
    tokens: string,
    /** The entity as MusicBrainz sent it, cut to what the engine reads. */
    payload: RawReleaseGroup | RawRecording | RawArtistHit
}

export interface StoredSearch {
    payload: unknown,
    fetchedAt: number
}

export interface SearchStore {
    read(key: string): Promise<StoredSearch | null>,
    write(key: string, payload: unknown, fetchedAt: number): Promise<void>,
    index(documents: SearchDocument[]): Promise<void>,
    /** Entities sharing at least one token, the ones sharing the most first. */
    find(kind: SearchDocumentKind, tokens: string[], limit: number): Promise<SearchDocument["payload"][]>
}

const MAX_TOKEN_CHARS = 32;
const MAX_TOKENS = 200;
const MAX_RELEASES = 25;
const MAX_ALIASES = 12;

// plain ASCII, so any full-text parser splits it the same way, and prefixed, so no word is too short to be
// indexed or on a stopword list
function encodeToken(word: string): string {
    const chars = Array.from(word).slice(0, MAX_TOKEN_CHARS);
    return /^[a-z0-9]+$/.test(word)
        ? `nf${chars.join("")}`
        : `nfx${chars.slice(0, 12).map((char) => char.codePointAt(0)!.toString(16)).join("z")}`;
}

/** The words of some texts as index tokens; unspaced scripts (CJK) are cut into pairs of characters. */
export function searchTokens(texts: Array<string | null | undefined>, config: SearchConfig): string[] {
    const tokens = new Set<string>();
    for (const text of texts) {
        if (!text) continue;
        const normalized = normalizeText(text, config);
        for (const word of normalized.distinctive) tokens.add(encodeToken(word));
        const cjk = Array.from(normalized.cjk);
        if (cjk.length === 1) tokens.add(encodeToken(cjk[0]!));
        for (let i = 0; i + 1 < cjk.length; i++) tokens.add(encodeToken(`${cjk[i]}${cjk[i + 1]}`));
        if (tokens.size >= MAX_TOKENS) break;
    }
    return [...tokens].slice(0, MAX_TOKENS);
}

function slimAliases(aliases: RawArtistHit["aliases"]) {
    return aliases?.slice(0, MAX_ALIASES).map((alias) => ({ name: alias.name, "sort-name": alias["sort-name"] }));
}

function slimCredits(credits: RawArtistCredit[] | undefined): RawArtistCredit[] | undefined {
    return credits?.map((credit) => ({
        name: credit.name,
        joinphrase: credit.joinphrase,
        artist: { id: credit.artist.id, name: credit.artist.name, "sort-name": credit.artist["sort-name"], aliases: slimAliases(credit.artist.aliases) }
    }));
}

function slimRelease(release: RawRelease): RawRelease {
    const group = release["release-group"];
    return {
        id: release.id,
        title: release.title,
        disambiguation: release.disambiguation,
        status: release.status,
        date: release.date,
        media: release.media?.map((medium) => ({ format: medium.format, track: medium.track?.map((track) => ({ title: track.title })) })),
        "release-group": group && { id: group.id, title: group.title, "primary-type": group["primary-type"], "secondary-types": group["secondary-types"] }
    };
}

function creditTexts(credits: RawArtistCredit[] | undefined): string[] {
    return (credits ?? []).flatMap((credit) => [credit.name ?? "", credit.artist.name, ...(credit.artist.aliases ?? []).slice(0, MAX_ALIASES).map((alias) => alias.name)]);
}

export function albumDocument(group: RawReleaseGroup, config: SearchConfig): SearchDocument {
    return {
        kind: "album",
        id: group.id,
        tokens: searchTokens([group.title, ...(group.releases ?? []).map((release) => release.title), ...creditTexts(group["artist-credit"])], config).join(" "),
        payload: {
            id: group.id,
            title: group.title,
            "primary-type": group["primary-type"],
            "secondary-types": group["secondary-types"],
            "first-release-date": group["first-release-date"],
            "artist-credit": slimCredits(group["artist-credit"]),
            releases: group.releases?.slice(0, MAX_RELEASES).map(slimRelease)
        }
    };
}

export function trackDocument(recording: RawRecording, config: SearchConfig): SearchDocument {
    const releases = recording.releases?.slice(0, MAX_RELEASES);
    const otherTitles = (releases ?? []).flatMap((release) => (release.media ?? []).flatMap((medium) => (medium.track ?? []).map((track) => track.title)));
    return {
        kind: "track",
        id: recording.id,
        tokens: searchTokens([recording.title, ...otherTitles, ...creditTexts(recording["artist-credit"])], config).join(" "),
        payload: {
            id: recording.id,
            title: recording.title,
            disambiguation: recording.disambiguation,
            length: recording.length,
            "first-release-date": recording["first-release-date"],
            "artist-credit": slimCredits(recording["artist-credit"]),
            releases: releases?.map(slimRelease)
        }
    };
}

export function artistDocument(artist: RawArtistHit & { disambiguation?: string }, config: SearchConfig): SearchDocument {
    const payload = {
        id: artist.id,
        name: artist.name,
        "sort-name": artist["sort-name"],
        disambiguation: artist.disambiguation,
        aliases: slimAliases(artist.aliases)
    };
    return {
        kind: "artist",
        id: artist.id,
        tokens: searchTokens([artist.name, artist["sort-name"], ...(artist.aliases ?? []).slice(0, MAX_ALIASES).map((alias) => alias.name)], config).join(" "),
        payload
    };
}

export class MemorySearchStore implements SearchStore {
    private readonly searches = new Map<string, StoredSearch>();
    private readonly documents = new Map<string, SearchDocument>();

    async read(key: string): Promise<StoredSearch | null> {
        const stored = this.searches.get(key);
        return stored ? structuredClone(stored) : null;
    }

    async write(key: string, payload: unknown, fetchedAt: number): Promise<void> {
        this.searches.set(key, structuredClone({ payload, fetchedAt }));
    }

    async index(documents: SearchDocument[]): Promise<void> {
        for (const document of documents) this.documents.set(`${document.kind}:${document.id}`, structuredClone(document));
    }

    async find(kind: SearchDocumentKind, tokens: string[], limit: number): Promise<SearchDocument["payload"][]> {
        const wanted = new Set(tokens);
        return [...this.documents.values()]
            .filter((document) => document.kind === kind)
            .map((document) => ({ document, shared: document.tokens.split(" ").filter((token) => wanted.has(token)).length }))
            .filter((entry) => entry.shared > 0)
            .sort((a, b) => b.shared - a.shared)
            .slice(0, limit)
            .map((entry) => structuredClone(entry.document.payload));
    }
}
