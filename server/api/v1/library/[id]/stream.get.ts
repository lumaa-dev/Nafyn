// serves an owned track's audio file with HTTP Range support, so <audio> can progressively buffer instead of downloading the whole file upfront
import type { H3Event } from "h3";
import { createReadStream, type ReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { extname } from "node:path";
import { findPlayableEntry } from "~~/server/core/library";
import { verifyAuthToken } from "~~/server/utils/jwt";
import { beginStream } from "~~/server/utils/activity";
import { streamResponse } from "~~/server/utils/streamResponse";
import { getSeekableCopy } from "~~/server/utils/seekableAudio";

const MIME_TYPES: Record<string, string> = {
    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".ogg": "audio/ogg",
    ".opus": "audio/opus",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".wav": "audio/wav"
};

// A player reads a song in many ranged requests (the mobile apps ten seconds at a time), and each one used to ask the
// database again who may play it. The answer is kept for a few seconds: long enough to cover a song's chunks in a
// burst, short enough that a track taken out of a library or playlist stops playing almost at once (and a deleted
// file is still caught by the stat below).
const ACCESS_TTL_MS = 15_000;
const ACCESS_MAX = 2_000;
const accessCache = new Map<string, { entry: NonNullable<Awaited<ReturnType<typeof findPlayableEntry>>>, expiresAt: number }>();

async function playableEntry(userId: string, mediaId: string) {
    const key = `${userId}:${mediaId}`;
    const hit = accessCache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.entry;

    const entry = await findPlayableEntry(userId, mediaId);
    if (entry) {
        if (accessCache.size >= ACCESS_MAX) accessCache.delete(accessCache.keys().next().value!);
        accessCache.set(key, { entry, expiresAt: Date.now() + ACCESS_TTL_MS });
    } else {
        accessCache.delete(key);
    }
    return entry;
}

// while the response is open, background jobs hold back (utils/activity.ts)
async function sendAudio(event: H3Event, file: ReadStream): Promise<void> {
    const endStream = beginStream();
    try {
        await streamResponse(event, file);
    } finally {
        endStream();
    }
}

defineRouteMeta({
    openAPI: {
        description: "Stream an owned track's audio file, with HTTP Range support for progressive playback. Since <audio>/<video> elements can't set custom headers, the token may be passed as a `?token=` query param instead of an Authorization header",
        tags: ["library"],
        operationId: "streamTrack",
        parameters: [
            {
                name: "id",
                in: "path",
                required: true,
                description: "Media ID",
                schema: { type: "string" }
            },
            {
                name: "token",
                in: "query",
                required: false,
                description: "Auth token, as a fallback for clients that can't set the Authorization header",
                schema: { type: "string" }
            },
            {
                name: "seekable",
                in: "query",
                required: false,
                description: "`1` serves MP3, AAC and FLAC repackaged (no re-encode) in a QuickTime / MP4 container, which carries a seek table: players then seek to the exact time. Other formats are served as they are",
                schema: { type: "string", enum: ["1"] }
            },
            {
                name: "Range",
                in: "header",
                required: false,
                description: "Standard HTTP byte-range header, e.g. `bytes=0-1023`",
                schema: { type: "string" }
            }
        ],
        responses: {
            "200": {
                description: "Full file contents",
                content: {
                    "audio/mpeg": { schema: { type: "string", format: "binary" } },
                    "audio/flac": { schema: { type: "string", format: "binary" } },
                    "audio/ogg": { schema: { type: "string", format: "binary" } },
                    "audio/mp4": { schema: { type: "string", format: "binary" } },
                    "audio/wav": { schema: { type: "string", format: "binary" } },
                    "application/octet-stream": { schema: { type: "string", format: "binary" } }
                }
            },
            "206": {
                description: "Partial content for the requested byte range"
            },
            "400": {
                description: "Missing media ID",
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
            "404": {
                description: "Track not found in your library",
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/NuxtError" }
                    }
                }
            },
            "416": {
                description: "Invalid or unsatisfiable Range header",
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/NuxtError" }
                    }
                }
            }
        }
    },
});

export default defineEventHandler(async (event) => {
    // <audio>/<video> elements can't set custom headers, so accept the token as a query param here as a fallback
    const authHeader: string | undefined = getHeader(event, "Authorization");

    const query = getQuery(event);
    let token = authHeader ? authHeader : (typeof query.token == "string" ? query.token : null);

    if (!token) {
        throw createError({ statusCode: 401, statusMessage: "Not authenticated" });
    }

    token = token.startsWith("Bearer ") ? token.slice("Bearer ".length).trim() : token

    let userId: string;
    try {
        userId = (await verifyAuthToken(token)).sub;
    } catch {
        throw createError({ statusCode: 401, statusMessage: "Invalid or expired token" });
    }

    const mediaId = getRouterParam(event, "id");
    if (!mediaId) {
        throw createError({ statusCode: 400, statusMessage: "Missing media ID" });
    }

    const entry = await playableEntry(userId, mediaId);
    if (!entry) {
        throw createError({ statusCode: 404, statusMessage: "Track not found in your library" });
    }

    // the row can outlive the file on disk (manual deletion, a half-finished download). Report that as a
    // plain 404 rather than letting an ENOENT escape as a 500 carrying a filesystem path in its message.
    let fileSize: number;
    try {
        fileSize = (await stat(entry.filePath)).size;
    } catch {
        throw createError({ statusCode: 404, statusMessage: "Track file is missing" });
    }
    let filePath = entry.filePath;
    let mime = MIME_TYPES[extname(filePath).toLowerCase()] ?? "application/octet-stream";

    // every request for one song must name the same flavour: the byte ranges of the two don't line up
    if (query.seekable === "1") {
        const copy = await getSeekableCopy(filePath);
        if (copy) ({ path: filePath, size: fileSize, mime } = copy);
    }

    setResponseHeader(event, "Accept-Ranges", "bytes");
    setResponseHeader(event, "Content-Type", mime);
    setResponseHeader(event, "Cache-Control", "private, max-age=3600");

    const range = getHeader(event, "Range");
    if (!range) {
        setResponseHeader(event, "Content-Length", fileSize);
        return sendAudio(event, createReadStream(filePath));
    }

    const match = /bytes=(\d*)-(\d*)/.exec(range);
    if (!match || (!match[1] && !match[2])) {
        throw createError({ statusCode: 416, statusMessage: "Invalid Range header" });
    }

    // a suffix range longer than the file ("bytes=-999999999") means the whole file, not a negative offset
    // (which createReadStream rejects with an unhandled 500)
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

    return sendAudio(event, createReadStream(filePath, { start, end }));
});
