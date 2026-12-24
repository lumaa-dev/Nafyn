// Reading request bodies without leaving anything behind.
//
// h3's own readers have two problems this replaces:
//   - `readRawBody` only listens for "end" and "error". When the client disconnects before the handler starts reading
//     (every route first awaits the login check), neither ever fires, and the handler waits forever with the whole
//     request in memory. `guardRequestBody` (called by middleware/body-limit.ts) makes h3's readBody() use the reader
//     below, which also ends when the connection does.
//   - `readMultipartFormData` collects the file one byte at a time in a JavaScript array, 8 bytes and more per byte:
//     a 200 MB import took over 2 GB of heap. `readMultipartForm` finds the parts in the received buffer instead and
//     returns views on it, nothing is copied.
//
// h3 is imported explicitly, so the parser runs under `bun test`.
import { createError, getHeader, type H3Event } from "h3";
import type { IncomingMessage } from "node:http";

/** What all uploads together may hold in memory; one more is asked to come back later. */
const MAX_UPLOAD_BYTES_IN_MEMORY = 512 * 1024 * 1024;
const MAX_PARTS = 100;
const MAX_PART_HEADER_BYTES = 16 * 1024;

let uploadBytesInMemory = 0;

/** Reads the whole body into one buffer. `length` is its Content-Length, which Node never lets a client exceed. */
export function collectBody(req: IncomingMessage, length: number, onChunk?: (bytes: number) => void): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const aborted = () => createError({ statusCode: 400, statusMessage: "Request aborted" });
        if (req.destroyed || req.readableEnded) {
            reject(aborted());
            return;
        }

        // allocated when the first bytes arrive, not on the strength of a header
        let body: Buffer | null = null;
        let received = 0;
        const stop = () => {
            req.off("data", onData);
            req.off("end", onEnd);
            req.off("error", onAbort);
            req.off("close", onAbort);
        };
        const onData = (chunk: Buffer) => {
            try {
                onChunk?.(chunk.length);
                body ??= Buffer.allocUnsafe(length);
                if (received + chunk.length > length) throw createError({ statusCode: 413, statusMessage: "Request body is too large" });
            } catch (error) {
                stop();
                body = null;
                // the rest is thrown away as it comes in
                req.resume();
                reject(error);
                return;
            }
            chunk.copy(body, received);
            received += chunk.length;
        };
        const onEnd = () => {
            stop();
            resolve(body ? body.subarray(0, received) : Buffer.alloc(0));
        };
        const onAbort = () => {
            stop();
            body = null;
            reject(aborted());
        };
        req.on("data", onData);
        req.on("end", onEnd);
        req.on("error", onAbort);
        req.on("close", onAbort);
    });
}

/** Makes h3's readBody() / readRawBody() read this request through `collectBody`. Nothing is read until a route asks. */
export function guardRequestBody(event: H3Event, length: number): void {
    const req = event.node.req as IncomingMessage & { rawBody?: unknown, body?: unknown };
    // a request the server makes to itself while rendering a page carries its body along
    if (length <= 0 || "rawBody" in req || "body" in req) return;
    let reading: Promise<Buffer> | null = null;
    Object.defineProperty(req, "rawBody", {
        configurable: true,
        get: () => reading ??= collectBody(req, length)
    });
}

export interface MultipartPart {
    name?: string,
    filename?: string,
    type?: string,
    data: Buffer
}

export function multipartBoundary(contentType: string | undefined): string | null {
    if (!contentType || !/^multipart\/form-data\s*;/i.test(contentType)) return null;
    const match = /;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
    const boundary = match?.[1] ?? match?.[2];
    return boundary && boundary.length <= 200 ? boundary : null;
}

function partHeaders(raw: string): Omit<MultipartPart, "data"> {
    const part: Omit<MultipartPart, "data"> = {};
    for (const line of raw.split("\r\n")) {
        const colon = line.indexOf(":");
        if (colon <= 0) continue;
        const header = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1).trim();
        if (header === "content-type") part.type = value;
        if (header !== "content-disposition") continue;
        for (const match of value.matchAll(/;\s*(name|filename)=(?:"([^"]*)"|([^;]*))/gi)) {
            part[match[1]!.toLowerCase() as "name" | "filename"] = (match[2] ?? match[3] ?? "").trim();
        }
    }
    return part;
}

/** The parts of a multipart/form-data body. Their `data` are views on `body`; a part cut short is left out. */
export function parseMultipart(body: Buffer, boundary: string): MultipartPart[] {
    const parts: MultipartPart[] = [];
    const opening = Buffer.from(`--${boundary}`);
    const delimiter = Buffer.from(`\r\n--${boundary}`);

    // the first boundary opens the body, or follows a preamble nobody reads
    let at = body.subarray(0, opening.length).equals(opening) ? opening.length : -1;
    if (at < 0) {
        const found = body.indexOf(delimiter);
        if (found < 0) return parts;
        at = found + delimiter.length;
    }

    // "--" right after a boundary ends the body
    while (!(body[at] === 0x2d && body[at + 1] === 0x2d)) {
        const headersEnd = body.indexOf("\r\n\r\n", at);
        if (headersEnd < 0) break;
        if (headersEnd - at > MAX_PART_HEADER_BYTES || parts.length >= MAX_PARTS) {
            throw createError({ statusCode: 400, statusMessage: "Malformed multipart body" });
        }
        const start = headersEnd + 4;
        // an empty part's delimiter begins with the line break that ends its headers
        const end = body.indexOf(delimiter, start - 2);
        if (end < 0) break;
        parts.push({ ...partHeaders(body.toString("utf8", at, headersEnd)), data: body.subarray(start, Math.max(start, end)) });
        at = end + delimiter.length;
    }
    return parts;
}

/** The parts of a multipart/form-data request; undefined when it is not one. */
export async function readMultipartForm(event: H3Event): Promise<MultipartPart[] | undefined> {
    const boundary = multipartBoundary(getHeader(event, "content-type"));
    const length = Number(getHeader(event, "content-length") ?? 0);
    if (!boundary || !(length > 0)) return undefined;

    let held = 0;
    const res = event.node.res;
    const release = () => {
        uploadBytesInMemory -= held;
        held = 0;
    };
    try {
        const body = await collectBody(event.node.req, length, (bytes) => {
            if (uploadBytesInMemory + bytes > MAX_UPLOAD_BYTES_IN_MEMORY) {
                throw createError({ statusCode: 503, statusMessage: "Too many uploads at once, try again in a moment" });
            }
            uploadBytesInMemory += bytes;
            held += bytes;
        });
        const parts = parseMultipart(body, boundary);
        // the handler works with the buffer until it has answered
        if (res.destroyed || res.writableEnded) release();
        else res.once("close", release);
        return parts;
    } catch (error) {
        release();
        throw error;
    }
}
