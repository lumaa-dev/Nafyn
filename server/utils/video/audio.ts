// audio for a video: excerpts of audio files (the user's own library) placed on the timeline, faded and mixed.
// Pure functions only - the ffmpeg argument list they produce is in encoder.ts, and both are tested without running ffmpeg.

export interface AudioClip {
    /** an audio file on this machine */
    path: string,
    /** where the clip starts on the video's timeline, seconds */
    start: number,
    /** how long it plays, seconds */
    duration: number,
    /** where in the file it starts reading, seconds (default 0) */
    sourceStart?: number,
    fadeIn?: number,
    fadeOut?: number,
    /** linear gain (default 1) */
    volume?: number
}

/**
 * Where to start an excerpt of `length` seconds in a file `fileDuration` seconds long: `ratio` of the way in (past
 * an intro, inside the part people recognise), pulled back so the excerpt never runs past the end. A file shorter
 * than the excerpt starts at 0. An unknown (0) duration also starts at 0.
 */
export function excerptStart(fileDuration: number, length: number, ratio = 0.3): number {
    if (!(fileDuration > 0)) return 0;
    const wanted = fileDuration * ratio;
    return Math.max(0, Math.min(wanted, fileDuration - length));
}

/** `volume`, `afade` and `adelay` need plain numbers in a fixed notation */
function seconds(n: number): string {
    return (Math.round(n * 1000) / 1000).toString();
}

export const AUDIO_SAMPLE_RATE = 44_100;

/**
 * The ffmpeg `-filter_complex` that turns inputs `firstInput`.. (one per clip, each an already seeked and trimmed
 * excerpt) into one stereo track `[aout]` exactly `totalDuration` long: every clip resampled, faded, delayed to its
 * place on the timeline, then summed and limited so overlapping clips (a crossfade) cannot clip.
 */
export function buildAudioFilter(clips: AudioClip[], totalDuration: number, firstInput = 1): string {
    if (clips.length === 0) return "";

    const chains = clips.map((clip, i) => {
        const fadeIn = Math.min(clip.fadeIn ?? 0, clip.duration);
        const fadeOut = Math.min(clip.fadeOut ?? 0, clip.duration);
        const steps = [
            `aresample=${AUDIO_SAMPLE_RATE}`,
            "aformat=sample_fmts=fltp:channel_layouts=stereo"
        ];
        if (fadeIn > 0) steps.push(`afade=t=in:st=0:d=${seconds(fadeIn)}`);
        if (fadeOut > 0) steps.push(`afade=t=out:st=${seconds(Math.max(0, clip.duration - fadeOut))}:d=${seconds(fadeOut)}`);
        if (clip.volume !== undefined && clip.volume !== 1) steps.push(`volume=${seconds(clip.volume)}`);
        const delay = Math.max(0, Math.round(clip.start * 1000));
        if (delay > 0) steps.push(`adelay=${delay}:all=1`);
        return `[${firstInput + i}:a]${steps.join(",")}[a${i}]`;
    });

    const inputs = clips.map((_, i) => `[a${i}]`).join("");
    const mix = clips.length === 1
        ? `${inputs}anull`
        : `${inputs}amix=inputs=${clips.length}:normalize=0:dropout_transition=0`;
    // pad with silence up to the video's length, then cut there: the audio never ends early or runs past the picture
    const tail = `alimiter=limit=0.95,apad,atrim=0:${seconds(totalDuration)}[aout]`;
    return `${chains.join(";")};${mix},${tail}`;
}
