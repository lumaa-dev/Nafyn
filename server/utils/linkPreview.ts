// The metadata behind the link previews of /t, /a and /ar for a visitor without a login: the crawlers of Discord,
// Slack, iMessage... Those pages need an account, so a crawler can't read them through the API; what it gets here is
// the public MusicBrainz entry only.
//
// SECURITY: this is reachable by anyone, and MusicBrainz answers one request a second for the whole server. So: only
// a cache miss costs anything, misses are rate limited per IP and overall, and they wait in the *bulk* lane, behind
// everything a logged-in person is waiting for. A crawler is not kept waiting past WAIT_MS; the lookup goes on and
// fills the cache for the next one.
import type { IRecording, IRelease, RecordingIncludes } from "musicbrainz-api";
import type { CatalogKind, CatalogPreview } from "../entity/media/CatalogPreview";
import { releaseCategory } from "./artistDiscography";
import { getArtistInfo } from "./artistInfo";
import { resolveArtistImage } from "./artistImage";
import { getSearchDeps } from "./catalogSearch";
import { coverArchiveUrl } from "./coverUrl";
import { getMusicBrainzRepository, TRACK_LOOKUP_INC } from "./musicbrainz";
import { MusicBrainzError, withMusicBrainzContext } from "./musicbrainzRepository";
import { consumeRateLimit } from "./rateLimit";
import { hasFrontCover, pickCanonicalRelease, pickReleaseForGroup } from "./release";

const WAIT_MS = 6_000;
const CACHE_TTL_MS = 60 * 60_000;
const NOT_FOUND_TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 500;
const MAX_ITEMS = 5;
const WINDOW_MS = 60_000;
const MAX_PER_IP = 15;
const MAX_OVERALL = 30;

const cache = new Map<string, { preview: CatalogPreview | null, expiresAtMs: number }>();
const inFlight = new Map<string, Promise<CatalogPreview | null>>();

async function trackPreview(id: string): Promise<CatalogPreview> {
    const recording: IRecording = await getMusicBrainzRepository().lookup("recording", id, TRACK_LOOKUP_INC as RecordingIncludes[]);
    const release = pickCanonicalRelease(recording.releases);
    const group = release?.["release-group"]?.id ?? null;
    const credit = recording["artist-credit"]?.[0]?.artist;

    // the release's own cover (what the page shows), else the album's
    const { cover } = getSearchDeps();
    let image: string | null = null;
    if (release && await cover.hasFront({ releaseId: release.id })) image = coverArchiveUrl("release", release.id, 500);
    else if (group && await cover.hasFront({ releaseId: null, releaseGroupId: group })) image = coverArchiveUrl("release-group", group, 500);

    return {
        kind: "track",
        id: recording.id,
        releaseId: null,
        title: recording.title,
        artist: credit ? { id: credit.id, name: credit.name } : null,
        album: release ? { id: group, title: release.title } : null,
        type: null,
        releaseDate: recording["first-release-date"] || null,
        duration: recording.length ? Math.round(recording.length / 1000) : 0,
        label: null,
        text: null,
        listeners: null,
        image,
        items: [],
        itemTotal: 0
    };
}

async function albumPreview(id: string, releaseId: string | null): Promise<CatalogPreview> {
    const client = getMusicBrainzRepository();
    // the same two requests as GET /api/v1/album/{aid}, so they share their cached answers
    const group = await client.lookup("release-group", id, ["artist-credits"]);
    const browsed = await client.browse("release", { "release-group": group.id }, ["recordings", "artist-credits", "labels", "media", "url-rels", "isrcs"]);
    const standard: IRelease | undefined = pickReleaseForGroup(group, browsed.releases);
    const other = releaseId ? browsed.releases.find((release) => release.id === releaseId && release.id !== standard?.id) : undefined;
    const release = other ?? standard;

    const credit = group["artist-credit"]?.[0]?.artist;
    const primaryType = group["primary-type"]?.toLowerCase();
    const items = (release?.media ?? []).flatMap((medium) => (medium.tracks ?? []).map((track) => ({
        id: track.recording.id,
        title: track.title,
        duration: track.length ? Math.round(track.length / 1000) : 0,
        releaseDate: null
    })));

    return {
        kind: "album",
        id: group.id,
        releaseId: other?.id ?? null,
        title: other?.title?.trim() || group.title,
        artist: credit ? { id: credit.id, name: credit.name } : null,
        album: null,
        type: primaryType === "album" || primaryType === "ep" ? primaryType : null,
        releaseDate: group["first-release-date"] || null,
        duration: 0,
        label: release?.["label-info"]?.[0]?.label?.name ?? null,
        text: other?.disambiguation || group.disambiguation || null,
        listeners: null,
        image: other && hasFrontCover(other)
            ? coverArchiveUrl("release", other.id, 500)
            : browsed.releases.some(hasFrontCover) ? coverArchiveUrl("release-group", group.id, 500) : null,
        items: items.slice(0, MAX_ITEMS),
        itemTotal: items.length
    };
}

