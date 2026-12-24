// getting pictures into a video: local files and, safely, online ones.
//
// SECURITY: an image URL is usually data this process did not author (cover art written by the download
// pipeline, an artist photo found through MusicBrainz), so fetching it is a request to a place somebody else chose
// - the definition of an SSRF sink. Hence an explicit host allowlist (there is NO default: a caller must say where
// pictures may come from), https only, redirects followed by hand with every hop re-checked, a size cap and a timeout.
import { readFile } from "node:fs/promises";
import { discardBody, readBodyUpTo } from "../upstreamBody";
import { type Image, createCanvas, loadImage as skiaLoadImage } from "@napi-rs/canvas";

export interface RemoteImageOptions {
    /** hostnames pictures may come from; a leading dot or the bare name also allows every subdomain */
    allowHosts: string[],
    maxBytes?: number,
    timeoutMs?: number,
    maxRedirects?: number,
    signal?: AbortSignal
}

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_REDIRECTS = 5;

export function isAllowedImageUrl(url: URL, allowHosts: string[]): boolean {
    if (url.protocol !== "https:") return false;
    const host = url.hostname.toLowerCase();
    return allowHosts.some((allowed) => {
        const name = allowed.toLowerCase().replace(/^\./, "");
        return host === name || host.endsWith(`.${name}`);
    });
}

/** The bytes of an online picture, or null on any doubt (host, redirect, type, size, timeout, status). */
export async function fetchImageBytes(rawUrl: string, options: RemoteImageOptions): Promise<Buffer | null> {
    let url: URL;
    try {
        url = new URL(rawUrl);
    } catch {
        return null;
    }
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

    for (let hop = 0; hop <= (options.maxRedirects ?? DEFAULT_REDIRECTS); hop++) {
        if (!isAllowedImageUrl(url, options.allowHosts)) return null;

        let response: Response;
        try {
            const timeout = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
            response = await fetch(url, {
                redirect: "manual",
                signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout
            });
        } catch {
            return null;
        }

        if (!response.ok) discardBody(response);
        if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get("location");
            if (!location) return null;
            // resolved against the current URL and re-checked at the top of the next turn: the reason redirects
            // are not left to fetch()
            try {
                url = new URL(location, url);
            } catch {
                return null;
            }
            continue;
        }

        if (!response.ok) return null;
        if (!(response.headers.get("content-type") ?? "").startsWith("image/")) {
            discardBody(response);
            return null;
        }
        const bytes = await readBodyUpTo(response, maxBytes);
        return bytes && bytes.byteLength > 0 ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
    }
    return null;
}

/** Decodes bytes into a drawable image; null when they are not a picture. */
export async function decodeImage(bytes: Buffer): Promise<Image | null> {
    try {
        return await skiaLoadImage(bytes);
    } catch {
        return null;
    }
}

export type ImageSource =
    | { path: string }
    | { url: string, options: RemoteImageOptions }
    | { bytes: Buffer };

/** Loads a picture from a file, a (checked) URL or bytes. Null when it cannot be had or is not an image. */
export async function loadImage(source: ImageSource): Promise<Image | null> {
    try {
        if ("path" in source) return await decodeImage(await readFile(source.path));
        if ("bytes" in source) return await decodeImage(source.bytes);
        const bytes = await fetchImageBytes(source.url, source.options);
        return bytes ? await decodeImage(bytes) : null;
    } catch {
        return null;
    }
}

/** A flat-colour stand-in of the given size, for when a picture is missing. */
export function placeholderImage(size: number, color = "#3a3a36"): Image {
    const canvas = createCanvas(size, size);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, size, size);
    return canvas as unknown as Image;
}
