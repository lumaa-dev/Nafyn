import type { ArtistInfo } from "./ArtistInfo";
import type { MediaInfo } from "./MediaInfo";

export type SearchKind = "album" | "artist" | "track";

// One row of a search (GET /api/v1/search `results`), in the order MusicBrainz gave them.
export interface SearchEntry {
    kind: SearchKind,
    // MusicBrainz' own score (0..1). Kept because the apps already installed can't read a row without it
    relevance: number,
    // the track or album, when `kind` is `track` or `album`; null for an artist
    media: Omit<MediaInfo, "relations"> | null,
    // the artist, when `kind` is `artist`; null otherwise
    artist: ArtistInfo | null
}
