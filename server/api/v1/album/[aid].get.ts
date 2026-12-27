import type { IRelease, IReleaseGroup } from "musicbrainz-api";
import { getMusicBrainzRepository, parseReleaseDate } from "~~/server/utils/musicbrainz";
import { hasFrontCover, isOfficialRelease, pickReleaseForGroup } from "~~/server/utils/release";
import { trackPosition } from "~~/server/utils/trackPosition";
import { sortableDate } from "~~/server/utils/search/filters";
import type { AlbumDetail, AlbumRelease, DiscInfo } from "~~/server/entity/media/AlbumDetail";
import type { TrackInfo } from "~~/server/entity/media/TrackInfo";
import type { ArtistInfo } from "~~/server/entity/media/ArtistInfo";
import { findMediaByIdentity, findOwnedMediaByIdentity } from "~~/server/core/library";
import { buildIdentity } from "~~/server/utils/mediaIdentity";
import { hasActiveRequest } from "~~/server/core/requests";
import { isSubscribed } from "~~/server/core/releaseSubscriptions";
import { isReleased, normalizeReleaseDate } from "~~/server/utils/releaseDate";
import { assertMbid, isUuid } from "~~/server/utils/ids";
import { getImageColorsWithin } from "~~/server/utils/imageColors";
import { musicBrainzHttpError } from "~~/server/utils/musicbrainzHttp";
import { enforceUpstreamLookupLimit } from "~~/server/utils/rateLimit";

defineRouteMeta({
    openAPI: {
        description: "Get full album/EP details (tracklist, artist, cover art) from a MusicBrainz release-group ID, with per-track library/request status for the requesting user. `releases` lists the other releases of the release-group (Deluxe, other countries, reissues) and `release` shows one of them",
        tags: ["album"],
        operationId: "getAlbum",
        parameters: [
            {
                name: "aid",
                in: "path",
                required: true,
                description: "MusicBrainz release-group ID",
                schema: { type: "string" }
            },
            {
                name: "release",
                in: "query",
                required: false,
                description: "MusicBrainz release ID, one of `releases`: show that release (its tracklist, label, cover) instead of the standard edition. An ID that is not a release of this album is ignored",
                schema: { type: "string" }
            }
        ],
        responses: {
            "200": {
                description: "",
                content: {
                    "application/json": {
                        schema: {
                            $ref: "#/components/schemas/AlbumDetail"
                        }
                    }
                }
            },
            "400": {
                description: "Missing album ID",
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/NuxtError" }
                    }
                }
            },
            "401": {
                description: "Not authenticated",
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/NuxtError" }
                    }
                }
            },
            "503": {
                description: "MusicBrainz is busy or unreachable: this says nothing about the ID, ask again after Retry-After seconds",
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/NuxtError" }
                    }
                }
            },
            "404": {
                description: "No album/release found for that ID",
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/NuxtError" }
                    }
                }
            }
        },
        $global: {
            components: {
                schemas: {
                    ArtistInfo: {
                        type: "object",
                        required: ["name", "musicbrainzId", "description", "image"],
                        properties: {
                            name: { type: "string" },
                            musicbrainzId: { type: "string" },
                            description: { type: "string", nullable: true },
                            image: { type: "string", nullable: true }
                        }
                    },
                    TrackInfo: {
                        type: "object",
                        required: ["id", "title", "trackNumber", "discNumber", "duration", "releaseDate", "released", "inLibrary", "requested", "mediaId"],
                        properties: {
                            id: { type: "string", description: "MusicBrainz recording ID" },
                            title: { type: "string" },
                            trackNumber: { type: "number", description: "Position within its disc - a multi-disc album repeats the numbers once per disc" },
                            discNumber: { type: "number", description: "The disc the track is on; see `discs` on the album" },
                            duration: { type: "number", description: "Seconds" },
                            releaseDate: { type: "string", format: "date-time", nullable: true },
                            released: { type: "boolean", description: "Whether the release date has already passed" },
                            inLibrary: { type: "boolean", description: "Whether the requesting user already has this track - under this MusicBrainz ID or another one for the same song (merged ID, same ISRC, or same title + artist + duration)" },
                            requested: { type: "boolean", description: "Whether the requesting user has a request for this track that is waiting or being processed" },
                            mediaId: { type: "string", nullable: true, description: "Nafyn's internal media ID, if this recording has been downloaded by anyone" }
                        }
                    },
                    DiscInfo: {
                        type: "object",
                        required: ["number", "title"],
                        properties: {
                            number: { type: "number" },
                            title: { type: "string", nullable: true, description: "The disc's own title in MusicBrainz; null when it has none, in which case clients show \"Disc {number}\"" }
                        }
                    },
                    AlbumRelease: {
                        type: "object",
                        required: ["id", "title", "disambiguation", "date", "country", "format", "trackCount", "coverArt", "selected"],
                        properties: {
                            id: { type: "string", description: "MusicBrainz release ID" },
                            title: { type: "string" },
                            disambiguation: { type: "string", nullable: true, description: "Shown as the description of the release" },
                            date: { type: "string", nullable: true, description: "\"2010-11-02\", \"2010-11\" or \"2010\"" },
                            country: { type: "string", nullable: true },
                            format: { type: "string", nullable: true },
                            trackCount: { type: "number" },
                            coverArt: { type: "string", nullable: true, description: "The release's own front cover; null when it has none" },
                            selected: { type: "boolean" }
                        }
                    },
                    AlbumDetail: {
                        type: "object",
                        required: ["id", "releaseId", "isDefaultRelease", "releases", "title", "artist", "type", "coverArt", "imageColors", "textColor", "releaseDate", "releaseDatePrecision", "released", "subscribed", "requested", "inLibrary", "description", "label", "discs", "tracks"],
                        properties: {
                            id: { type: "string", description: "MusicBrainz release-group ID" },
                            releaseId: { type: "string", description: "MusicBrainz release ID for the selected release" },
                            isDefaultRelease: { type: "boolean", description: "false when `release` picked a release other than the standard one. The album can then only be requested track by track (an album request downloads the standard edition)" },
                            releases: { type: "array", items: { $ref: "#/components/schemas/AlbumRelease" }, description: "Every official release of the release-group, oldest first; exactly one has `selected: true`" },
                            title: { type: "string" },
                            artist: {
                                type: ["object", "string"],
                                oneOf: [
                                    { $ref: "#/components/schemas/ArtistInfo" },
                                    { type: "string" }
                                ]
                            },
                            type: { type: "string", enum: ["album", "ep"], nullable: true },
                            coverArt: { type: "string", nullable: true },
                            imageColors: { type: "array", items: { type: "string" }, description: "Dominant colors extracted from `coverArt`, most-dominant first" },
                            textColor: { type: "string", description: "Black or white, whichever contrasts best (WCAG) against `imageColors[0]`" },
                            releaseDate: { type: "string", format: "date-time", nullable: true },
                            releaseDatePrecision: { type: "string", enum: ["day", "month", "year"], nullable: true, description: "How much of releaseDate MusicBrainz actually knows; a partial date is padded to its first day" },
                            released: { type: "boolean", description: "false while the release date hasn't started anywhere yet - unreleased albums can't be requested" },
                            subscribed: { type: "boolean", description: "Whether the caller follows this upcoming album (POST /api/v1/subscriptions)" },
                            requested: { type: "boolean", description: "Whether the caller has a request for this album that is waiting or being processed - false again once it completed, failed or was denied" },
                            inLibrary: { type: "boolean", description: "Whether every track of the album is already in the caller's library, in which case it can't be requested (POST /api/v1/request returns 409)" },
                            description: { type: "string", nullable: true },
                            label: { type: "string", nullable: true },
                            discs: {
                                type: "array",
                                items: { $ref: "#/components/schemas/DiscInfo" },
                                description: "One entry per disc, in order. Only show disc headers when there is more than one"
                            },
                            tracks: {
                                type: "array",
                                items: { $ref: "#/components/schemas/TrackInfo" }
                            }
                        }
                    }
                }
            }
        }
    },
});

