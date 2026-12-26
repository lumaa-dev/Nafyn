// Animated album covers (Apple Music's), found by title + artist + album through artwork.boidu.dev.
//
// Only URLs are resolved here: the videos are played from Apple's servers by the clients. An album has one animation,
// so an answer is kept for the whole album and its other tracks cost nothing.
import type { AnimatedCover, AnimatedCoverVideo } from "~~/server/entity/media/AnimatedCover";
import { USER_AGENT } from "./app";
import { discardBody, readBodyUpTo } from "./upstreamBody";
import { matchKey } from "./soulseekText";
import { animatedCoverUrl, coverVideo, isSameAlbum, parseVariants, pickVariant, variantFile, type ArtworkAnswer } from "./animatedCoverParse";

const SERVICE = "https://artwork.boidu.dev/";
const FETCH_TIMEOUT_MS = 8_000;
const MAX_TEXT_BYTES = 512 * 1024;

const HIT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NONE_TTL_MS = 2 * 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 3_000;

// the service has its own upstream limit and answers 503 past it: one lookup at a time, spaced
const LOOKUP_INTERVAL_MS = 500;
const MAX_WAITING = 20;
const RETRY_DELAYS_MS = [1_500, 4_000];

// the web shows the square one in a box of 380 px at most, a phone the vertical one across its whole screen
const SQUARE_MIN_WIDTH = 760;
const VERTICAL_MIN_WIDTH = 1_070;

export interface AnimatedCoverTarget {
    title: string,
    artist: string,
    album: string | null,
    /** seconds, 0 when unknown */
    duration: number
}

/** The service could not answer: says nothing about the cover, never cached. */
export class AnimatedCoverUnavailable extends Error {}

const cache = new Map<string, { cover: AnimatedCover | null, expiresAtMs: number }>();
const inFlight = new Map<string, Promise<AnimatedCover | null>>();
let turn: Promise<unknown> = Promise.resolve();
let waiting = 0;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const albumCacheKey = (target: AnimatedCoverTarget) => target.album ? `album|${matchKey(target.artist)}|${matchKey(target.album)}` : null;
const trackCacheKey = (target: AnimatedCoverTarget) => `track|${matchKey(target.artist)}|${matchKey(target.album ?? "")}|${matchKey(target.title)}`;

function cached(key: string | null): AnimatedCover | null | undefined {
    const hit = key ? cache.get(key) : undefined;
    return hit && hit.expiresAtMs > Date.now() ? hit.cover : undefined;
}

function remember(key: string, cover: AnimatedCover | null) {
    cache.delete(key);
    cache.set(key, { cover, expiresAtMs: Date.now() + (cover ? HIT_TTL_MS : NONE_TTL_MS) });
    while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
}

async function fetchText(url: string): Promise<{ status: number, text: string }> {
    let response: Response;
    try {
        response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { "User-Agent": USER_AGENT }, redirect: "error" });
        if (!response.ok) {
            discardBody(response);
            return { status: response.status, text: "" };
        }
        const bytes = await readBodyUpTo(response, MAX_TEXT_BYTES);
        if (!bytes) throw new AnimatedCoverUnavailable("answer too large");
        return { status: response.status, text: new TextDecoder().decode(bytes) };
    } catch (error) {
        if (error instanceof AnimatedCoverUnavailable) throw error;
        throw new AnimatedCoverUnavailable(String(error));
    }
}

/** Runs `job` when the ones before it are done; refused when too many wait already. */
function inTurn<T>(job: () => Promise<T>): Promise<T> {
    if (waiting >= MAX_WAITING) return Promise.reject(new AnimatedCoverUnavailable("too many lookups waiting"));
    waiting++;
    const result = turn.then(job).finally(() => { waiting--; });
    turn = result.catch(() => {}).then(() => sleep(LOOKUP_INTERVAL_MS));
    return result;
}

