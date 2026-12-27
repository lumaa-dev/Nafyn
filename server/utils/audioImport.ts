// manual audio import: validating a user-uploaded audio file and reading what the file itself already knows.
//
// The download pipeline gets its metadata from MusicBrainz, so it never needed this. A manual import has no
// MusicBrainz entry at all - the user is the source of truth - but the file's own tags and its real duration
// make a much better starting point for the import form than an empty one, and the duration in particular
// should never be taken from the client (the player, scrobbling and insights all key off it).
import { parseBuffer, type IAudioMetadata } from "music-metadata";
import { extname } from "node:path";

// what the download pipeline accepts, plus .m4a: it streams through the same code paths
export const IMPORT_EXTENSIONS = [".mp3", ".flac", ".ogg", ".wav", ".m4a"];
export const MAX_IMPORT_BYTES = 200 * 1024 * 1024;

const MIME_BY_EXTENSION: Record<string, string> = {
    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".ogg": "audio/ogg",
    ".wav": "audio/wav",
    ".m4a": "audio/mp4"
};

// the other names browsers and phones give the same formats
const MIME_ALIASES: Record<string, string> = {
    "audio/mp3": ".mp3",
    "audio/x-flac": ".flac",
    "audio/x-wav": ".wav",
    "audio/wave": ".wav",
    "audio/x-m4a": ".m4a",
    "audio/m4a": ".m4a"
};

export interface ProbedAudio {
    /** Seconds, rounded - read from the decoded stream, never from the uploader. */
    duration: number,
    title: string | null,
    artist: string | null,
    album: string | null,
    trackNumber: number | null,
    year: number | null,
    /** What the audio is stored in: `.flac` for an .m4a holding ALAC (audioTag.ts converts it), else unchanged. */
    storedExtension: string,
    /** Embedded cover art, if the file carries one. */
    picture: Buffer | null
}

// SECURITY: a client-supplied filename is only ever trusted for its extension (same rule as the Soulseek
// pipeline), and even that is checked against the allowlist rather than used as-is - the file Nafyn writes
// is named from Nafyn's own data, so a crafted name can't traverse or spoof a type.
export function importExtension(fileName: string | undefined, mimeType: string | undefined): string {
    const fromName = extname((fileName ?? "").replace(/\\/g, "/")).toLowerCase();
    if (IMPORT_EXTENSIONS.includes(fromName)) return fromName;

    const mime = (mimeType ?? "").toLowerCase();
    const fromMime = Object.entries(MIME_BY_EXTENSION).find(([, known]) => known === mime)?.[0] ?? MIME_ALIASES[mime];
    if (fromMime) return fromMime;

    throw createError({
        statusCode: 400,
        statusMessage: `Unsupported audio format (accepted: ${IMPORT_EXTENSIONS.join(", ")})`
    });
}

// parses the uploaded bytes as audio. Doubles as the "is this actually an audio file" check: anything
// music-metadata can't decode a stream out of is rejected before it ever reaches disk.
export async function probeAudioBuffer(buffer: Buffer, extension: string): Promise<ProbedAudio> {
    if (buffer.length === 0) {
        throw createError({ statusCode: 400, statusMessage: "Audio file is empty" });
    }
    if (buffer.length > MAX_IMPORT_BYTES) {
        throw createError({ statusCode: 413, statusMessage: `Audio file is too large (max ${Math.round(MAX_IMPORT_BYTES / 1024 / 1024)} MB)` });
    }

    let metadata: IAudioMetadata;
    try {
        metadata = await parseBuffer(buffer, { mimeType: MIME_BY_EXTENSION[extension] });
    } catch {
        throw createError({ statusCode: 400, statusMessage: "Could not read that file as audio" });
    }

    const duration = metadata.format.duration;
    if (!duration || !Number.isFinite(duration) || duration <= 0) {
        throw createError({ statusCode: 400, statusMessage: "Could not determine the audio's duration" });
    }

    // an .m4a is a container: AAC and ALAC are music files, anything else (a protected purchase, Dolby) is something
    // most players can't play
    const codec = metadata.format.codec ?? "";
    if (extension === ".m4a" && !/aac|alac/i.test(codec)) {
        throw createError({ statusCode: 400, statusMessage: "Unsupported .m4a file (AAC or ALAC audio only)" });
    }

    const picture = metadata.common.picture?.[0]?.data;

    return {
        duration: Math.round(duration),
        title: metadata.common.title ?? null,
        artist: metadata.common.artist ?? metadata.common.albumartist ?? null,
        album: metadata.common.album ?? null,
        trackNumber: metadata.common.track?.no ?? null,
        year: metadata.common.year ?? null,
        storedExtension: extension === ".m4a" && /alac/i.test(codec) ? ".flac" : extension,
        picture: picture ? Buffer.from(picture) : null
    };
}
