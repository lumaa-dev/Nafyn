// a video as data: scenes played one after another on one timeline, each a function from (time inside the scene)
// to pixels. Transitions live inside scenes (a scene animates itself in and out), which keeps a scene testable on
// its own: draw it at any time and look.
import type { AudioClip } from "./audio";
import type { Ctx } from "./draw";

export interface SceneFrame {
    width: number,
    height: number,
    fps: number,
    /** the scene's own length, seconds */
    duration: number
}

export interface Scene {
    /** for logs and bound-violation reports */
    name: string,
    /** seconds */
    duration: number,
    /** paints the scene at `t` seconds from its start (0..duration) on a context the size of the frame */
    draw(ctx: Ctx, t: number, frame: SceneFrame): void,
    /** how fast things move at `t`, 0 (still) .. 1 (the fastest); decides how much motion blur the frame gets */
    motion?(t: number): number,
    /** audio of the scene, on the scene's own clock (`start` 0 = the scene's first frame) */
    audio?: AudioClip[]
}

export interface Composition {
    width: number,
    height: number,
    fps: number,
    scenes: Scene[],
    /** audio on the whole timeline, besides the scenes' own */
    audio?: AudioClip[]
}

export function compositionDuration(composition: Composition): number {
    return composition.scenes.reduce((sum, scene) => sum + scene.duration, 0);
}

export interface SceneAt { scene: Scene, index: number, start: number, local: number }

/** the scene playing at timeline time `t` (the last one for any time past the end) */
export function sceneAt(composition: Composition, t: number): SceneAt {
    let start = 0;
    for (const [index, scene] of composition.scenes.entries()) {
        const end = start + scene.duration;
        if (t < end || index === composition.scenes.length - 1) {
            return { scene, index, start, local: Math.min(Math.max(t - start, 0), scene.duration) };
        }
        start = end;
    }
    throw new Error("a composition needs at least one scene");
}

/** every clip of the composition on the timeline's clock: the scenes' audio moved to where each scene starts */
export function timelineAudio(composition: Composition): AudioClip[] {
    const clips: AudioClip[] = [...(composition.audio ?? [])];
    let start = 0;
    for (const scene of composition.scenes) {
        for (const clip of scene.audio ?? []) clips.push({ ...clip, start: clip.start + start });
        start += scene.duration;
    }
    return clips;
}