async function askService(target: AnimatedCoverTarget): Promise<ArtworkAnswer> {
    const query = new URLSearchParams({ s: target.title, a: target.artist });
    if (target.album) query.set("al", target.album);
    if (target.duration > 0) query.set("d", String(Math.round(target.duration)));

    for (let attempt = 0; ; attempt++) {
        const { status, text } = await fetchText(`${SERVICE}?${query}`);
        if (status === 200) {
            try {
                return JSON.parse(text) as ArtworkAnswer;
            } catch {
                throw new AnimatedCoverUnavailable("unreadable answer");
            }
        }
        if (status === 400 || status === 404) return { error: `HTTP ${status}` };
        const delay = RETRY_DELAYS_MS[attempt];
        if (delay === undefined) throw new AnimatedCoverUnavailable(`HTTP ${status}`);
        await sleep(delay);
    }
}

/** The name of Apple's album, null when Apple does not say (not sold in its default storefront). */
async function appleAlbumName(albumId: string): Promise<string | null> {
    const { status, text } = await fetchText(`https://itunes.apple.com/lookup?id=${albumId}`);
    if (status !== 200) throw new AnimatedCoverUnavailable(`iTunes HTTP ${status}`);
    try {
        const answer = JSON.parse(text) as { results?: { collectionName?: string }[] };
        return answer.results?.[0]?.collectionName ?? null;
    } catch {
        throw new AnimatedCoverUnavailable("unreadable iTunes answer");
    }
}

async function resolveVideo(playlist: unknown, heaviest: unknown, minWidth: number): Promise<AnimatedCoverVideo | null> {
    const hls = animatedCoverUrl(playlist);
    if (!hls) return null;
    const fallback = animatedCoverUrl(heaviest);

    const master = await fetchText(hls);
    if (master.status !== 200) return coverVideo(hls, fallback);
    const variant = pickVariant(parseVariants(master.text, hls), minWidth);
    if (!variant) return coverVideo(hls, fallback);
    const media = await fetchText(variant.url);
    return coverVideo(hls, (media.status === 200 ? variantFile(media.text, variant.url) : null) ?? fallback);
}

async function resolve(target: AnimatedCoverTarget): Promise<AnimatedCover | null> {
    const albumKey = albumCacheKey(target);
    const trackKey = trackCacheKey(target);

    const answer = await inTurn(async () => {
        // another track of the album may have been answered while this one waited
        const known = cached(albumKey);
        return known === undefined ? await askService(target) : known;
    });
    if (answer === null || "square" in answer) return answer;

    if (!answer.albumId || !/^\d+$/.test(answer.albumId) || (!answer.animated && !answer.animatedVertical)) {
        remember(trackKey, null);
        return null;
    }

    if (target.album) {
        const name = await appleAlbumName(answer.albumId);
        if (name && !isSameAlbum(target.album, name)) {
            remember(trackKey, null);
            return null;
        }
    }

    const [square, vertical] = await Promise.all([
        resolveVideo(answer.animated, answer.videoUrl, SQUARE_MIN_WIDTH),
        resolveVideo(answer.animatedVertical, answer.videoUrlVertical, VERTICAL_MIN_WIDTH)
    ]);
    const cover = square || vertical ? { square, vertical } : null;
    remember(cover && albumKey ? albumKey : trackKey, cover);
    return cover;
}

/** The animated cover of the album a track is on, null when it has none. Throws `AnimatedCoverUnavailable`. */
export async function findAnimatedCover(target: AnimatedCoverTarget): Promise<AnimatedCover | null> {
    if (!matchKey(target.title) || !matchKey(target.artist)) return null;

    const key = trackCacheKey(target);
    const known = cached(albumCacheKey(target)) ?? cached(key);
    if (known !== undefined) return known;

    let pending = inFlight.get(key);
    if (!pending) {
        pending = resolve(target).finally(() => inFlight.delete(key));
        inFlight.set(key, pending);
    }
    return await pending;
}

/** `findAnimatedCover` as a route answers it: 404 when there is none, 503 when nobody could say. */
export async function requireAnimatedCover(target: AnimatedCoverTarget): Promise<AnimatedCover> {
    let cover: AnimatedCover | null;
    try {
        cover = await findAnimatedCover(target);
    } catch (error) {
        if (error instanceof AnimatedCoverUnavailable) throw createError({ statusCode: 503, statusMessage: "Animated covers are unavailable" });
        throw error;
    }
    if (!cover) throw createError({ statusCode: 404, statusMessage: "No animated cover" });
    return cover;
}
