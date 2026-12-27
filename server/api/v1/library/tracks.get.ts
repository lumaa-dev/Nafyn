import { getMediaOfUser, countMediaOfUser } from "~~/server/core/library";
import { getPlaylistById, hasAccess } from "~~/server/core/playlists";
import { parseLibraryListQuery } from "~~/server/utils/libraryListQuery";
import { parsePagination, paginated } from "~~/server/utils/pagination";

defineRouteMeta({
    openAPI: {
        description: "List every track in the requesting user's library, paginated",
        tags: ["library"],
        operationId: "getLibraryTracks",
        parameters: [
            {
                name: "page",
                in: "query",
                required: false,
                description: "1-indexed page number, defaults to 1",
                schema: { type: "integer", minimum: 1, default: 1 }
            },
            {
                name: "limit",
                in: "query",
                required: false,
                description: "Items per page, defaults to 50, capped at 200",
                schema: { type: "integer", minimum: 1, maximum: 200, default: 50 }
            },
            {
                name: "q",
                in: "query",
                required: false,
                description: "Search text: every word has to be found in the title, artist or album",
                schema: { type: "string", maxLength: 100 }
            },
            {
                name: "sort",
                in: "query",
                required: false,
                description: "`added` (recently added, default), `title` (A-Z), `artist` (A-Z) or `released` (newest release first)",
                schema: { type: "string", enum: ["added", "title", "artist", "released"], default: "added" }
            },
            {
                name: "notInPlaylist",
                in: "query",
                required: false,
                description: "ID of a playlist the caller owns or is a member of: leaves out the tracks it already holds (what an \"Add tracks\" list shows)",
                schema: { type: "string", format: "uuid" }
            }
        ],
        responses: {
            "200": {
                description: "",
                content: {
                    "application/json": {
                        schema: {
                            type: "object",
                            required: ["items", "page", "limit", "total", "hasMore"],
                            properties: {
                                items: { type: "array", items: { $ref: "#/components/schemas/MediaRow" } },
                                page: { type: "integer" },
                                limit: { type: "integer" },
                                total: { type: "integer", description: "Total number of items across every page" },
                                hasMore: { type: "boolean", description: "Whether a further page exists" }
                            }
                        }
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
            "404": {
                description: "`notInPlaylist` is not a playlist of the caller's",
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
                    MediaRow: {
                        type: "object",
                        required: [
                            "id",
                            "musicbrainzId",
                            "title",
                            "artistName",
                            "artistMbid",
                            "album",
                            "albumId",
                            "albumType",
                            "coverArt",
                            "releaseDate",
                            "duration",
                            "label",
                            "fingerprint",
                            "amId",
                            "fileSize",
                            "addedAt"
                        ],
                        properties: {
                            id: { type: "string", description: "Nafyn's internal media ID" },
                            musicbrainzId: { type: "string", description: "MusicBrainz recording ID" },
                            title: { type: "string" },
                            artistName: { type: "string" },
                            artistMbid: { type: "string", nullable: true },
                            album: { type: "string", nullable: true },
                            albumId: { type: "string", description: "MusicBrainz release-group ID" },
                            albumType: { type: "string", enum: ["album", "ep"], nullable: true },
                            coverArt: { type: "string", nullable: true },
                            releaseDate: { type: "number", nullable: true, description: "Unix timestamp (seconds)" },
                            duration: { type: "number", description: "Seconds" },
                            label: { type: "string", nullable: true },
                            fingerprint: { type: "string", nullable: true, description: "AcoustID fingerprint" },
                            amId: { type: "string", nullable: true, description: "Apple Music identifier" },
                            fileSize: { type: "number", nullable: true, description: "Bytes" },
                            addedAt: { type: "number", description: "Unix timestamp (milliseconds)" }
                        }
                    }
                }
            }
        }
    },
});

export default defineEventHandler(async (event) => {
  const { sub: userId } = await requireAuthToken(event);
  const pagination = parsePagination(event);
  const options = parseLibraryListQuery(event);

  const { notInPlaylist } = getQuery(event);
  if (typeof notInPlaylist === "string" && notInPlaylist) {
    // what a playlist holds is only for those who can open it
    const playlist = await getPlaylistById(notInPlaylist);
    if (!playlist || !await hasAccess(playlist, userId)) {
      throw createError({ statusCode: 404, statusMessage: "Playlist not found" });
    }
    options.notInPlaylist = playlist.id;
  }

  const [items, total] = await Promise.all([
    getMediaOfUser(userId, pagination.limit, pagination.offset, options),
    countMediaOfUser(userId, options)
  ]);
  return paginated(items, total, pagination);
})
