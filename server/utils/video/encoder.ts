// the ffmpeg end of the pipe: raw frames in, an H.264/AAC MP4 out. The argument list is built by a pure function
// (`buildFfmpegArgs`, tested), the process handled by `FfmpegEncoder` (backpressure, abort, readable errors).
import { type ChildProcess, spawn } from "node:child_process";
import ffmpegPath from "ffmpeg-static";
import { type AudioClip, AUDIO_SAMPLE_RATE, buildAudioFilter } from "./audio";

export interface EncoderOptions {
    width: number,
    height: number,
    fps: number,
    /** seconds; the output is cut to exactly this */
    duration: number,
    output: string,
    audio?: AudioClip[],
    /** x264 quality, lower is better (default 20) */
    crf?: number,
    preset?: string,
    audioBitrate?: string,
    /** ffmpeg threads: a self-hosted Nafyn shares its CPU, so the default is 2 */
    threads?: number
}

export function ffmpegBinary(): string {
    if (!ffmpegPath) throw new Error("the bundled ffmpeg binary is missing");
    return ffmpegPath;
}

/** The full ffmpeg argument list (without the binary). Raw RGBA frames arrive on stdin. */
export function buildFfmpegArgs(options: EncoderOptions): string[] {
    const clips = options.audio ?? [];
    const args = [
        "-y", "-hide_banner", "-loglevel", "error", "-nostdin",
        "-threads", String(options.threads ?? 2),
        "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${options.width}x${options.height}`, "-framerate", String(options.fps), "-i", "pipe:0"
    ];

    for (const clip of clips) {
        // seeking before the input is fast and accurate enough for an excerpt; -t keeps ffmpeg from reading the rest
        args.push("-ss", String(clip.sourceStart ?? 0), "-t", String(clip.duration), "-i", clip.path);
    }

    if (clips.length > 0) {
        args.push("-filter_complex", buildAudioFilter(clips, options.duration), "-map", "0:v", "-map", "[aout]");
    } else {
        // no excerpt (none of the tracks is playable): a silent track keeps the file valid for every player
        args.push("-f", "lavfi", "-t", String(options.duration), "-i", `anullsrc=channel_layout=stereo:sample_rate=${AUDIO_SAMPLE_RATE}`, "-map", "0:v", "-map", "1:a");
    }

    args.push(
        "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
        "-c:v", "libx264", "-preset", options.preset ?? "veryfast", "-crf", String(options.crf ?? 20),
        "-r", String(options.fps), "-g", String(options.fps * 2),
        "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
        "-c:a", "aac", "-b:a", options.audioBitrate ?? "160k", "-ar", String(AUDIO_SAMPLE_RATE), "-ac", "2",
        "-t", String(options.duration),
        "-movflags", "+faststart",
        options.output
    );
    return args;
}

export class FfmpegEncoder {
    private readonly child: ChildProcess;
    private stderr = "";
    private readonly exited: Promise<void>;
    private failed: Error | null = null;

    constructor(options: EncoderOptions) {
        this.child = spawn(ffmpegBinary(), buildFfmpegArgs(options), { stdio: ["pipe", "ignore", "pipe"] });
        this.child.stderr?.on("data", (chunk: Buffer) => { this.stderr = (this.stderr + chunk.toString()).slice(-4000); });
        // a dead ffmpeg closes stdin: the write error is reported through `exited`, not as an unhandled event
        this.child.stdin?.on("error", () => {});
        this.exited = new Promise((resolve, reject) => {
            this.child.on("error", (error) => { this.failed = error; reject(error); });
            this.child.on("close", (code, signal) => {
                if (code === 0) resolve();
                else {
                    this.failed = new Error(`ffmpeg exited with ${code ?? signal}: ${this.stderr.trim().split("\n").slice(-3).join(" | ")}`);
                    reject(this.failed);
                }
            });
        });
        // rejections are surfaced by finish()/write(); this keeps one that arrives early from being "unhandled"
        this.exited.catch(() => {});
    }

    /** writes one raw frame, waiting when ffmpeg is not keeping up (backpressure) */
    async write(frame: Buffer): Promise<void> {
        if (this.failed) throw this.failed;
        const stdin = this.child.stdin;
        if (!stdin || stdin.destroyed) throw this.failed ?? new Error("ffmpeg is not accepting frames");
        if (!stdin.write(frame)) {
            await new Promise<void>((resolve, reject) => {
                const done = () => { stdin.off("drain", done); stdin.off("close", done); resolve(); };
                stdin.once("drain", done);
                stdin.once("close", done);
                this.exited.catch(reject);
            });
        }
        if (this.failed) throw this.failed;
    }

    /** no more frames: waits for ffmpeg to finish the file */
    async finish(): Promise<void> {
        this.child.stdin?.end();
        await this.exited;
    }

    /** stops ffmpeg now (the output file is left for the caller to delete) */
    kill(): void {
        this.child.kill("SIGKILL");
    }
}
