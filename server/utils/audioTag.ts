import { extname } from "node:path";
import ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";

if (ffmpegPath) {
    ffmpeg.setFfmpegPath(ffmpegPath);
}

const REMUX_TIMEOUT_MS = 5 * 60_000;

export interface AudioTags {
    title: string,
    artist: string,
    album?: string | null,
    trackNumber?: number | null,
    discNumber?: number | null,
    date?: Date | null,
    label?: string | null
}

// SECURITY: every file this remuxes came from somewhere untrusted - a Soulseek peer or a user upload - and
// ffmpeg picks its demuxer by *probing the content*, not by trusting the extension. A file named .mp3 whose
// bytes are an HLS playlist (#EXTM3U) or a concat script would be opened as one, and both can pull other
// files off the local disk into the output. Pinning the demuxer to the format the extension promised makes
// ffmpeg parse the bytes as that format or fail.
const DEMUXER_BY_EXTENSION: Record<string, string> = {
    ".mp3": "mp3",
    ".flac": "flac",
    ".ogg": "ogg",
    ".wav": "wav",
    // it never follows references to other files: ffmpeg keeps `enable_drefs` off by default
    ".m4a": "mov"
};

// An .m4a holds AAC, which every player reads, or ALAC, which only Apple's do: ALAC is written as FLAC (`.flac`
// output), the same samples in a format everybody plays.
function codecOptions(input: string, output: string): string[] {
    if (input !== ".m4a") return ["-codec", "copy"];
    // audio only: an embedded cover or a chapter list is another track in this container
    if (output === ".flac") return ["-map", "0:a:0", "-codec:a", "flac"];
    // the seek table goes first, so that a player has it from the first bytes
    return ["-map", "0:a:0", "-codec", "copy", "-movflags", "+faststart"];
}

// remuxes (no re-encode, see codecOptions for the one exception) `inputPath` into `outputPath` with fresh metadata from MusicBrainz, dropping whatever tags the source file came with
export function tagAudioFile(inputPath: string, outputPath: string, tags: AudioTags): Promise<void> {
    return new Promise((resolve, reject) => {
        const extension = extname(inputPath).toLowerCase();
        const demuxer = DEMUXER_BY_EXTENSION[extension];
        if (!demuxer) {
            reject(new Error(`Refusing to remux an unsupported audio format (${extension})`));
            return;
        }

        // fluent-ffmpeg only splits space-containing args when outputOptions() is called
        // with a single array argument (legacy compat mode) - passing each option as its
        // own argument (spread) disables that and keeps metadata values like "Daft Punk" intact
        const command = ffmpeg(inputPath).inputFormat(demuxer).outputOptions(
            "-map_metadata", "-1",
            ...codecOptions(extension, extname(outputPath).toLowerCase()),
            "-metadata", `title=${tags.title}`,
            "-metadata", `artist=${tags.artist}`
        );

        if (tags.album) command.outputOptions("-metadata", `album=${tags.album}`);
        if (tags.trackNumber) command.outputOptions("-metadata", `track=${tags.trackNumber}`);
        if (tags.discNumber) command.outputOptions("-metadata", `disc=${tags.discNumber}`);
        if (tags.date) command.outputOptions("-metadata", `date=${tags.date.toISOString().slice(0, 10)}`);
        if (tags.label) command.outputOptions("-metadata", `publisher=${tags.label}`);

        // a remux takes seconds; one that hangs on a broken file would hold the download queue forever
        const timer = setTimeout(() => {
            command.kill("SIGKILL");
            reject(new Error("Writing the audio tags took too long"));
        }, REMUX_TIMEOUT_MS);
        command
            .on("error", (error) => { clearTimeout(timer); reject(error); })
            .on("end", () => { clearTimeout(timer); resolve(); })
            .save(outputPath);
    });
}
