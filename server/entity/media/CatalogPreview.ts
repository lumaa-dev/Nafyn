export type CatalogKind = "track" | "album" | "artist";

// what the link preview of a catalog page (/t, /a, /ar) says: public MusicBrainz metadata only, never anything about
// an account or a library. Filled by the page from its own data, or by server/utils/linkPreview.ts for a crawler.
export interface CatalogPreview {
    kind: CatalogKind,
    id: string,
    // the release `?release=` asked for, when the album is not shown on its standard one
    releaseId: string | null,
    title: string,
    // null for an artist
    artist: { id: string | null, name: string } | null,
    album: { id: string | null, title: string } | null,
    type: "album" | "ep" | null,
    // as MusicBrainz knows it: "2010-11-02", "2010-11" or "2010"
    releaseDate: string | null,
    // seconds, 0 when unknown
    duration: number,
    label: string | null,
    // an artist's biography, an album's disambiguation
    text: string | null,
    listeners: number | null,
    // either spelling of a cover, or an absolute https URL
    image: string | null,
    // an album's tracks in order, an artist's albums and EPs newest first; may be cut, `itemTotal` is the whole count
    items: CatalogPreviewItem[],
    itemTotal: number
}

export interface CatalogPreviewItem {
    id: string,
    title: string,
    // seconds, 0 for a release or when unknown
    duration: number,
    releaseDate: string | null
}
