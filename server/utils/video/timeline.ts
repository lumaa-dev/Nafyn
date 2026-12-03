// keyframe tracks: a value animated over time through a list of (time, value, easing) keys.
import { type EasingFn, type EasingName, ease, lerp } from "./easing";

export interface Keyframe {
    /** seconds */
    t: number,
    value: number,
    /** the curve used to travel from the previous key to this one (default `easeOutCubic`) */
    easing?: EasingName | EasingFn
}

export interface Track {
    /** the value at time `t`: the first key's before it, the last key's after it */
    at(t: number): number,
    readonly start: number,
    readonly end: number,
    /** how fast the value changes at `t`, per second (central difference) - what motion blur reads */
    speedAt(t: number): number
}

export function track(keys: Keyframe[]): Track {
    if (keys.length === 0) throw new Error("a track needs at least one keyframe");
    const sorted = [...keys].sort((a, b) => a.t - b.t);
    const first = sorted[0]!;
    const last = sorted[sorted.length - 1]!;

    const at = (t: number): number => {
        if (t <= first.t) return first.value;
        if (t >= last.t) return last.value;
        for (let i = 1; i < sorted.length; i++) {
            const to = sorted[i]!;
            if (t <= to.t) {
                const from = sorted[i - 1]!;
                const span = to.t - from.t;
                const progress = span <= 0 ? 1 : (t - from.t) / span;
                return lerp(from.value, to.value, ease(to.easing ?? "easeOutCubic", progress));
            }
        }
        return last.value;
    };

    return {
        at,
        start: first.t,
        end: last.t,
        speedAt: (t) => {
            const h = 1 / 240;
            return (at(t + h) - at(t - h)) / (2 * h);
        }
    };
}

/** start offsets for `count` things that follow one another `gap` seconds apart (staggered entrances) */
export function stagger(count: number, gap: number, start = 0): number[] {
    return Array.from({ length: count }, (_, i) => start + i * gap);
}
