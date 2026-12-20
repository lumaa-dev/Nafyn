// pure rules of Featured Tracks (core/featured.ts), shared with the web client and run under `bun test`

/** the virtual id of the Featured Tracks playlist: never a `playlists` row, never a UUID */
export const FEATURED_PLAYLIST_ID = "featured";
/** the longest title a featured track can be given, in characters (code points) */
export const FEATURED_TITLE_MAX = 120;

export function isFeaturedPlaylistId(value: unknown): boolean {
    return value === FEATURED_PLAYLIST_ID;
}

/** a title as stored: inner whitespace collapsed, trimmed, non-empty, at most FEATURED_TITLE_MAX characters */
export function normalizeFeaturedTitle(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const title = raw.replace(/\s+/g, " ").trim();
    if (title.length === 0 || [...title].length > FEATURED_TITLE_MAX) return null;
    return title;
}