// a release-group can hold hundreds of regional reissues; the picker is not a catalogue
const MAX_RELEASES = 60;

export default defineEventHandler(async (event): Promise<AlbumDetail> => {
    const { sub: userId } = await requireAuthToken(event);
    enforceUpstreamLookupLimit(event, userId);

    // SECURITY: see the note in track/[tid].get.ts - this reaches an upstream MusicBrainz REST path
    const aid = assertMbid(getRouterParam(event, "aid"), "album ID");

    const client = getMusicBrainzRepository();

    // `isrcs` feeds the per-track "already in library" match
    const browseReleases = (id: string) => client.browse("release", { "release-group": id }, ["recordings", "artist-credits", "labels", "media", "url-rels", "isrcs"]);
    // both at once: the second one does not wait for the first one's retries
    const early = browseReleases(aid);
    early.catch(() => undefined); // handled below, once the lookup says whether it was the right question

    const releaseGroup: IReleaseGroup = await client.lookup("release-group", aid, ["artist-credits"]).catch((error) => {
        throw musicBrainzHttpError(event, error, "No album with ID " + aid);
    });

    // a merged-away release-group MBID still resolves on lookup but has no releases of its own: those are browsed
    // by the id the lookup returned, not the one in the URL
    const browsed = await (releaseGroup.id === aid ? early : browseReleases(releaseGroup.id)).catch((error) => {
        throw musicBrainzHttpError(event, error, "No release found for album " + aid);
    });
    // every Nafyn surface that resolves a release group into a concrete release goes through
    // pickReleaseForGroup, so the tracklist shown here is exactly the one the download pipeline will tag
    // against - and it is the official standard edition, not a promo/bootleg or a +45-track digital deluxe
    const standard: IRelease | undefined = pickReleaseForGroup(releaseGroup, browsed.releases);
    if (!standard) {
        throw createError({ statusCode: 404, message: "No release found for album " + aid });
    }
    // `?release=` shows another release of the group; one that is not in it is ignored, not an error
    const wanted = getQuery(event).release;
    const chosen = isUuid(wanted) ? browsed.releases.find((candidate) => candidate.id === wanted.toLowerCase()) : undefined;
    const release: IRelease = chosen ?? standard;
    const isDefaultRelease = release.id === standard.id;

    const primaryType = releaseGroup["primary-type"]?.toLowerCase();
    const type = primaryType === "album" || primaryType === "ep" ? primaryType : null;
    const releaseDate = parseReleaseDate(releaseGroup["first-release-date"]);
    const released = isReleased(releaseDate);
    const label = release["label-info"]?.[0]?.label?.name ?? null;
    const credit = releaseGroup["artist-credit"]?.[0]?.artist;

    const artist: ArtistInfo | string = credit ? { name: credit.name, musicbrainzId: credit.id, description: credit.disambiguation || null, image: null } : "Unknown Artist";

    // a track's own recording can carry an earlier/later first-release-date than the album
    // (staggered singles/rollouts); fall back to the album's date when the recording has none
    const tracks: TrackInfo[] = [];
    const discs: DiscInfo[] = [];
    for (const [mediumIndex, medium] of (release.media ?? []).entries()) {
        const discNumber = medium.position ?? mediumIndex + 1;
        discs.push({ number: discNumber, title: medium.title?.trim() || null });
        for (const [trackIndex, track] of (medium.tracks ?? []).entries()) {
            const trackReleaseDate = parseReleaseDate(track.recording?.["first-release-date"]) ?? releaseDate;
            // same identity match as POST /api/v1/request and the download pipeline, so a track shown as
            // missing here is exactly one a request would download
            const trackArtist = track["artist-credit"]?.[0]?.artist ?? credit;
            const identity = buildIdentity({
                mbids: [track.recording.id],
                isrcs: track.recording.isrcs,
                title: track.title,
                artistMbid: trackArtist?.id,
                artistName: trackArtist?.name ?? "Unknown Artist",
                duration: track.length ? track.length / 1000 : 0
            });
            const owned = await findOwnedMediaByIdentity(userId, identity);
            const media = owned?.media ?? (await findMediaByIdentity(identity))[0] ?? null;
            const inLibrary = owned != null;
            const requested = await hasActiveRequest(userId, track.recording.id);

            tracks.push({
                id: track.recording.id,
                title: track.title,
                trackNumber: trackPosition(track, medium, trackIndex) ?? trackIndex + 1,
                discNumber,
                duration: track.length ? Math.round(track.length / 1000) : 0,
                releaseDate: trackReleaseDate,
                released: isReleased(trackReleaseDate),
                inLibrary,
                requested,
                mediaId: media?.id ?? null
            });
        }
    }

    // the release's own cover when one was asked for and it has one, else the album's
    const coverArt = chosen && !isDefaultRelease && hasFrontCover(release)
        ? `https://coverartarchive.org/release/${release.id}/front-500`
        : `https://coverartarchive.org/release-group/${releaseGroup.id}/front-500`;
    const { imageColors, textColor } = await getImageColorsWithin({ coverArtUrl: coverArt });

    const releases: AlbumRelease[] = browsed.releases
        .filter((candidate) => isOfficialRelease(candidate) || candidate.id === release.id)
        .sort((a, b) => sortableDate(a.date).localeCompare(sortableDate(b.date)) || a.id.localeCompare(b.id))
        .slice(0, MAX_RELEASES)
        .map((candidate) => ({
            id: candidate.id,
            title: candidate.title,
            disambiguation: candidate.disambiguation?.trim() || null,
            date: candidate.date || null,
            country: candidate.country || null,
            format: [...new Set((candidate.media ?? []).map((medium) => medium.format).filter((format): format is string => !!format))].join(" + ") || null,
            trackCount: (candidate.media ?? []).reduce((total, medium) => total + (medium["track-count"] ?? medium.tracks?.length ?? 0), 0),
            coverArt: hasFrontCover(candidate) ? `https://coverartarchive.org/release/${candidate.id}/front-250` : null,
            selected: candidate.id === release.id
        }));

    return {
        id: releaseGroup.id,
        releaseId: release.id,
        isDefaultRelease,
        releases,
        title: chosen && !isDefaultRelease && release.title?.trim() ? release.title : releaseGroup.title,
        artist,
        type,
        coverArt,
        imageColors,
        textColor,
        releaseDate,
        releaseDatePrecision: normalizeReleaseDate(releaseGroup["first-release-date"])?.precision ?? null,
        released,
        subscribed: released ? false : await isSubscribed(userId, releaseGroup.id),
        requested: await hasActiveRequest(userId, [aid, releaseGroup.id]),
        inLibrary: tracks.length > 0 && tracks.every((track) => track.inLibrary),
        description: (chosen && !isDefaultRelease ? release.disambiguation : null) || releaseGroup.disambiguation || null,
        label,
        discs,
        tracks
    };
});