async function artistPreview(id: string): Promise<CatalogPreview> {
    const client = getMusicBrainzRepository();
    const artist = await client.lookup("artist", id, ["url-rels"]);
    const [browsed, info, image] = await Promise.all([
        // albums and EPs only, without the bootlegs: that fits one page for nearly every artist, where the whole
        // discography takes several requests. A preview without its releases is still a preview
        client.browse("release-group", { artist: id, type: ["album", "ep"], "release-group-status": "website-default", limit: 100, offset: 0 } as never).catch(() => null),
        getArtistInfo(artist.name, artist.id),
        resolveArtistImage(artist.id, artist.name, artist.relations ?? [])
    ]);
    const page = browsed?.["release-groups"] ?? [];
    // MusicBrainz returns its pages in no useful order: past one page, the newest of it is not the artist's newest
    const complete = ((browsed as { "release-group-count"?: number } | null)?.["release-group-count"] ?? 0) <= page.length;
    // the studio ones, as the page's Albums and EPs categories
    const groups = (complete ? page : [])
        .filter((group) => ["album", "ep"].includes(releaseCategory(group["primary-type"], group["secondary-types"])))
        .sort((a, b) => (b["first-release-date"] ?? "").localeCompare(a["first-release-date"] ?? ""));

    return {
        kind: "artist",
        id: artist.id,
        releaseId: null,
        title: artist.name,
        artist: null,
        album: null,
        type: null,
        releaseDate: null,
        duration: 0,
        label: null,
        text: info.bio,
        listeners: info.listeners,
        image,
        items: groups.slice(0, MAX_ITEMS).map((group) => ({ id: group.id, title: group.title, duration: 0, releaseDate: group["first-release-date"] || null })),
        itemTotal: groups.length
    };
}

function remember(key: string, preview: CatalogPreview | null, ttlMs: number): void {
    cache.delete(key);
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(key, { preview, expiresAtMs: Date.now() + ttlMs });
}

/**
 * The preview of a catalog page, or null: unknown id, too many lookups, MusicBrainz too slow or down. Never throws.
 * `id` and `releaseId` must already be known to be UUIDs (they reach MusicBrainz' URL path).
 */
export async function loadLinkPreview(kind: CatalogKind, id: string, releaseId: string | null, ip: string): Promise<CatalogPreview | null> {
    const key = `${kind}:${id}:${releaseId ?? ""}`;
    const hit = cache.get(key);
    if (hit && hit.expiresAtMs > Date.now()) return hit.preview;

    let pending = inFlight.get(key);
    if (!pending) {
        if (!consumeRateLimit(`link-preview:${ip}`, MAX_PER_IP, WINDOW_MS).allowed) return null;
        if (!consumeRateLimit("link-preview", MAX_OVERALL, WINDOW_MS).allowed) return null;

        pending = withMusicBrainzContext({ lane: "bulk", key: "link-previews" }, () =>
            kind === "track" ? trackPreview(id) : kind === "album" ? albumPreview(id, releaseId) : artistPreview(id)
        ).then((preview) => {
            remember(key, preview, CACHE_TTL_MS);
            return preview;
        }).catch((error) => {
            if (error instanceof MusicBrainzError && error.status === 404) remember(key, null, NOT_FOUND_TTL_MS);
            else console.warn(`[link-preview] ${kind} ${id}: ${(error as Error).message}`);
            return null;
        }).finally(() => inFlight.delete(key));
        inFlight.set(key, pending);
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLate = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), WAIT_MS); });
    return Promise.race([pending, tooLate]).finally(() => clearTimeout(timer));
}
