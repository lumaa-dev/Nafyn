// easing curves and the small interpolation helpers every animation is built from. All curves map 0..1 to 0..1
// (some overshoot in between); time arguments are in seconds.

export type EasingName =
    | "linear" | "easeInQuad" | "easeOutQuad" | "easeInOutQuad"
    | "easeInCubic" | "easeOutCubic" | "easeInOutCubic"
    | "easeInQuart" | "easeOutQuart" | "easeInOutQuart"
    | "easeInQuint" | "easeOutQuint" | "easeInOutQuint"
    | "easeInExpo" | "easeOutExpo" | "easeInOutExpo"
    | "easeOutBack" | "easeInBack";

export type EasingFn = (t: number) => number;

export function clampNumber(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

export function clamp01(value: number): number {
    return clampNumber(value, 0, 1);
}

export function lerp(from: number, to: number, t: number): number {
    return from + (to - from) * t;
}

/** where `value` sits between `from` and `to`, as 0..1 (not clamped) */
export function inverseLerp(from: number, to: number, value: number): number {
    return from === to ? 0 : (value - from) / (to - from);
}

/** remaps `value` from one range to another */
export function remap(value: number, fromMin: number, fromMax: number, toMin: number, toMax: number): number {
    return lerp(toMin, toMax, inverseLerp(fromMin, fromMax, value));
}

const BACK = 1.70158;

export const EASINGS: Record<EasingName, EasingFn> = {
    linear: (t) => t,
    easeInQuad: (t) => t * t,
    easeOutQuad: (t) => 1 - (1 - t) * (1 - t),
    easeInOutQuad: (t) => t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2,
    easeInCubic: (t) => t ** 3,
    easeOutCubic: (t) => 1 - (1 - t) ** 3,
    easeInOutCubic: (t) => t < 0.5 ? 4 * t ** 3 : 1 - ((-2 * t + 2) ** 3) / 2,
    easeInQuart: (t) => t ** 4,
    easeOutQuart: (t) => 1 - (1 - t) ** 4,
    easeInOutQuart: (t) => t < 0.5 ? 8 * t ** 4 : 1 - ((-2 * t + 2) ** 4) / 2,
    easeInQuint: (t) => t ** 5,
    easeOutQuint: (t) => 1 - (1 - t) ** 5,
    easeInOutQuint: (t) => t < 0.5 ? 16 * t ** 5 : 1 - ((-2 * t + 2) ** 5) / 2,
    easeInExpo: (t) => t === 0 ? 0 : 2 ** (10 * t - 10),
    easeOutExpo: (t) => t === 1 ? 1 : 1 - 2 ** (-10 * t),
    easeInOutExpo: (t) => t === 0 ? 0 : t === 1 ? 1 : t < 0.5 ? 2 ** (20 * t - 10) / 2 : (2 - 2 ** (-20 * t + 10)) / 2,
    easeOutBack: (t) => 1 + (BACK + 1) * (t - 1) ** 3 + BACK * (t - 1) ** 2,
    easeInBack: (t) => (BACK + 1) * t ** 3 - BACK * t ** 2
};

export function ease(name: EasingName | EasingFn, t: number): number {
    const fn = typeof name === "function" ? name : EASINGS[name];
    return fn(clamp01(t));
}

/** 0..1 progress of time `t` through a window that starts at `start` and lasts `duration` seconds */
export function windowProgress(t: number, start: number, duration: number): number {
    return duration <= 0 ? (t >= start ? 1 : 0) : clamp01((t - start) / duration);
}

/** `windowProgress` run through an easing curve: the usual "animate from `start` for `duration`" */
export function animate(t: number, start: number, duration: number, easing: EasingName | EasingFn = "easeOutCubic"): number {
    return ease(easing, windowProgress(t, start, duration));
}
